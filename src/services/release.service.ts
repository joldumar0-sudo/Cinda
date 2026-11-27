import {db} from '../database/db';
import type {LocalReleaseState, User} from '../types/models';
import {resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';
import {APP_VERSION, createLocalBackupSnapshot} from './backup.service';

export interface ReleaseCheckResult {
  channelId: 'STABLE' | 'PILOT' | 'BETA' | 'PINNED';
  pinnedVersion?: string | null;
  updateAvailable: boolean;
  compatible: boolean;
  latestRelease: {
    id: string;
    version: string;
    channelId: 'STABLE' | 'PILOT' | 'BETA' | 'PINNED';
    minSchemaVersion: number;
    preUpdateBackupRequired: boolean;
    rollbackSupported: boolean;
    releaseNotes: string;
    publishedAt: string;
  } | null;
}

export interface EffectiveFeatureFlag {
  key: string;
  label: string;
  description: string;
  enabledByDefault: boolean;
  minPlan: 'BASIC' | 'PRO' | 'BUSINESS';
  effectiveEnabled: boolean;
  overridden: boolean;
}

export async function getLocalReleaseState(
  tenantId = resolveTenantId()
): Promise<LocalReleaseState> {
  const existing = await db.releaseStates.get(tenantId);
  if (existing) return existing;
  const initial: LocalReleaseState = {
    id: tenantId,
    tenantId,
    currentVersion: APP_VERSION,
    channelId: 'STABLE',
    pinnedVersion: null,
    lastCheckedAt: null,
    lastUpdatedAt: null,
    rollbackVersion: null,
  };
  await db.releaseStates.put(initial);
  return initial;
}

export async function checkForReleaseUpdates(
  tenantId = resolveTenantId(),
  fetchFn: typeof fetch = fetch
): Promise<ReleaseCheckResult> {
  const state = await getLocalReleaseState(tenantId);
  const res = await fetchFn(
    `/api/releases/check?tenantId=${encodeURIComponent(tenantId)}&version=${encodeURIComponent(
      state.currentVersion
    )}&schema=3`
  );
  if (!res.ok) {
    throw new Error('Não foi possível verificar actualizações neste momento.');
  }
  const data = (await res.json()) as ReleaseCheckResult;
  await db.releaseStates.update(tenantId, {
    channelId: data.channelId,
    pinnedVersion: data.pinnedVersion ?? null,
    lastCheckedAt: new Date().toISOString(),
  });
  return data;
}

export async function applyReleaseUpdate(
  actor: User,
  tenantId: string,
  targetVersion: string,
  channelId: LocalReleaseState['channelId']
): Promise<LocalReleaseState> {
  const current = await getLocalReleaseState(tenantId);
  // Mandatory pre-update safety backup before applying any release change
  await createLocalBackupSnapshot('PRE_ACTUALIZACAO', actor, tenantId);

  const now = new Date().toISOString();
  const next: LocalReleaseState = {
    ...current,
    rollbackVersion: current.currentVersion,
    currentVersion: targetVersion,
    channelId,
    lastUpdatedAt: now,
  };
  await db.releaseStates.put(next);

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'ACTUALIZACAO_VERSAO',
    entity: 'ReleaseState',
    entityId: tenantId,
    description: `Aplicação actualizada de v${current.currentVersion} para v${targetVersion} (canal ${channelId}) com backup pré-actualização.`,
  });

  return next;
}

export async function rollbackReleaseUpdate(
  actor: User,
  tenantId: string
): Promise<LocalReleaseState> {
  const current = await getLocalReleaseState(tenantId);
  if (!current.rollbackVersion) {
    throw new Error('Não existe versão anterior disponível para reversão.');
  }
  await createLocalBackupSnapshot('PRE_ACTUALIZACAO', actor, tenantId);
  const now = new Date().toISOString();
  const restoredVersion = current.rollbackVersion;
  const next: LocalReleaseState = {
    ...current,
    currentVersion: restoredVersion,
    rollbackVersion: current.currentVersion,
    lastUpdatedAt: now,
  };
  await db.releaseStates.put(next);

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'REVERSAO_VERSAO',
    entity: 'ReleaseState',
    entityId: tenantId,
    description: `Versão revertida de v${current.currentVersion} para v${restoredVersion}.`,
  });

  return next;
}

export async function fetchTenantFeatureFlags(
  tenantId = resolveTenantId(),
  fetchFn: typeof fetch = fetch
): Promise<EffectiveFeatureFlag[]> {
  try {
    const res = await fetchFn(
      `/api/tenants/${encodeURIComponent(tenantId)}/feature-flags`
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {flags?: EffectiveFeatureFlag[]};
    return data.flags || [];
  } catch {
    return [];
  }
}
