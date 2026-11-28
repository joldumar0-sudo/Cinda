import {db} from '../database/db';
import {SyncStatus} from '../types/enums';
import type {
  CreditTransaction,
  LocalDeviceConfig,
  Product,
  StockMovement,
} from '../types/models';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';

const FINGERPRINT_KEY = 'mercearia_pos_device_fingerprint';

export function getOrCreateDeviceFingerprint(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(FINGERPRINT_KEY);
      if (existing) return existing;
      const created = `FP-${generateUUID()}`;
      window.localStorage.setItem(FINGERPRINT_KEY, created);
      return created;
    }
  } catch {
    // Fallback for test/headless environments
  }
  return `FP-${generateUUID()}`;
}

export interface RemoteSyncOperation {
  seq: number;
  tenantId: string;
  deviceId: string;
  operationId: string;
  entity: string;
  entityId: string;
  action: 'UPSERT' | 'DELETE' | 'DELTA';
  resolution: string;
  payload: Record<string, unknown>;
  clientTimestamp: string;
  serverTimestamp: string;
}

export interface SyncCycleSummary {
  pushed: number;
  pulled: number;
  conflicts: number;
  cursor: number;
  syncedAt: string;
}

const SYNCABLE_TABLES = [
  'tenantProfiles',
  'users',
  'categories',
  'suppliers',
  'products',
  'customers',
  'cashSessions',
  'cashMovements',
  'sales',
  'saleItems',
  'payments',
  'creditTransactions',
  'creditPayments',
  'purchases',
  'purchaseItems',
  'expenses',
  'stockMovements',
  'settings',
] as const;

type SyncableTableName = (typeof SYNCABLE_TABLES)[number];

const APPEND_ONLY_SET = new Set<string>([
  'sales',
  'saleItems',
  'payments',
  'cashSessions',
  'cashMovements',
  'creditTransactions',
  'creditPayments',
  'purchases',
  'purchaseItems',
  'expenses',
]);

const MASTER_LWW_SET = new Set<string>([
  'tenantProfiles',
  'users',
  'categories',
  'suppliers',
  'products',
  'customers',
  'settings',
]);

function getTable(name: SyncableTableName) {
  return db[name] as unknown as {
    toArray: () => Promise<Array<Record<string, any>>>;
    get: (id: string) => Promise<Record<string, any> | undefined>;
    put: (item: Record<string, any>) => Promise<unknown>;
    update: (id: string, changes: Record<string, unknown>) => Promise<number>;
  };
}

export async function getLocalDeviceConfig(
  tenantId = resolveTenantId()
): Promise<LocalDeviceConfig | undefined> {
  return db.deviceConfigs.get(tenantId);
}

export async function registerDeviceWithServer(
  tenantId: string,
  deviceName: string,
  commercialName?: string,
  fetchFn: typeof fetch = fetch
): Promise<LocalDeviceConfig> {
  const fingerprint = getOrCreateDeviceFingerprint();
  const res = await fetchFn('/api/devices/register', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      tenantId,
      deviceName: deviceName.trim() || 'Caixa Principal',
      deviceFingerprint: fingerprint,
      platform:
        typeof navigator !== 'undefined' ? navigator.platform || 'web' : 'web',
      appVersion: '3.0.0',
      commercialName,
    }),
  });
  const data = (await res.json()) as {
    device?: {id: string; deviceName: string; deviceFingerprint: string; status: 'ACTIVE' | 'REVOKED' | 'BLOCKED'};
    deviceToken?: string;
    license?: any;
    error?: string;
  };
  if (!res.ok || !data.device || !data.deviceToken) {
    throw new Error(data.error || 'Não foi possível registar o dispositivo na nuvem.');
  }

  const now = new Date().toISOString();
  const config: LocalDeviceConfig = {
    id: tenantId,
    tenantId,
    deviceId: data.device.id,
    deviceName: data.device.deviceName,
    deviceFingerprint: data.device.deviceFingerprint,
    deviceToken: data.deviceToken,
    status: data.device.status,
    lastSyncCursor: 0,
    lastSyncAt: null,
    updatedAt: now,
  };
  await db.deviceConfigs.put(config);

  if (data.license) {
    await db.licenseCache.put({
      ...data.license,
      id: tenantId,
      tenantId,
    });
  }

  return config;
}

export async function countPendingSyncOperations(
  tenantId = resolveTenantId()
): Promise<number> {
  let count = 0;
  for (const tableName of SYNCABLE_TABLES) {
    const rows = await getTable(tableName).toArray();
    count += rows.filter(
      (r) => belongsToTenant(r, tenantId) && r.syncStatus === SyncStatus.LOCAL
    ).length;
  }
  const queued = await db.syncQueue
    .filter((q) => q.tenantId === tenantId && q.status === 'PENDING')
    .count();
  return count + queued;
}

/**
 * Applies incoming remote operations using Conflict Policies A, B, C, and D:
 * - A: Append-only transactions (no overwrite)
 * - B: Stock movements merged by delta without overwriting stock quantities
 * - C: Catalog/master LWW by updatedAt with conflict audit logging
 * - D: Recomputes customer credit debt from creditTransactions
 */
export async function applyRemoteOperationsLocally(
  tenantId: string,
  operations: RemoteSyncOperation[]
): Promise<{applied: number; conflicts: number}> {
  if (operations.length === 0) return {applied: 0, conflicts: 0};

  let applied = 0;
  let conflicts = 0;
  let touchedCredit = false;

  for (const op of operations) {
    const tableName = op.entity as SyncableTableName;
    if (!SYNCABLE_TABLES.includes(tableName)) continue;

    const table = getTable(tableName);
    const incoming: Record<string, any> = {
      ...op.payload,
      id: op.entityId,
      tenantId,
      syncStatus: SyncStatus.SINCRONIZADO,
    };

    if (op.entity === 'stockMovements') {
      // Policy B: Delta stock movement merge (apply delta only if movement not yet recorded)
      const existingMove = (await db.stockMovements.get(op.entityId)) as
        | StockMovement
        | undefined;
      if (!existingMove) {
        const move = incoming as unknown as StockMovement;
        await db.stockMovements.put(move);
        const prod = (await db.products.get(move.productId)) as Product | undefined;
        if (prod && belongsToTenant(prod, tenantId)) {
          const nextQty = Number((prod.quantity + Number(move.quantityDelta || 0)).toFixed(3));
          await db.products.update(prod.id, {
            quantity: nextQty,
            syncStatus: SyncStatus.SINCRONIZADO,
            updatedAt: new Date().toISOString(),
          });
        }
        applied += 1;
      }
      continue;
    }

    if (APPEND_ONLY_SET.has(op.entity)) {
      // Policy A: Append-only records — never overwrite existing transaction
      const existing = await table.get(op.entityId);
      if (!existing) {
        await table.put(incoming);
        applied += 1;
        if (op.entity === 'creditTransactions' || op.entity === 'creditPayments') {
          touchedCredit = true;
        }
      }
      continue;
    }

    if (MASTER_LWW_SET.has(op.entity)) {
      // Policy C: Master/catalog Last-Write-Wins with conflict logging
      const existing = await table.get(op.entityId);
      if (!existing) {
        await table.put(incoming);
        applied += 1;
      } else {
        const localUpdated = String(existing.updatedAt || '');
        const remoteUpdated = String(incoming.updatedAt || op.clientTimestamp || '');
        if (remoteUpdated > localUpdated) {
          if (op.entity === 'products') {
            // Preserve stock quantity controlled by Policy B deltas
            incoming.quantity = existing.quantity;
          }
          await table.put(incoming);
          applied += 1;
        } else if (remoteUpdated < localUpdated && existing.syncStatus === SyncStatus.LOCAL) {
          conflicts += 1;
          await logAudit({
            tenantId,
            userId: 'SYNC',
            userName: 'Sincronização',
            action: 'SYNC_CONFLITO',
            entity: op.entity,
            entityId: op.entityId,
            description: `Conflito LWW em ${op.entity} (${op.entityId}): versão local mais recente preservada.`,
          });
        }
      }
    }
  }

  // Policy D: Recalculate customer credit debt deterministically
  if (touchedCredit) {
    const allCustomers = await db.customers
      .filter((c) => belongsToTenant(c, tenantId))
      .toArray();
    const allCredits = (await db.creditTransactions
      .filter((c) => belongsToTenant(c, tenantId))
      .toArray()) as CreditTransaction[];

    for (const customer of allCustomers) {
      const debt = allCredits
        .filter((tx) => tx.customerId === customer.id)
        .reduce((sum, tx) => sum + Math.max(0, tx.balanceCents), 0);
      if (customer.currentDebtCents !== debt) {
        await db.customers.update(customer.id, {
          currentDebtCents: debt,
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  return {applied, conflicts};
}

export async function runIncrementalSync(
  tenantId = resolveTenantId(),
  fetchFn: typeof fetch = fetch
): Promise<SyncCycleSummary> {
  const deviceConfig = await getLocalDeviceConfig(tenantId);
  if (!deviceConfig || !deviceConfig.deviceToken || deviceConfig.status !== 'ACTIVE') {
    throw new Error('Dispositivo não registado ou revogado para sincronização.');
  }

  const pendingOps: Array<{
    table: SyncableTableName;
    recordId: string;
    operationId: string;
    entity: string;
    entityId: string;
    action: 'UPSERT' | 'DELTA';
    payload: Record<string, unknown>;
    clientTimestamp: string;
  }> = [];

  for (const tableName of SYNCABLE_TABLES) {
    const rows = await getTable(tableName).toArray();
    for (const row of rows) {
      if (!belongsToTenant(row, tenantId)) continue;
      if (row.syncStatus !== SyncStatus.LOCAL) continue;
      const updatedAt = String(row.updatedAt || row.createdAt || new Date().toISOString());
      pendingOps.push({
        table: tableName,
        recordId: String(row.id),
        operationId: `${tableName}:${row.id}:${updatedAt}`,
        entity: tableName,
        entityId: String(row.id),
        action: tableName === 'stockMovements' ? 'DELTA' : 'UPSERT',
        payload: row,
        clientTimestamp: updatedAt,
      });
    }
  }

  let pushed = 0;
  let conflicts = 0;
  let cursor = deviceConfig.lastSyncCursor || 0;

  if (pendingOps.length > 0) {
    // Push in chunks of 100
    for (let i = 0; i < pendingOps.length; i += 100) {
      const chunk = pendingOps.slice(i, i + 100);
      const res = await fetchFn('/api/sync/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'x-device-token': deviceConfig.deviceToken,
        },
        body: JSON.stringify({
          operations: chunk.map((c) => ({
            operationId: c.operationId,
            entity: c.entity,
            entityId: c.entityId,
            action: c.action,
            payload: c.payload,
            clientTimestamp: c.clientTimestamp,
          })),
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as {error?: string};
        throw new Error(err.error || 'Falha ao enviar alterações para a nuvem.');
      }

      const data = (await res.json()) as {
        accepted: Array<{operationId: string; resolution: string; seq: number}>;
        serverCursor: number;
        conflicts: number;
      };
      conflicts += data.conflicts || 0;
      cursor = Math.max(cursor, data.serverCursor || cursor);

      const resolutionByOp = new Map(
        data.accepted.map((a) => [a.operationId, a.resolution])
      );

      for (const item of chunk) {
        const resolution = resolutionByOp.get(item.operationId);
        if (resolution) {
          pushed += 1;
          await getTable(item.table).update(item.recordId, {
            syncStatus:
              resolution === 'CONFLICT_LOGGED'
                ? SyncStatus.PENDENTE
                : SyncStatus.SINCRONIZADO,
          });
        }
      }
    }
  }

  // Pull remote changes from other devices
  const pullRes = await fetchFn(
    `/api/sync/pull?since=${encodeURIComponent(String(cursor))}`,
    {
      headers: {
        'x-tenant-id': tenantId,
        'x-device-token': deviceConfig.deviceToken,
      },
    }
  );
  let pulled = 0;
  if (pullRes.ok) {
    const pullData = (await pullRes.json()) as {
      operations: RemoteSyncOperation[];
      serverCursor: number;
    };
    const appliedRes = await applyRemoteOperationsLocally(
      tenantId,
      pullData.operations || []
    );
    pulled = appliedRes.applied;
    conflicts += appliedRes.conflicts;
    cursor = Math.max(cursor, pullData.serverCursor || cursor);
  }

  const syncedAt = new Date().toISOString();
  await db.deviceConfigs.update(tenantId, {
    lastSyncCursor: cursor,
    lastSyncAt: syncedAt,
    updatedAt: syncedAt,
  });

  return {pushed, pulled, conflicts, cursor, syncedAt};
}

export async function getTenantDeviceHeaders(
  tenantId = resolveTenantId()
): Promise<Record<string, string>> {
  const cfg = await getLocalDeviceConfig(tenantId);
  const headers: Record<string, string> = {'x-tenant-id': tenantId};
  if (cfg?.deviceToken) {
    headers['x-device-token'] = cfg.deviceToken;
  }
  return headers;
}

export async function listRemoteDevices(
  tenantId: string,
  fetchFn: typeof fetch = fetch
): Promise<
  Array<{
    id: string;
    tenantId: string;
    deviceName: string;
    deviceFingerprint: string;
    platform: string;
    appVersion: string;
    status: 'ACTIVE' | 'REVOKED' | 'BLOCKED';
    lastSeenAt: string;
    lastSyncAt?: string | null;
    createdAt: string;
  }>
> {
  const headers = await getTenantDeviceHeaders(tenantId);
  if (!headers['x-device-token']) return [];
  const res = await fetchFn(`/api/devices?tenantId=${encodeURIComponent(tenantId)}`, {
    headers,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {devices?: any[]};
  return data.devices || [];
}

export async function setRemoteDeviceStatus(
  tenantId: string,
  deviceId: string,
  action: 'revoke' | 'activate',
  fetchFn: typeof fetch = fetch
): Promise<void> {
  const headers = await getTenantDeviceHeaders(tenantId);
  const res = await fetchFn(`/api/devices/${encodeURIComponent(deviceId)}/${action}`, {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    throw new Error('Não foi possível actualizar o estado do dispositivo.');
  }
}

export async function fetchSyncHistory(
  tenantId: string,
  fetchFn: typeof fetch = fetch
): Promise<
  Array<{
    seq: number;
    entity: string;
    entityId: string;
    action: string;
    resolution: string;
    serverTimestamp: string;
  }>
> {
  const headers = await getTenantDeviceHeaders(tenantId);
  if (!headers['x-device-token']) return [];
  const res = await fetchFn(`/api/sync/history?tenantId=${encodeURIComponent(tenantId)}`, {
    headers,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {history?: any[]};
  return data.history || [];
}
