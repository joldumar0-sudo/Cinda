import {useEffect, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {DEFAULT_TENANT_ID} from '../database/db';
import {
  getActiveTenantId,
  getTenantProfile,
  getTenantSettings,
  subscribeActiveTenant,
} from '../services/tenant.service';
import type {StoreSettings, TenantProfile} from '../types/models';

export function useActiveTenantId(): string {
  const [tenantId, setTenantId] = useState<string>(() => getActiveTenantId());

  useEffect(() => {
    setTenantId(getActiveTenantId());
    return subscribeActiveTenant((next) => setTenantId(next));
  }, []);

  return tenantId || DEFAULT_TENANT_ID;
}

export function useActiveTenantProfile(): TenantProfile | undefined {
  const tenantId = useActiveTenantId();
  return useLiveQuery(() => getTenantProfile(tenantId), [tenantId]);
}

export function useTenantSettings(): StoreSettings | undefined {
  const tenantId = useActiveTenantId();
  return useLiveQuery(() => getTenantSettings(tenantId), [tenantId]);
}
