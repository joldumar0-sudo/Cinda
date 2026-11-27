import {DEFAULT_TENANT_ID} from '../database/db';
import {getActiveTenantId} from '../services/tenant.service';

export function resolveTenantId(explicitOrActor?: string | {tenantId?: string} | null): string {
  if (typeof explicitOrActor === 'string' && explicitOrActor.trim()) {
    return explicitOrActor.trim();
  }
  if (explicitOrActor && typeof explicitOrActor === 'object' && explicitOrActor.tenantId) {
    return explicitOrActor.tenantId;
  }
  return getActiveTenantId();
}

export function belongsToTenant(
  record: {tenantId?: string} | undefined | null,
  tenantId: string
): boolean {
  if (!record) return false;
  return (record.tenantId || DEFAULT_TENANT_ID) === tenantId;
}
