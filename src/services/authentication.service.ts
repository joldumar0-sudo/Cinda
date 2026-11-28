import {db, ensureInitialSettings} from '../database/db';
import {SyncStatus, UserRole} from '../types/enums';
import type {User, UserPermissions} from '../types/models';
import {generateSaltHex, hashPin, verifyPin} from '../utils/crypto';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000; // 60 seconds base lockout, scales on repeated blocks

export const ROLE_LABELS: Record<UserRole, string> = {
  [UserRole.PROPRIETARIA]: 'Proprietária',
  [UserRole.GESTOR]: 'Gestor(a)',
  [UserRole.SUPERVISOR]: 'Supervisor(a)',
  [UserRole.CAIXA]: 'Caixa',
  [UserRole.ARMAZEM]: 'Armazém',
  [UserRole.VENDEDOR]: 'Vendedor(a)',
};

export const OWNER_PERMISSIONS: UserPermissions = {
  canSell: true,
  canReceivePayments: true,
  canApplyDiscount: true,
  canViewOwnSales: true,
  canCreateCustomerOnSale: true,
  canOpenCash: true,
  canManageProducts: true,
  canManageStock: true,
  canViewReports: true,
  canManageSuppliersPurchases: true,
  canManageExpenses: true,
  canManageCustomersCredit: true,
};

export const DEFAULT_SELLER_PERMISSIONS: UserPermissions = {
  canSell: true,
  canReceivePayments: true,
  canApplyDiscount: false,
  canViewOwnSales: true,
  canCreateCustomerOnSale: false,
  canOpenCash: false,
  canManageProducts: false,
  canManageStock: false,
  canViewReports: false,
  canManageSuppliersPurchases: false,
  canManageExpenses: false,
  canManageCustomersCredit: false,
};

export const ROLE_PERMISSION_PRESETS: Record<UserRole, UserPermissions> = {
  [UserRole.PROPRIETARIA]: {...OWNER_PERMISSIONS},
  [UserRole.GESTOR]: {
    canSell: true,
    canReceivePayments: true,
    canApplyDiscount: true,
    canViewOwnSales: true,
    canCreateCustomerOnSale: true,
    canOpenCash: true,
    canManageProducts: true,
    canManageStock: true,
    canViewReports: true,
    canManageSuppliersPurchases: true,
    canManageExpenses: true,
    canManageCustomersCredit: true,
  },
  [UserRole.SUPERVISOR]: {
    canSell: true,
    canReceivePayments: true,
    canApplyDiscount: true,
    canViewOwnSales: true,
    canCreateCustomerOnSale: true,
    canOpenCash: true,
    canManageProducts: true,
    canManageStock: true,
    canViewReports: true,
    canManageSuppliersPurchases: false,
    canManageExpenses: false,
    canManageCustomersCredit: true,
  },
  [UserRole.CAIXA]: {
    canSell: true,
    canReceivePayments: true,
    canApplyDiscount: false,
    canViewOwnSales: true,
    canCreateCustomerOnSale: true,
    canOpenCash: true,
    canManageProducts: false,
    canManageStock: false,
    canViewReports: false,
    canManageSuppliersPurchases: false,
    canManageExpenses: false,
    canManageCustomersCredit: true,
  },
  [UserRole.ARMAZEM]: {
    canSell: false,
    canReceivePayments: false,
    canApplyDiscount: false,
    canViewOwnSales: false,
    canCreateCustomerOnSale: false,
    canOpenCash: false,
    canManageProducts: true,
    canManageStock: true,
    canViewReports: false,
    canManageSuppliersPurchases: true,
    canManageExpenses: false,
    canManageCustomersCredit: false,
  },
  [UserRole.VENDEDOR]: {...DEFAULT_SELLER_PERMISSIONS},
};

export async function hasAnyUsers(tenantId = resolveTenantId()): Promise<boolean> {
  await ensureInitialSettings(tenantId);
  const count = await db.users.filter((u) => belongsToTenant(u, tenantId)).count();
  return count > 0;
}

export async function getActiveUsers(tenantId = resolveTenantId()): Promise<User[]> {
  return db.users
    .filter((u) => u.active && belongsToTenant(u, tenantId))
    .toArray();
}

export async function getAllUsers(tenantId = resolveTenantId()): Promise<User[]> {
  return db.users.filter((u) => belongsToTenant(u, tenantId)).toArray();
}

export async function setupInitialOwner(
  name: string,
  pin: string,
  tenantId = resolveTenantId()
): Promise<User> {
  const existingCount = await db.users
    .filter((u) => belongsToTenant(u, tenantId))
    .count();
  if (existingCount > 0) {
    throw new Error('Já existe uma conta configurada nesta empresa.');
  }

  const now = new Date().toISOString();
  const salt = generateSaltHex();
  const pinHash = await hashPin(pin, salt);

  const owner: User = {
    id: generateUUID(),
    tenantId,
    name: name.trim(),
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

  await db.users.add(owner);
  await logAudit({
    tenantId,
    userId: owner.id,
    userName: owner.name,
    action: 'CONFIGURACAO_INICIAL',
    entity: 'User',
    entityId: owner.id,
    description: `Proprietária inicial registada: ${owner.name}`,
  });

  return owner;
}

export interface LoginResult {
  success: boolean;
  user?: User;
  error?: string;
  lockedRemainingSeconds?: number;
}

export async function authenticateWithPin(userId: string, pin: string): Promise<LoginResult> {
  const user = await db.users.get(userId);
  if (!user || !user.active) {
    return {success: false, error: 'Utilizador não encontrado ou inactivo.'};
  }

  const nowMs = Date.now();
  if (user.lockedUntil) {
    const lockUntilMs = new Date(user.lockedUntil).getTime();
    if (lockUntilMs > nowMs) {
      const remaining = Math.ceil((lockUntilMs - nowMs) / 1000);
      return {
        success: false,
        error: `Conta temporariamente bloqueada. Aguarde ${remaining} segundos.`,
        lockedRemainingSeconds: remaining,
      };
    }
  }

  const valid = await verifyPin(pin, user.pinSalt, user.pinHash);
  if (!valid) {
    const nextFailed = (user.failedAttempts || 0) + 1;
    let lockedUntil: string | null = null;
    if (nextFailed >= MAX_FAILED_ATTEMPTS) {
      const multiplier = Math.min(5, Math.floor(nextFailed / MAX_FAILED_ATTEMPTS));
      lockedUntil = new Date(nowMs + LOCKOUT_MS * multiplier).toISOString();
    }

    await db.users.update(user.id, {
      failedAttempts: nextFailed,
      lockedUntil,
      updatedAt: new Date().toISOString(),
    });

    await logAudit({
      tenantId: resolveTenantId(user),
      userId: user.id,
      userName: user.name,
      action: 'LOGIN_FALHADO',
      entity: 'User',
      entityId: user.id,
      description: lockedUntil
        ? `Tentativa falhada (${nextFailed}x). Utilizador bloqueado temporariamente.`
        : `PIN incorrecto inserido (tentativa ${nextFailed}/${MAX_FAILED_ATTEMPTS}).`,
    });

    if (lockedUntil) {
      const remaining = Math.ceil((new Date(lockedUntil).getTime() - nowMs) / 1000);
      return {
        success: false,
        error: `Demasiadas tentativas falhadas. Bloqueado por ${remaining} segundos.`,
        lockedRemainingSeconds: remaining,
      };
    }

    return {
      success: false,
      error: `PIN incorrecto. Restam ${MAX_FAILED_ATTEMPTS - nextFailed} tentativas.`,
    };
  }

  await db.users.update(user.id, {
    failedAttempts: 0,
    lockedUntil: null,
    updatedAt: new Date().toISOString(),
  });

  await logAudit({
    tenantId: resolveTenantId(user),
    userId: user.id,
    userName: user.name,
    action: 'LOGIN',
    entity: 'User',
    entityId: user.id,
    description: `Sessão iniciada por ${user.name} (${user.role}).`,
  });

  return {
    success: true,
    user: {...user, failedAttempts: 0, lockedUntil: null},
  };
}

export interface OwnerAuthorizationResult {
  success: boolean;
  owner?: User;
  error?: string;
  lockedRemainingSeconds?: number;
}

export async function authorizeOwnerActionByPin(
  pin: string,
  context?: {
    tenantId?: string;
    actorId?: string;
    actorName?: string;
    actionLabel?: string;
    targetOwnerId?: string;
  }
): Promise<OwnerAuthorizationResult> {
  const tenantId = resolveTenantId(context?.tenantId);
  const cleanPin = pin.trim();
  const activeOwners = await db.users
    .filter(
      (u) =>
        u.active &&
        u.role === UserRole.PROPRIETARIA &&
        belongsToTenant(u, tenantId) &&
        (!context?.targetOwnerId || u.id === context.targetOwnerId)
    )
    .toArray();

  if (activeOwners.length === 0) {
    return {
      success: false,
      error: 'Nenhuma conta de Proprietária activa encontrada para autorização.',
    };
  }

  const nowMs = Date.now();
  const unlockedOwners = activeOwners.filter((o) => {
    if (!o.lockedUntil) return true;
    return new Date(o.lockedUntil).getTime() <= nowMs;
  });

  if (unlockedOwners.length === 0) {
    const earliestUnlockMs = Math.min(
      ...activeOwners.map((o) => new Date(o.lockedUntil as string).getTime())
    );
    const remaining = Math.max(1, Math.ceil((earliestUnlockMs - nowMs) / 1000));
    await logAudit({
      tenantId,
      userId: context?.actorId || activeOwners[0].id,
      userName: context?.actorName || activeOwners[0].name,
      action: 'AUTORIZACAO_BLOQUEADA',
      entity: 'User',
      entityId: activeOwners[0].id,
      description: `Tentativa de autorização bloqueada (${context?.actionLabel || 'Acção protegida'}). Aguarde ${remaining}s.`,
    });
    return {
      success: false,
      error: `Autorização da Proprietária temporariamente bloqueada. Aguarde ${remaining} segundos.`,
      lockedRemainingSeconds: remaining,
    };
  }

  if (!cleanPin) {
    return {
      success: false,
      error: 'Introduza o PIN da Proprietária para autorizar.',
    };
  }

  for (const owner of unlockedOwners) {
    const ok = await verifyPin(cleanPin, owner.pinSalt, owner.pinHash);
    if (ok) {
      if (owner.failedAttempts > 0 || owner.lockedUntil) {
        await db.users.update(owner.id, {
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: new Date().toISOString(),
        });
      }
      await logAudit({
        tenantId,
        userId: owner.id,
        userName: owner.name,
        action: 'AUTORIZACAO_SUCESSO',
        entity: 'User',
        entityId: owner.id,
        description: `Autorização concedida por ${owner.name} para ${context?.actionLabel || 'acção protegida'}${
          context?.actorName ? ` (solicitada por ${context.actorName})` : ''
        }.`,
      });
      return {
        success: true,
        owner: {...owner, failedAttempts: 0, lockedUntil: null},
      };
    }
  }

  // Failed attempt: increment failedAttempts across unlocked active owner accounts to block brute-force
  let maxLockRemaining = 0;
  let minRemainingAttempts = MAX_FAILED_ATTEMPTS;
  for (const owner of unlockedOwners) {
    const nextFailed = (owner.failedAttempts || 0) + 1;
    let lockedUntil: string | null = null;
    if (nextFailed >= MAX_FAILED_ATTEMPTS) {
      const multiplier = Math.min(5, Math.floor(nextFailed / MAX_FAILED_ATTEMPTS));
      const lockEndMs = nowMs + LOCKOUT_MS * multiplier;
      lockedUntil = new Date(lockEndMs).toISOString();
      maxLockRemaining = Math.max(maxLockRemaining, Math.ceil((lockEndMs - nowMs) / 1000));
    } else {
      minRemainingAttempts = Math.min(minRemainingAttempts, MAX_FAILED_ATTEMPTS - nextFailed);
    }

    await db.users.update(owner.id, {
      failedAttempts: nextFailed,
      lockedUntil,
      updatedAt: new Date().toISOString(),
    });
  }

  await logAudit({
    tenantId,
    userId: context?.actorId || unlockedOwners[0].id,
    userName: context?.actorName || 'Sistema',
    action: 'AUTORIZACAO_FALHADA',
    entity: 'User',
    entityId: unlockedOwners[0].id,
    description:
      maxLockRemaining > 0
        ? `Autorização falhada (${context?.actionLabel || 'Acção protegida'}). Proprietária bloqueada por ${maxLockRemaining}s.`
        : `PIN de autorização incorrecto (${context?.actionLabel || 'Acção protegida'}).`,
  });

  if (maxLockRemaining > 0) {
    return {
      success: false,
      error: `Demasiadas tentativas falhadas. Autorização bloqueada por ${maxLockRemaining} segundos.`,
      lockedRemainingSeconds: maxLockRemaining,
    };
  }

  return {
    success: false,
    error: `PIN da Proprietária incorrecto. Restam ${minRemainingAttempts} tentativas.`,
  };
}

export async function verifyOwnerAuthorizationPin(pin: string): Promise<User | null> {
  const result = await authorizeOwnerActionByPin(pin);
  return result.success && result.owner ? result.owner : null;
}

export async function createUserAccount(
  actor: User,
  payload: {
    name: string;
    role: UserRole;
    pin: string;
    permissions?: UserPermissions;
  }
): Promise<User> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode criar utilizadores.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const salt = generateSaltHex();
  const pinHash = await hashPin(payload.pin, salt);

  const newUser: User = {
    id: generateUUID(),
    tenantId,
    name: payload.name.trim(),
    role: payload.role,
    pinHash,
    pinSalt: salt,
    active: true,
    failedAttempts: 0,
    lockedUntil: null,
    permissions:
      payload.role === UserRole.PROPRIETARIA
        ? {...OWNER_PERMISSIONS}
        : payload.permissions ?? {...(ROLE_PERMISSION_PRESETS[payload.role] || DEFAULT_SELLER_PERMISSIONS)},
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  await db.users.add(newUser);
  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'CRIAR_UTILIZADOR',
    entity: 'User',
    entityId: newUser.id,
    description: `Utilizador criado: ${newUser.name} (${newUser.role})`,
  });

  return newUser;
}

export async function updateUserPin(actor: User, targetUserId: string, newPin: string): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && actor.id !== targetUserId) {
    throw new Error('Sem permissão para alterar o PIN deste utilizador.');
  }

  const tenantId = resolveTenantId(actor);
  const target = await db.users.get(targetUserId);
  if (!target || !belongsToTenant(target, tenantId)) {
    throw new Error('Utilizador não encontrado.');
  }

  const salt = generateSaltHex();
  const pinHash = await hashPin(newPin, salt);

  await db.users.update(targetUserId, {
    pinSalt: salt,
    pinHash,
    failedAttempts: 0,
    lockedUntil: null,
    updatedAt: new Date().toISOString(),
  });

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'ALTERAR_PIN',
    entity: 'User',
    entityId: targetUserId,
    description: `PIN actualizado para ${target.name}.`,
  });
}

export async function updateUserPermissionsAndStatus(
  actor: User,
  targetUserId: string,
  updates: {
    active?: boolean;
    permissions?: UserPermissions;
    name?: string;
  }
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode alterar permissões.');
  }

  const tenantId = resolveTenantId(actor);
  const target = await db.users.get(targetUserId);
  if (!target || !belongsToTenant(target, tenantId)) {
    throw new Error('Utilizador não encontrado.');
  }

  if (target.id === actor.id && updates.active === false) {
    throw new Error('Não é possível desactivar a própria conta com sessão iniciada.');
  }

  await db.users.update(targetUserId, {
    ...updates,
    updatedAt: new Date().toISOString(),
  });

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'ACTUALIZAR_UTILIZADOR',
    entity: 'User',
    entityId: targetUserId,
    description: `Permissões/estado actualizados para ${target.name}.`,
  });
}
