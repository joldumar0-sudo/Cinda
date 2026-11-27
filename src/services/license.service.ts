import {db} from '../database/db';
import type {LocalLicenseCache} from '../types/models';
import {resolveTenantId} from '../utils/tenantScope';

export type LicensePlanId = 'BASIC' | 'PRO' | 'BUSINESS';

export interface PlanDefinition {
  id: LicensePlanId;
  name: string;
  monthlyPriceMt: number;
  maxDevices: number;
  maxUsers: number;
  offlineGraceDays: number;
  highlights: string[];
}

export const PLAN_CATALOG: Record<LicensePlanId, PlanDefinition> = {
  BASIC: {
    id: 'BASIC',
    name: 'Básico',
    monthlyPriceMt: 750,
    maxDevices: 1,
    maxUsers: 3,
    offlineGraceDays: 14,
    highlights: [
      '1 terminal / dispositivo autorizado',
      'Até 3 utilizadores (Proprietária + Vendedores)',
      'POS offline-first completo, stock, caixa e fiado',
      'Backups locais manuais e automáticos',
    ],
  },
  PRO: {
    id: 'PRO',
    name: 'Profissional',
    monthlyPriceMt: 1650,
    maxDevices: 3,
    maxUsers: 10,
    offlineGraceDays: 14,
    highlights: [
      'Até 3 dispositivos sincronizados na nuvem',
      'Até 10 utilizadores com controlo de permissões',
      'Backups ZIP encriptados (AES-256) + alertas por email',
      'Relatórios avançados de margem e lucro',
    ],
  },
  BUSINESS: {
    id: 'BUSINESS',
    name: 'Empresarial',
    monthlyPriceMt: 3500,
    maxDevices: 10,
    maxUsers: 30,
    offlineGraceDays: 30,
    highlights: [
      'Até 10 caixas/dispositivos simultâneos',
      'Até 30 utilizadores e múltiplas lojas',
      'Período de tolerância offline de 30 dias',
      'Canais de actualização Piloto/Fixado e suporte prioritário',
    ],
  },
};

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
  if (existing) return existing;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 3600 * 1000).toISOString();
  const trial: LocalLicenseCache = {
    id: tenantId,
    tenantId,
    plan: 'PRO',
    status: 'TRIAL',
    maxDevices: PLAN_CATALOG.PRO.maxDevices,
    maxUsers: PLAN_CATALOG.PRO.maxUsers,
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
  license: LocalLicenseCache,
  now = new Date()
): LicenseEvaluation {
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
      operationalAllowed: true, // Never hard-lock local POS checkout abruptly; warn & restrict cloud/new devices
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
      ? `A sua licença ${PLAN_CATALOG[license.plan].name} expira em ${Math.max(0, daysUntilExpiry)} dia(s).`
      : null;

  return {
    license,
    operationalAllowed: true,
    cloudSyncAllowed: license.plan !== 'BASIC',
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
    const res = await fetchFn(`/api/tenants/${encodeURIComponent(tenantId)}/license`);
    if (res.ok) {
      const data = (await res.json()) as {license?: LocalLicenseCache};
      if (data.license) {
        const stored: LocalLicenseCache = {
          ...data.license,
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
