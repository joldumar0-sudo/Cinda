import {db} from '../database/db';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';

export interface LogAuditInput {
  tenantId?: string;
  userId: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string;
  description: string;
}

export async function logAudit(input: LogAuditInput): Promise<void> {
  const tenantId = resolveTenantId(input.tenantId);
  await db.auditLogs.add({
    id: generateUUID(),
    tenantId,
    userId: input.userId,
    userName: input.userName,
    action: input.action,
    entity: input.entity,
    entityId: input.entityId,
    description: input.description,
    createdAt: new Date().toISOString(),
  });
}

export async function getAuditLogs(limit = 250, tenantId = resolveTenantId()) {
  const all = await db.auditLogs.orderBy('createdAt').reverse().toArray();
  return all.filter((l) => belongsToTenant(l, tenantId)).slice(0, limit);
}
