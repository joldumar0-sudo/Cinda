import {db} from '../database/db';
import type {LocalLicenseCache} from '../types/models';
import {resolveTenantId} from '../utils/tenantScope';

export type LicensePlanId = 'FREE' | 'BASIC' | 'PRO' | 'PREMIUM';

export interface PlanDefinition {
  id: LicensePlanId;
  name: string;
  monthlyPriceMt: number;
  maxDevices: number;
  maxUsers: number;
  maxProducts: number;
  storageMb: number;
  offlineGraceDays: number;
  highlights: string[];
}

export const PLAN_CATALOG: Record<LicensePlanId, PlanDefinition> = {
  FREE: {
    id: 'FREE',
    name: 'Gratuito',
    monthlyPriceMt: 0,
    maxDevices: 1,
    maxUsers: 2,
    maxProducts: 150,
    storageMb: 100,
    offlineGraceDays: 7,
    highlights: [
      '1 terminal local',
      'Até 2 utilizadores e 150 produtos',
      'POS offline-first completo e recibos térmicos',
      'Exportação JSON manual local',
    ],
  },
  BASIC: {
    id: 'BASIC',
    name: 'Básico',
    monthlyPriceMt: 750,
    maxDevices: 1,
    maxUsers: 4,
    maxProducts: 1000,
    storageMb: 500,
    offlineGraceDays: 14,
    highlights: [
      '1 terminal / dispositivo autorizado',
      'Até 4 utilizadores e 1.000 produtos',
      'Backups ZIP encriptados (AES-256 + SHA-256)',
      '500 MB de arquivo seguro na nuvem',
    ],
  },
  PRO: {
    id: 'PRO',
    name: 'Profissional',
    monthlyPriceMt: 1650,
    maxDevices: 3,
    maxUsers: 12,
    maxProducts: 5000,
    storageMb: 2048,
    offlineGraceDays: 14,
    highlights: [
      'Até 3 dispositivos sincronizados na nuvem',
      'Até 12 utilizadores com RBAC configurável e 5.000 produtos',
      'Alertas e relatórios por email (SMTP)',
      '2 GB de backups automáticos na nuvem',
    ],
  },
  PREMIUM: {
    id: 'PREMIUM',
    name: 'Premium',
    monthlyPriceMt: 3500,
    maxDevices: 10,
    maxUsers: 50,
    maxProducts: 50000,
    storageMb: 10240,
    offlineGraceDays: 30,
    highlights: [
      'Até 10 caixas/dispositivos simultâneos',
      'Até 50 utilizadores e catálogo até 50.000 produtos',
      'Período de tolerância offline de 30 dias + 10 GB cloud',
      'Canais Piloto/Fixado e suporte prioritário',
    ],
  },
};

export function normalizeClientPlan(plan?: string | null): LicensePlanId {
  if (plan === 'BUSINESS' || plan === 'PREMIUM') return 'PREMIUM';
  if (plan === 'PRO') return 'PRO';
  if (plan === 'BASIC') return 'BASIC';
  if (plan === 'FREE') return 'FREE';
  return 'PRO';
}

export interface LicenseEvaluation {
  license: LocalLicenseCache;
  operationalAllowed: boolean;
  cloudSyncAllowed: boolean;
  inOfflineGrace: boolean;
  graceDaysRemaining: number;
  daysUntilExpiry: number;
  statusLabel: string;
  warningMessage: string | null;
}

export async function ensureLocalLicense(
  tenantId = resolveTenantId()
): Promise<LocalLicenseCache> {
  const existing = await db.licenseCache.get(tenantId);
  if (existing) {
    const normalizedPlan = normalizeClientPlan((existing as {plan?: string}).plan);
    if (existing.plan !== normalizedPlan) {
      const updated = {...existing, plan: normalizedPlan};
      await db.licenseCache.put(updated);
      return updated;
    }
    return existing;
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 3600 * 1000).toISOString();
  const trial: LocalLicenseCache = {
    id: tenantId,
    tenantId,
    plan: 'PRO',
    status: 'TRIAL',
    maxDevices: PLAN_CATALOG.PRO.maxDevices,
    maxUsers: PLAN_CATALOG.PRO.maxUsers,
    maxProducts: PLAN_CATALOG.PRO.maxProducts,
    storageMb: PLAN_CATALOG.PRO.storageMb,
    offlineGraceDays: PLAN_CATALOG.PRO.offlineGraceDays,
    issuedAt: now.toISOString(),
    expiresAt,
    lastVerifiedAt: now.toISOString(),
    signature: 'local-trial',
    updatedAt: now.toISOString(),
  };
  await db.licenseCache.put(trial);
  return trial;
}

export function evaluateLicense(
  licenseInput: LocalLicenseCache,
  now = new Date()
): LicenseEvaluation {
  const planId = normalizeClientPlan((licenseInput as {plan?: string}).plan);
  const planDef = PLAN_CATALOG[planId];
  const license: LocalLicenseCache = {
    ...licenseInput,
    plan: planId,
    maxProducts: licenseInput.maxProducts ?? planDef.maxProducts,
    storageMb: licenseInput.storageMb ?? planDef.storageMb,
  };

  const msPerDay = 24 * 3600 * 1000;
  const expiresMs = new Date(license.expiresAt).getTime();
  const verifiedMs = new Date(license.lastVerifiedAt || license.issuedAt).getTime();

  const daysUntilExpiry = Math.ceil((expiresMs - now.getTime()) / msPerDay);
  const daysSinceVerified = Math.max(0, Math.floor((now.getTime() - verifiedMs) / msPerDay));
  const graceDaysRemaining = Math.max(0, license.offlineGraceDays - daysSinceVerified);

  if (license.status === 'SUSPENDED') {
    return {
      license,
      operationalAllowed: false,
      cloudSyncAllowed: false,
      inOfflineGrace: false,
      graceDaysRemaining: 0,
      daysUntilExpiry,
      statusLabel: 'Suspensa',
      warningMessage: 'Licença suspensa. Contacte o suporte comercial para reactivação.',
    };
  }

  const isExpired = license.status === 'EXPIRED' || expiresMs < now.getTime();
  const inOfflineGrace =
    (isExpired || license.status === 'PAST_DUE') && graceDaysRemaining > 0;

  if (isExpired && graceDaysRemaining <= 0) {
    return {
      license,
      operationalAllowed: true,
      cloudSyncAllowed: false,
      inOfflineGrace: false,
      graceDaysRemaining: 0,
      daysUntilExpiry,
      statusLabel: 'Expirada',
      warningMessage:
        'Licença expirada e período de tolerância offline esgotado. Renove o plano para retomar sincronização e novos dispositivos.',
    };
  }

  if (inOfflineGrace) {
    return {
      license,
      operationalAllowed: true,
      cloudSyncAllowed: false,
      inOfflineGrace: true,
      graceDaysRemaining,
      daysUntilExpiry,
      statusLabel: 'Período de Tolerância Offline',
      warningMessage: `Modo de tolerância offline activo (${graceDaysRemaining} dias restantes). O POS continua operacional.`,
    };
  }

  const warningMessage =
    daysUntilExpiry <= 7
      ? `A sua licença ${planDef.name} expira em ${Math.max(0, daysUntilExpiry)} dia(s).`
      : null;

  return {
    license,
    operationalAllowed: true,
    cloudSyncAllowed: license.plan !== 'FREE' && license.plan !== 'BASIC',
    inOfflineGrace: false,
    graceDaysRemaining,
    daysUntilExpiry,
    statusLabel: license.status === 'TRIAL' ? 'Período Experimental' : 'Activa',
    warningMessage,
  };
}

export async function syncLicenseFromServer(
  tenantId = resolveTenantId(),
  fetchFn: typeof fetch = fetch
): Promise<LocalLicenseCache> {
  try {
    const devCfg = await db.deviceConfigs.get(tenantId);
    const headers: Record<string, string> = {'x-tenant-id': tenantId};
    if (devCfg?.deviceToken) {
      headers['x-device-token'] = devCfg.deviceToken;
    }
    const res = await fetchFn(`/api/tenants/${encodeURIComponent(tenantId)}/license`, {
      headers,
    });
    if (res.ok) {
      const data = (await res.json()) as {license?: LocalLicenseCache};
      if (data.license) {
        const stored: LocalLicenseCache = {
          ...data.license,
          plan: normalizeClientPlan((data.license as {plan?: string}).plan),
          id: tenantId,
          tenantId,
          lastVerifiedAt: new Date().toISOString(),
        };
        await db.licenseCache.put(stored);
        return stored;
      }
    }
  } catch {
    // Offline: fallback silently to local license cache
  }
  return ensureLocalLicense(tenantId);
}
