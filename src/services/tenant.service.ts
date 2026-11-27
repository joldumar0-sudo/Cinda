import {db, DEFAULT_CATEGORIES, DEFAULT_TENANT_ID} from '../database/db';
import {ProductUnit, SyncStatus, UserRole} from '../types/enums';
import type {StoreSettings, TenantProfile, User} from '../types/models';
import {generateSaltHex, hashPin} from '../utils/crypto';
import {generateUUID} from '../utils/identifiers';
import {logAudit} from './audit.service';
import {OWNER_PERMISSIONS} from './authentication.service';

const ACTIVE_TENANT_STORAGE_KEY = 'mercearia_pos_active_tenant_id';
let memoryActiveTenantId: string = DEFAULT_TENANT_ID;
const listeners = new Set<(tenantId: string) => void>();

function readStoredTenantId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(ACTIVE_TENANT_STORAGE_KEY) || memoryActiveTenantId;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return memoryActiveTenantId;
}

export function getActiveTenantId(): string {
  const id = readStoredTenantId();
  memoryActiveTenantId = id || DEFAULT_TENANT_ID;
  return memoryActiveTenantId;
}

export function setActiveTenantId(tenantId: string): void {
  const clean = tenantId.trim() || DEFAULT_TENANT_ID;
  memoryActiveTenantId = clean;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, clean);
    }
  } catch {
    // Ignore storage access errors
  }
  listeners.forEach((cb) => cb(clean));
}

export function subscribeActiveTenant(cb: (tenantId: string) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export async function getTenantSettings(
  tenantId = getActiveTenantId()
): Promise<StoreSettings | undefined> {
  const byTenant = await db.settings.where('tenantId').equals(tenantId).first();
  if (byTenant) return byTenant;
  if (tenantId === DEFAULT_TENANT_ID) {
    return db.settings.get('default');
  }
  return db.settings.get(tenantId);
}

export async function getTenantProfile(
  tenantId = getActiveTenantId()
): Promise<TenantProfile | undefined> {
  return db.tenantProfiles.get(tenantId);
}

export async function listTenants(): Promise<TenantProfile[]> {
  return db.tenantProfiles.orderBy('code').toArray();
}

export async function ensureTenantSetup(
  tenantId = getActiveTenantId()
): Promise<{profile: TenantProfile; settings: StoreSettings}> {
  const now = new Date().toISOString();
  let settings = await getTenantSettings(tenantId);

  if (!settings) {
    const settingsId = tenantId === DEFAULT_TENANT_ID ? 'default' : tenantId;
    settings = {
      id: settingsId,
      tenantId,
      storeName: 'Minha Mercearia',
      address: 'Maputo, Moçambique',
      phone: '',
      nuit: '',
      receiptFooterMessage: 'Obrigado pela preferência! Volte sempre.',
      currency: 'MT',
      dateFormat: 'DD/MM/YYYY',
      allowNegativeStock: false,
      requireOpenCashForSale: true,
      defaultCreditLimitCents: 500000,
      expiryAlertDays: 30,
      autoLockMinutes: 15,
      autoBackupEnabled: true,
      maxAutoBackups: 12,
      printerWidth: '80mm',
      customUnits: Object.values(ProductUnit),
      demoInstalled: false,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };
    await db.settings.put(settings);
  } else if (!settings.tenantId) {
    await db.settings.update(settings.id, {tenantId});
    settings = {...settings, tenantId};
  }

  let profile = await db.tenantProfiles.get(tenantId);
  if (!profile) {
    profile = {
      id: tenantId,
      tenantId,
      code: tenantId,
      commercialName: settings.storeName || 'Minha Mercearia',
      legalName: settings.storeName || 'Minha Mercearia, Lda',
      logoDataUrl: settings.logoDataUrl,
      nuit: settings.nuit || '',
      address: settings.address || 'Maputo, Moçambique',
      phone: settings.phone || '',
      email: '',
      ownerName: '',
      currency: 'MT',
      language: 'pt-MZ',
      theme: 'light',
      primaryColor: '#047857',
      secondaryColor: '#0f172a',
      receiptHeaderMessage: '',
      receiptFooterMessage:
        settings.receiptFooterMessage || 'Obrigado pela preferência! Volte sempre.',
      printConfig: settings.printerWidth === '58mm' ? '58mm' : '80mm',
      active: true,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };
    await db.tenantProfiles.put(profile);
  }

  const tenantCategoriesCount = await db.categories
    .filter((c) => (c.tenantId || DEFAULT_TENANT_ID) === tenantId)
    .count();
  if (tenantCategoriesCount === 0) {
    await db.categories.bulkAdd(
      DEFAULT_CATEGORIES.map((name) => ({
        id: generateUUID(),
        tenantId,
        name,
        active: true,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      }))
    );
  }

  return {profile, settings};
}

export async function generateNextTenantCode(): Promise<string> {
  const existing = await db.tenantProfiles.toArray();
  let maxNum = 0;
  for (const t of existing) {
    const match = /^MERC_(\d+)$/.exec(t.code || t.id);
    if (match) {
      maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
    }
  }
  const next = maxNum + 1;
  return `MERC_${String(next).padStart(4, '0')}`;
}

export interface CreateTenantInput {
  code?: string;
  commercialName: string;
  legalName?: string;
  ownerName: string;
  ownerPin: string;
  nuit?: string;
  address?: string;
  phone?: string;
  email?: string;
  primaryColor?: string;
  secondaryColor?: string;
  theme?: 'light' | 'dark';
}

export async function createLocalTenant(
  input: CreateTenantInput
): Promise<{tenant: TenantProfile; owner: User; settings: StoreSettings}> {
  if (!input.commercialName.trim()) {
    throw new Error('Indique o nome comercial da mercearia.');
  }
  if (!input.ownerName.trim()) {
    throw new Error('Indique o nome da Proprietária da mercearia.');
  }
  if (!/^\d{4,8}$/.test(input.ownerPin.trim())) {
    throw new Error('O PIN inicial da Proprietária deve ter 4 a 8 dígitos.');
  }

  const code = input.code?.trim() || (await generateNextTenantCode());
  const duplicate = await db.tenantProfiles.get(code);
  if (duplicate) {
    throw new Error(`Já existe uma empresa registada com o código ${code}.`);
  }

  const now = new Date().toISOString();
  const profile: TenantProfile = {
    id: code,
    tenantId: code,
    code,
    commercialName: input.commercialName.trim(),
    legalName: (input.legalName || input.commercialName).trim(),
    nuit: (input.nuit || '').trim(),
    address: (input.address || 'Maputo, Moçambique').trim(),
    phone: (input.phone || '').trim(),
    email: (input.email || '').trim(),
    ownerName: input.ownerName.trim(),
    currency: 'MT',
    language: 'pt-MZ',
    theme: input.theme || 'light',
    primaryColor: input.primaryColor || '#047857',
    secondaryColor: input.secondaryColor || '#0f172a',
    receiptHeaderMessage: '',
    receiptFooterMessage: 'Obrigado pela preferência! Volte sempre.',
    printConfig: '80mm',
    active: true,
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  const settings: StoreSettings = {
    id: code,
    tenantId: code,
    storeName: profile.commercialName,
    address: profile.address,
    phone: profile.phone,
    nuit: profile.nuit,
    receiptFooterMessage: profile.receiptFooterMessage,
    currency: 'MT',
    dateFormat: 'DD/MM/YYYY',
    allowNegativeStock: false,
    requireOpenCashForSale: true,
    defaultCreditLimitCents: 500000,
    expiryAlertDays: 30,
    autoLockMinutes: 15,
    autoBackupEnabled: true,
    maxAutoBackups: 12,
    printerWidth: '80mm',
    customUnits: Object.values(ProductUnit),
    demoInstalled: false,
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  const salt = generateSaltHex();
  const pinHash = await hashPin(input.ownerPin.trim(), salt);
  const owner: User = {
    id: generateUUID(),
    tenantId: code,
    name: input.ownerName.trim(),
    role: UserRole.PROPRIETARIA,
    pinHash,
    pinSalt: salt,
    active: true,
    failedAttempts: 0,
    lockedUntil: null,
    permissions: {...OWNER_PERMISSIONS},
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction(
    'rw',
    [db.tenantProfiles, db.settings, db.categories, db.users, db.auditLogs],
    async () => {
      await db.tenantProfiles.put(profile);
      await db.settings.put(settings);
      await db.users.add(owner);
      await db.categories.bulkAdd(
        DEFAULT_CATEGORIES.map((name) => ({
          id: generateUUID(),
          tenantId: code,
          name,
          active: true,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        }))
      );
      await logAudit({
        tenantId: code,
        userId: owner.id,
        userName: owner.name,
        action: 'CRIAR_EMPRESA',
        entity: 'TenantProfile',
        entityId: code,
        description: `Mercearia registada: ${profile.commercialName} (${code}).`,
      });
    }
  );

  return {tenant: profile, owner, settings};
}

export async function updateTenantBranding(
  actor: User,
  tenantId: string,
  updates: Partial<
    Omit<TenantProfile, 'id' | 'code' | 'tenantId' | 'createdAt' | 'updatedAt' | 'syncStatus'>
  >
): Promise<TenantProfile> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode alterar a identidade da mercearia.');
  }

  const existing = await db.tenantProfiles.get(tenantId);
  if (!existing) {
    throw new Error('Empresa não encontrada.');
  }

  const now = new Date().toISOString();
  const next: TenantProfile = {
    ...existing,
    ...updates,
    commercialName: (updates.commercialName ?? existing.commercialName).trim() || existing.commercialName,
    legalName: (updates.legalName ?? existing.legalName).trim(),
    nuit: (updates.nuit ?? existing.nuit).trim(),
    address: (updates.address ?? existing.address).trim(),
    phone: (updates.phone ?? existing.phone).trim(),
    email: (updates.email ?? existing.email).trim(),
    ownerName: (updates.ownerName ?? existing.ownerName).trim(),
    receiptHeaderMessage: (updates.receiptHeaderMessage ?? existing.receiptHeaderMessage).trim(),
    receiptFooterMessage: (updates.receiptFooterMessage ?? existing.receiptFooterMessage).trim(),
    updatedAt: now,
  };

  await db.transaction('rw', [db.tenantProfiles, db.settings, db.auditLogs], async () => {
    await db.tenantProfiles.put(next);
    const settings = await getTenantSettings(tenantId);
    if (settings) {
      await db.settings.update(settings.id, {
        storeName: next.commercialName,
        logoDataUrl: next.logoDataUrl,
        address: next.address,
        phone: next.phone,
        nuit: next.nuit,
        receiptFooterMessage: next.receiptFooterMessage,
        currency: next.currency,
        printerWidth: next.printConfig === '58mm' ? '58mm' : '80mm',
        updatedAt: now,
      });
    }

    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'ACTUALIZAR_IDENTIDADE_EMPRESA',
      entity: 'TenantProfile',
      entityId: tenantId,
      description: `Identidade visual e dados actualizados para ${next.commercialName}.`,
    });
  });

  return next;
}

export async function switchActiveTenant(tenantId: string): Promise<TenantProfile> {
  const tenant = await db.tenantProfiles.get(tenantId);
  if (!tenant || !tenant.active) {
    throw new Error('Mercearia não encontrada ou inactiva.');
  }
  await ensureTenantSetup(tenantId);
  setActiveTenantId(tenantId);
  return tenant;
}
