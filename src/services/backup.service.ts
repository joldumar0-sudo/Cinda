import JSZip from 'jszip';
import {z} from 'zod';
import {db, DEFAULT_TENANT_ID} from '../database/db';
import {UserRole} from '../types/enums';
import type {
  BackupRecord,
  BackupRecordType,
  LocalBackupPolicy,
  User,
} from '../types/models';
import {
  decryptStringAesGcm,
  encryptStringAesGcm,
  sha256Hex,
} from '../utils/crypto';
import {formatBackupFilename} from '../utils/dates';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';
import {authorizeOwnerActionByPin} from './authentication.service';
import {getLocalDeviceConfig} from './sync.service';
import {getTenantSettings} from './tenant.service';

export const APP_VERSION = '3.0.0';
export const BACKUP_SCHEMA_VERSION = 2;

const backupTablesSchema = z.object({
  tenantProfiles: z.array(z.any()).optional().default([]),
  users: z.array(z.any()),
  categories: z.array(z.any()),
  products: z.array(z.any()),
  sales: z.array(z.any()),
  saleItems: z.array(z.any()),
  payments: z.array(z.any()),
  customers: z.array(z.any()),
  creditTransactions: z.array(z.any()),
  creditPayments: z.array(z.any()).optional().default([]),
  suppliers: z.array(z.any()),
  purchases: z.array(z.any()),
  purchaseItems: z.array(z.any()),
  expenses: z.array(z.any()),
  cashSessions: z.array(z.any()),
  cashMovements: z.array(z.any()),
  stockMovements: z.array(z.any()),
  settings: z.array(z.any()),
  auditLogs: z.array(z.any()),
});

const backupEnvelopeSchema = z.object({
  app: z.literal('MERCEARIA_POS'),
  schemaVersion: z.number().int().min(1).max(BACKUP_SCHEMA_VERSION),
  appVersion: z.string().optional(),
  tenantId: z.string().optional(),
  tenantName: z.string().optional(),
  exportedAt: z.string(),
  checksumSha256: z.string().optional(),
  tables: backupTablesSchema,
});

const encryptedBackupEnvelopeSchema = z.object({
  app: z.literal('MERCEARIA_POS'),
  encrypted: z.literal(true),
  schemaVersion: z.number().int().min(1).max(BACKUP_SCHEMA_VERSION),
  appVersion: z.string().optional(),
  tenantId: z.string().optional(),
  tenantName: z.string().optional(),
  exportedAt: z.string(),
  algorithm: z.literal('AES-256-GCM'),
  kdf: z.literal('PBKDF2-SHA256'),
  iterations: z.number().int().positive(),
  saltHex: z.string().min(16),
  ivHex: z.string().min(12),
  ciphertextBase64: z.string().min(8),
});

export type BackupEnvelope = z.infer<typeof backupEnvelopeSchema>;
export type EncryptedBackupEnvelope = z.infer<typeof encryptedBackupEnvelopeSchema>;

export interface BackupSummaryPreview {
  exportedAt: string;
  schemaVersion: number;
  appVersion?: string;
  tenantId?: string;
  tenantName?: string;
  encrypted: boolean;
  checksumVerified: boolean;
  counts: {
    users: number;
    products: number;
    sales: number;
    customers: number;
    suppliers: number;
    purchases: number;
    expenses: number;
  };
}

export async function buildBackupPayload(
  tenantId = resolveTenantId()
): Promise<BackupEnvelope> {
  const [
    profile,
    users,
    categories,
    products,
    sales,
    saleItems,
    payments,
    customers,
    creditTransactions,
    creditPayments,
    suppliers,
    purchases,
    purchaseItems,
    expenses,
    cashSessions,
    cashMovements,
    stockMovements,
    settings,
    auditLogs,
  ] = await Promise.all([
    db.tenantProfiles.get(tenantId),
    db.users.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.categories.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.products.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.sales.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.saleItems.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.payments.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.customers.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.creditTransactions.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.creditPayments.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.suppliers.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.purchases.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.purchaseItems.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.expenses.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.cashSessions.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.cashMovements.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.stockMovements.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.settings.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    db.auditLogs.filter((r) => belongsToTenant(r, tenantId)).toArray(),
  ]);

  const tables = {
    tenantProfiles: profile ? [profile] : [],
    users,
    categories,
    products,
    sales,
    saleItems,
    payments,
    customers,
    creditTransactions,
    creditPayments,
    suppliers,
    purchases,
    purchaseItems,
    expenses,
    cashSessions,
    cashMovements,
    stockMovements,
    settings,
    auditLogs,
  };

  const checksumSha256 = await sha256Hex(JSON.stringify(tables));

  return {
    app: 'MERCEARIA_POS',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    tenantId,
    tenantName: profile?.commercialName || settings[0]?.storeName || tenantId,
    exportedAt: new Date().toISOString(),
    checksumSha256,
    tables,
  };
}

export async function createLocalBackupSnapshot(
  type: BackupRecordType,
  actor?: User | null,
  explicitTenantId?: string
): Promise<BackupRecord> {
  const tenantId = resolveTenantId(explicitTenantId || actor);
  const payload = await buildBackupPayload(tenantId);
  const payloadJson = JSON.stringify(payload);
  const sizeBytes = new Blob([payloadJson]).size;
  const summary = `${payload.tables.products.length} produtos · ${payload.tables.sales.length} vendas · ${payload.tables.customers.length} clientes`;

  const record: BackupRecord = {
    id: generateUUID(),
    tenantId,
    createdAt: payload.exportedAt,
    type,
    sizeBytes,
    status: 'CONCLUIDO',
    summary,
    payloadJson,
    encrypted: false,
    checksumSha256: payload.checksumSha256,
    appVersion: payload.appVersion,
  };

  await db.backups.add(record);

  // Enforce retention limit for AUTO backups per tenant
  const settings = await getTenantSettings(tenantId);
  const maxAuto = settings?.maxAutoBackups ?? 12;
  if (type === 'AUTO') {
    const autoBackups = (
      await db.backups
        .where('type')
        .equals('AUTO')
        .filter((b) => belongsToTenant(b, tenantId))
        .sortBy('createdAt')
    );
    if (autoBackups.length > maxAuto) {
      const toDelete = autoBackups.slice(0, autoBackups.length - maxAuto);
      await db.backups.bulkDelete(toDelete.map((b) => b.id));
    }
  }

  if (actor) {
    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'BACKUP',
      entity: 'Backup',
      entityId: record.id,
      description: `Cópia de segurança (${type}) criada: ${summary}`,
    });
  }

  return record;
}

export async function createEncryptedBackupJson(
  actor: User,
  password: string
): Promise<{json: string; envelope: EncryptedBackupEnvelope; filename: string}> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode exportar backups.');
  }
  const tenantId = resolveTenantId(actor);
  const record = await createLocalBackupSnapshot('MANUAL', actor, tenantId);
  const profile = await db.tenantProfiles.get(tenantId);
  const encryptedPayload = await encryptStringAesGcm(record.payloadJson, password);
  const envelope: EncryptedBackupEnvelope = {
    app: 'MERCEARIA_POS',
    encrypted: true,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    tenantId,
    tenantName: profile?.commercialName,
    exportedAt: record.createdAt,
    ...encryptedPayload,
  };
  const json = JSON.stringify(envelope);
  const baseName = formatBackupFilename(new Date(record.createdAt)).replace(/\.json$/i, '');
  return {
    json,
    envelope,
    filename: `${baseName}_${tenantId}_ENCRIPTADO.json`,
  };
}

export async function exportManualBackupFile(
  actor: User,
  encryptionPassword?: string
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode exportar backups.');
  }

  const tenantId = resolveTenantId(actor);
  let content: string;
  let filename: string;

  if (encryptionPassword && encryptionPassword.trim().length > 0) {
    const enc = await createEncryptedBackupJson(actor, encryptionPassword.trim());
    content = enc.json;
    filename = enc.filename;
  } else {
    const record = await createLocalBackupSnapshot('MANUAL', actor, tenantId);
    content = record.payloadJson;
    filename = formatBackupFilename(new Date(record.createdAt));
  }

  const blob = new Blob([content], {type: 'application/json;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadBackupRecord(record: BackupRecord): void {
  const blob = new Blob([record.payloadJson], {type: 'application/json;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = formatBackupFilename(new Date(record.createdAt));
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function isEncryptedBackupJson(rawJson: string): boolean {
  try {
    const parsed = JSON.parse(rawJson);
    return encryptedBackupEnvelopeSchema.safeParse(parsed).success;
  } catch {
    return false;
  }
}

export function validateBackupJson(rawJson: string): {
  envelope: BackupEnvelope;
  preview: BackupSummaryPreview;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('O ficheiro seleccionado não é um JSON válido.');
  }

  if (encryptedBackupEnvelopeSchema.safeParse(parsed).success) {
    throw new Error(
      'Este backup está protegido com palavra-passe. Introduza a palavra-passe para desencriptar.'
    );
  }

  const validated = backupEnvelopeSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(
      'Estrutura de backup incompatível ou corrompida. Verifique se o ficheiro pertence ao MERCEARIA POS.'
    );
  }

  const env = validated.data;
  if (env.tables.users.length === 0) {
    throw new Error('O backup não contém utilizadores válidos.');
  }

  return {
    envelope: env,
    preview: {
      exportedAt: env.exportedAt,
      schemaVersion: env.schemaVersion,
      appVersion: env.appVersion,
      tenantId: env.tenantId,
      tenantName: env.tenantName,
      encrypted: false,
      checksumVerified: false,
      counts: {
        users: env.tables.users.length,
        products: env.tables.products.length,
        sales: env.tables.sales.length,
        customers: env.tables.customers.length,
        suppliers: env.tables.suppliers.length,
        purchases: env.tables.purchases.length,
        expenses: env.tables.expenses.length,
      },
    },
  };
}

export async function validateBackupFileContent(
  rawJson: string,
  password?: string
): Promise<{
  envelope: BackupEnvelope;
  preview: BackupSummaryPreview;
}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('O ficheiro seleccionado não é um JSON válido.');
  }

  let wasEncrypted = false;
  let plainJson = rawJson;

  const encryptedParsed = encryptedBackupEnvelopeSchema.safeParse(parsed);
  if (encryptedParsed.success) {
    wasEncrypted = true;
    if (!password) {
      throw new Error('BACKUP_PASSWORD_REQUIRED');
    }
    plainJson = await decryptStringAesGcm(encryptedParsed.data, password);
  }

  const base = validateBackupJson(plainJson);
  let checksumVerified = false;
  if (base.envelope.checksumSha256) {
    const actualChecksum = await sha256Hex(JSON.stringify(base.envelope.tables));
    if (actualChecksum !== base.envelope.checksumSha256) {
      throw new Error(
        'Falha na verificação de integridade do backup (checksum inválido). O ficheiro pode ter sido alterado ou corrompido.'
      );
    }
    checksumVerified = true;
  }

  return {
    envelope: base.envelope,
    preview: {
      ...base.preview,
      encrypted: wasEncrypted,
      checksumVerified,
    },
  };
}

export interface RestoreBackupOptions {
  allowCrossTenant?: boolean;
  crossTenantAuthorizationPin?: string;
}

export async function restoreFromBackupEnvelope(
  actor: User,
  envelope: BackupEnvelope,
  options?: RestoreBackupOptions
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode restaurar cópias de segurança.');
  }

  const targetTenantId = resolveTenantId(actor);
  const sourceTenantId = envelope.tenantId || DEFAULT_TENANT_ID;
  const isCrossTenant = Boolean(envelope.tenantId && sourceTenantId !== targetTenantId);

  if (isCrossTenant) {
    if (!options?.allowCrossTenant) {
      throw new Error(
        `Restauro bloqueado: o ficheiro pertence à empresa ${sourceTenantId}, mas a empresa activa é ${targetTenantId}. Active a autorização entre empresas.`
      );
    }
    if (!options.crossTenantAuthorizationPin?.trim()) {
      throw new Error(
        'Introduza o PIN da Proprietária da empresa activa para autorizar o restauro entre empresas.'
      );
    }
    const auth = await authorizeOwnerActionByPin(options.crossTenantAuthorizationPin, {
      tenantId: targetTenantId,
      actorId: actor.id,
      actorName: actor.name,
      actionLabel: `Restauro entre empresas (${sourceTenantId} -> ${targetTenantId})`,
    });
    if (!auth.success) {
      throw new Error(auth.error || 'Autorização da Proprietária inválida.');
    }
  }

  // Always create a pre-restore safety backup for the target tenant first
  await createLocalBackupSnapshot('PRE_RESTAURE', actor, targetTenantId);

  const t = envelope.tables;

  // For cross-tenant restore, remap IDs deterministically so we never overwrite records belonging to sourceTenantId
  const idMap = new Map<string, string>();
  const mapId = (id: string | null | undefined): string | null | undefined => {
    if (!id) return id;
    if (!isCrossTenant) return id;
    let next = idMap.get(id);
    if (!next) {
      next = generateUUID();
      idMap.set(id, next);
    }
    return next;
  };

  if (isCrossTenant) {
    for (const row of [
      ...t.users,
      ...t.categories,
      ...t.products,
      ...t.sales,
      ...t.saleItems,
      ...t.payments,
      ...t.customers,
      ...t.creditTransactions,
      ...t.creditPayments,
      ...t.suppliers,
      ...t.purchases,
      ...t.purchaseItems,
      ...t.expenses,
      ...t.cashSessions,
      ...t.cashMovements,
      ...t.stockMovements,
      ...t.auditLogs,
    ]) {
      if (row && typeof row.id === 'string') {
        mapId(row.id);
      }
    }
  }

  const stampRows = <T extends Record<string, any>>(
    rows: T[],
    remapForeign?: (row: T) => T
  ): T[] =>
    rows.map((raw) => {
      const base = remapForeign ? remapForeign(raw) : raw;
      return {
        ...base,
        id: isCrossTenant ? (mapId(base.id) as string) : base.id,
        tenantId: targetTenantId,
      };
    });

  await db.transaction(
    'rw',
    [
      db.tenantProfiles,
      db.users,
      db.categories,
      db.products,
      db.sales,
      db.saleItems,
      db.payments,
      db.customers,
      db.creditTransactions,
      db.creditPayments,
      db.suppliers,
      db.purchases,
      db.purchaseItems,
      db.expenses,
      db.cashSessions,
      db.cashMovements,
      db.stockMovements,
      db.settings,
      db.auditLogs,
    ],
    async () => {
      const clearTenantTable = async (table: {
        toArray: () => Promise<Array<{id: string; tenantId?: string}>>;
        bulkDelete: (keys: string[]) => Promise<void>;
      }) => {
        const all = await table.toArray();
        const ids = all.filter((r) => belongsToTenant(r, targetTenantId)).map((r) => r.id);
        if (ids.length > 0) {
          await table.bulkDelete(ids);
        }
      };

      await Promise.all([
        clearTenantTable(db.users),
        clearTenantTable(db.categories),
        clearTenantTable(db.products),
        clearTenantTable(db.sales),
        clearTenantTable(db.saleItems),
        clearTenantTable(db.payments),
        clearTenantTable(db.customers),
        clearTenantTable(db.creditTransactions),
        clearTenantTable(db.creditPayments),
        clearTenantTable(db.suppliers),
        clearTenantTable(db.purchases),
        clearTenantTable(db.purchaseItems),
        clearTenantTable(db.expenses),
        clearTenantTable(db.cashSessions),
        clearTenantTable(db.cashMovements),
        clearTenantTable(db.stockMovements),
        clearTenantTable(db.settings),
        clearTenantTable(db.auditLogs),
      ]);

      const usersToPut = stampRows(t.users);
      const categoriesToPut = stampRows(t.categories);
      const productsToPut = stampRows(t.products, (r) => ({
        ...r,
        categoryId: mapId(r.categoryId),
        supplierId: mapId(r.supplierId) ?? null,
      }));
      const salesToPut = stampRows(t.sales, (r) => ({
        ...r,
        userId: mapId(r.userId),
        customerId: mapId(r.customerId) ?? null,
        cashSessionId: mapId(r.cashSessionId) ?? null,
        discountAuthorizedById: mapId(r.discountAuthorizedById),
      }));
      const saleItemsToPut = stampRows(t.saleItems, (r) => ({
        ...r,
        saleId: mapId(r.saleId),
        productId: mapId(r.productId),
      }));
      const paymentsToPut = stampRows(t.payments, (r) => ({
        ...r,
        saleId: mapId(r.saleId),
        creditTransactionId: mapId(r.creditTransactionId),
        customerId: mapId(r.customerId) ?? null,
        purchaseId: mapId(r.purchaseId),
        userId: mapId(r.userId),
      }));
      const customersToPut = stampRows(t.customers);
      const creditTxToPut = stampRows(t.creditTransactions, (r) => ({
        ...r,
        customerId: mapId(r.customerId),
        saleId: mapId(r.saleId),
      }));
      const creditPayToPut = stampRows(t.creditPayments, (r) => ({
        ...r,
        creditTransactionId: mapId(r.creditTransactionId),
        customerId: mapId(r.customerId),
        userId: mapId(r.userId),
        cashSessionId: mapId(r.cashSessionId) ?? null,
      }));
      const suppliersToPut = stampRows(t.suppliers);
      const purchasesToPut = stampRows(t.purchases, (r) => ({
        ...r,
        supplierId: mapId(r.supplierId),
        userId: mapId(r.userId),
      }));
      const purchaseItemsToPut = stampRows(t.purchaseItems, (r) => ({
        ...r,
        purchaseId: mapId(r.purchaseId),
        productId: mapId(r.productId),
      }));
      const expensesToPut = stampRows(t.expenses, (r) => ({
        ...r,
        cashSessionId: mapId(r.cashSessionId) ?? null,
        userId: mapId(r.userId),
      }));
      const cashSessionsToPut = stampRows(t.cashSessions, (r) => ({
        ...r,
        openedByUserId: mapId(r.openedByUserId),
        closedByUserId: mapId(r.closedByUserId),
      }));
      const cashMovementsToPut = stampRows(t.cashMovements, (r) => ({
        ...r,
        cashSessionId: mapId(r.cashSessionId),
        userId: mapId(r.userId),
        referenceId: mapId(r.referenceId),
      }));
      const stockMovementsToPut = stampRows(t.stockMovements, (r) => ({
        ...r,
        productId: mapId(r.productId),
        userId: mapId(r.userId),
      }));
      const settingsToPut = t.settings.map((s) => ({
        ...s,
        id: targetTenantId === DEFAULT_TENANT_ID ? 'default' : targetTenantId,
        tenantId: targetTenantId,
      }));
      const auditLogsToPut = stampRows(t.auditLogs, (r) => ({
        ...r,
        userId: mapId(r.userId),
      }));

      if (usersToPut.length) await db.users.bulkPut(usersToPut);
      if (categoriesToPut.length) await db.categories.bulkPut(categoriesToPut);
      if (productsToPut.length) await db.products.bulkPut(productsToPut);
      if (salesToPut.length) await db.sales.bulkPut(salesToPut);
      if (saleItemsToPut.length) await db.saleItems.bulkPut(saleItemsToPut);
      if (paymentsToPut.length) await db.payments.bulkPut(paymentsToPut);
      if (customersToPut.length) await db.customers.bulkPut(customersToPut);
      if (creditTxToPut.length) await db.creditTransactions.bulkPut(creditTxToPut);
      if (creditPayToPut.length) await db.creditPayments.bulkPut(creditPayToPut);
      if (suppliersToPut.length) await db.suppliers.bulkPut(suppliersToPut);
      if (purchasesToPut.length) await db.purchases.bulkPut(purchasesToPut);
      if (purchaseItemsToPut.length) await db.purchaseItems.bulkPut(purchaseItemsToPut);
      if (expensesToPut.length) await db.expenses.bulkPut(expensesToPut);
      if (cashSessionsToPut.length) await db.cashSessions.bulkPut(cashSessionsToPut);
      if (cashMovementsToPut.length) await db.cashMovements.bulkPut(cashMovementsToPut);
      if (stockMovementsToPut.length) await db.stockMovements.bulkPut(stockMovementsToPut);
      if (settingsToPut.length) await db.settings.bulkPut(settingsToPut);
      if (auditLogsToPut.length) await db.auditLogs.bulkPut(auditLogsToPut);

      if (t.tenantProfiles && t.tenantProfiles.length > 0 && !isCrossTenant) {
        const incomingProfile = t.tenantProfiles[0];
        await db.tenantProfiles.put({
          ...incomingProfile,
          id: targetTenantId,
          code: targetTenantId,
          tenantId: targetTenantId,
        });
      }

      await logAudit({
        tenantId: targetTenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'RESTAURO_BACKUP',
        entity: 'Backup',
        entityId: envelope.exportedAt,
        description: `Base de dados da empresa ${targetTenantId} restaurada a partir do backup de ${envelope.exportedAt}${isCrossTenant ? ` (origem: ${sourceTenantId})` : ''}.`,
      });
    }
  );
}

// ============================================================================
// PHASE 5: ZIP Export / Import, Scheduled Backups (5m / 21:00 / Weekly) & Alerts
// ============================================================================

export async function buildBackupZipBlob(
  actor: User,
  encryptionPassword?: string
): Promise<{blob: Blob; filename: string; record: BackupRecord}> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode exportar backups em ZIP.');
  }

  const tenantId = resolveTenantId(actor);
  const record = await createLocalBackupSnapshot('MANUAL', actor, tenantId);
  const profile = await db.tenantProfiles.get(tenantId);

  let backupFileContent = record.payloadJson;
  let encrypted = false;
  if (encryptionPassword && encryptionPassword.trim().length > 0) {
    const enc = await encryptStringAesGcm(record.payloadJson, encryptionPassword.trim());
    const envelope: EncryptedBackupEnvelope = {
      app: 'MERCEARIA_POS',
      encrypted: true,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      appVersion: APP_VERSION,
      tenantId,
      tenantName: profile?.commercialName,
      exportedAt: record.createdAt,
      ...enc,
    };
    backupFileContent = JSON.stringify(envelope);
    encrypted = true;
  }

  const checksum = await sha256Hex(backupFileContent);
  const zip = new JSZip();
  zip.file('backup.json', backupFileContent);
  zip.file(
    'manifest.json',
    JSON.stringify(
      {
        app: 'MERCEARIA_POS',
        appVersion: APP_VERSION,
        schemaVersion: BACKUP_SCHEMA_VERSION,
        tenantId,
        tenantName: profile?.commercialName || tenantId,
        exportedAt: record.createdAt,
        encrypted,
        checksumSha256: checksum,
        summary: record.summary,
      },
      null,
      2
    )
  );
  zip.file('checksum.sha256', `${checksum}  backup.json\n`);
  zip.file(
    'LEIA-ME.txt',
    [
      'MERCEARIA POS — Cópia de Segurança Completa',
      `Empresa: ${profile?.commercialName || tenantId} (${tenantId})`,
      `Exportado em: ${record.createdAt}`,
      `Encriptado (AES-256-GCM): ${encrypted ? 'Sim' : 'Não'}`,
      `Resumo: ${record.summary}`,
      '',
      'Para restaurar, abra Backup > Seleccionar Ficheiro e carregue este .zip directamente.',
    ].join('\n')
  );

  const blob = await zip.generateAsync({type: 'blob', compression: 'DEFLATE'});
  const baseName = formatBackupFilename(new Date(record.createdAt)).replace(/\.json$/i, '');
  const filename = `${baseName}_${tenantId}${encrypted ? '_ENCRIPTADO' : ''}.zip`;
  return {blob, filename, record};
}

export async function exportBackupZipFile(
  actor: User,
  encryptionPassword?: string
): Promise<void> {
  const {blob, filename} = await buildBackupZipBlob(actor, encryptionPassword);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function extractBackupJsonFromZip(
  zipInput: ArrayBuffer | Uint8Array | Blob
): Promise<string> {
  const zip = await JSZip.loadAsync(zipInput);
  const entry = zip.file('backup.json') || zip.file(/\.json$/i).find((f) => f.name !== 'manifest.json');
  if (!entry) {
    throw new Error('O ficheiro ZIP não contém nenhum ficheiro de backup válido (backup.json).');
  }
  return entry.async('string');
}

export async function validateUploadedBackupBuffer(
  fileName: string,
  buffer: ArrayBuffer,
  password?: string
): Promise<{envelope: BackupEnvelope; preview: BackupSummaryPreview}> {
  const isZip = fileName.toLowerCase().endsWith('.zip');
  const rawJson = isZip
    ? await extractBackupJsonFromZip(buffer)
    : new TextDecoder().decode(buffer);
  return validateBackupFileContent(rawJson, password);
}

export async function getLocalBackupPolicy(
  tenantId = resolveTenantId()
): Promise<LocalBackupPolicy> {
  const existing = await db.backupPolicies.get(tenantId);
  if (existing) return existing;
  const created: LocalBackupPolicy = {
    id: tenantId,
    tenantId,
    incrementalMinutes: 5,
    dailyTime: '21:00',
    weeklyDay: 0,
    notifyEmail: '',
    alertOnFailure: true,
    lastIncrementalAt: null,
    lastDailyAt: null,
    lastWeeklyAt: null,
    updatedAt: new Date().toISOString(),
  };
  await db.backupPolicies.put(created);
  return created;
}

export async function saveLocalBackupPolicy(
  policy: LocalBackupPolicy,
  fetchFn: typeof fetch = fetch
): Promise<LocalBackupPolicy> {
  const next = {...policy, updatedAt: new Date().toISOString()};
  await db.backupPolicies.put(next);
  try {
    const dev = await getLocalDeviceConfig(next.tenantId);
    if (dev?.deviceToken) {
      await fetchFn('/api/backups/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': next.tenantId,
          'x-device-token': dev.deviceToken,
        },
        body: JSON.stringify({
          tenantId: next.tenantId,
          incrementalMinutes: next.incrementalMinutes,
          dailyTime: next.dailyTime,
          weeklyDay: next.weeklyDay,
          notifyEmail: next.notifyEmail,
          alertOnFailure: next.alertOnFailure,
        }),
      });
    }
  } catch {
    // Offline: persisted locally
  }
  return next;
}

export async function uploadBackupToCloud(
  record: BackupRecord,
  tenantId = resolveTenantId(),
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  const device = await getLocalDeviceConfig(tenantId);
  if (!device || !device.deviceToken || device.status !== 'ACTIVE') {
    return false;
  }
  const res = await fetchFn('/api/backups/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId,
      'x-device-token': device.deviceToken,
    },
    body: JSON.stringify({
      id: record.id,
      type: record.type,
      sizeBytes: record.sizeBytes,
      summary: record.summary,
      encrypted: Boolean(record.encrypted),
      checksumSha256: record.checksumSha256 || null,
      appVersion: record.appVersion || APP_VERSION,
      payloadJson: record.payloadJson,
      createdAt: record.createdAt,
    }),
  });
  return res.ok;
}

export async function runScheduledBackupCheck(
  tenantId: string,
  actor?: User | null,
  now = new Date()
): Promise<{createdType?: BackupRecordType; uploaded?: boolean}> {
  const policy = await getLocalBackupPolicy(tenantId);
  const nowIso = now.toISOString();
  let createdRecord: BackupRecord | null = null;

  // 1. Weekly consolidated backup (Sunday / configured weekday)
  const weekDay = now.getDay();
  const lastWeeklyMs = policy.lastWeeklyAt ? new Date(policy.lastWeeklyAt).getTime() : 0;
  const daysSinceWeekly = (now.getTime() - lastWeeklyMs) / (24 * 3600 * 1000);
  if (weekDay === policy.weeklyDay && daysSinceWeekly >= 6) {
    createdRecord = await createLocalBackupSnapshot('SEMANAL', actor, tenantId);
    policy.lastWeeklyAt = nowIso;
  } else {
    // 2. Daily backup at configured HH:MM (default 21:00)
    const [hh, mm] = (policy.dailyTime || '21:00').split(':').map((n) => Number(n));
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const targetMinutes = (Number.isFinite(hh) ? hh : 21) * 60 + (Number.isFinite(mm) ? mm : 0);
    const todayPrefix = nowIso.slice(0, 10);
    const ranToday = policy.lastDailyAt?.startsWith(todayPrefix);
    if (!ranToday && currentMinutes >= targetMinutes) {
      createdRecord = await createLocalBackupSnapshot('DIARIO', actor, tenantId);
      policy.lastDailyAt = nowIso;
    } else {
      // 3. Incremental 5-minute snapshot
      const lastIncMs = policy.lastIncrementalAt
        ? new Date(policy.lastIncrementalAt).getTime()
        : 0;
      const minsSinceInc = (now.getTime() - lastIncMs) / (60 * 1000);
      if (minsSinceInc >= Math.max(1, policy.incrementalMinutes || 5)) {
        createdRecord = await createLocalBackupSnapshot('AUTO', actor, tenantId);
        policy.lastIncrementalAt = nowIso;
      }
    }
  }

  if (!createdRecord) {
    return {};
  }

  policy.updatedAt = nowIso;
  await db.backupPolicies.put(policy);

  let uploaded = false;
  if (typeof navigator === 'undefined' || navigator.onLine) {
    try {
      uploaded = await uploadBackupToCloud(createdRecord, tenantId);
    } catch {
      uploaded = false;
    }
  }

  return {createdType: createdRecord.type, uploaded};
}

