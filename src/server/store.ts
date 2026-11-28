import crypto from 'node:crypto';
import {
  generateOpaqueToken,
  generateTotpSetup,
  hashPasscodeScrypt,
  sha256Hex,
  signPayloadHmac,
  timingSafeEqualStrings,
  verifyPasscodeScrypt,
  verifyTotpCode,
} from './crypto.ts';
import {isSmtpConfigured, sendSmtpEmail} from './mailer.ts';
import {getSupabaseAdmin, isSupabaseConfigured} from './supabase.ts';
import type {
  AppRelease,
  BackupEmailAlertLog,
  BackupSettingsRecord,
  CloudBackupRecord,
  CloudMembershipRecord,
  FeatureFlag,
  LicensePlan,
  LicenseStatus,
  NotificationEventKey,
  NotificationEventsConfig,
  NotificationSettingsRecord,
  ReleaseChannel,
  ReleaseChannelId,
  ServerDevice,
  ServerLicense,
  ServerTenant,
  SupportSession,
  SyncLogEntry,
  SyncOperationInput,
  TechnicalErrorRecord,
  TenantFeatureOverride,
} from './types.ts';

const APPEND_ONLY_ENTITIES = new Set([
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
  'stockMovements',
  'auditLogs',
]);

const MASTER_LWW_ENTITIES = new Set([
  'users',
  'categories',
  'products',
  'customers',
  'suppliers',
  'tenantProfiles',
  'settings',
]);

export function normalizePlan(plan?: string | null): LicensePlan {
  if (plan === 'BUSINESS' || plan === 'PREMIUM') return 'PREMIUM';
  if (plan === 'PRO') return 'PRO';
  if (plan === 'BASIC') return 'BASIC';
  if (plan === 'FREE') return 'FREE';
  return 'PRO';
}

export const PLAN_DEFAULTS: Record<
  LicensePlan,
  {
    maxDevices: number;
    maxUsers: number;
    maxProducts: number;
    storageMb: number;
    offlineGraceDays: number;
  }
> = {
  FREE: {maxDevices: 1, maxUsers: 2, maxProducts: 150, storageMb: 100, offlineGraceDays: 7},
  BASIC: {maxDevices: 1, maxUsers: 4, maxProducts: 1000, storageMb: 500, offlineGraceDays: 14},
  PRO: {maxDevices: 3, maxUsers: 12, maxProducts: 5000, storageMb: 2048, offlineGraceDays: 14},
  PREMIUM: {
    maxDevices: 10,
    maxUsers: 50,
    maxProducts: 50000,
    storageMb: 10240,
    offlineGraceDays: 30,
  },
};

export const DEFAULT_NOTIFICATION_EVENTS: NotificationEventsConfig = {
  backup_completed: false,
  backup_failed: true,
  sync_failed: true,
  low_stock: true,
  daily_summary: false,
  cash_close: false,
  new_device: true,
  suspicious_access: true,
  account_suspended: true,
  subscription_expiring: true,
};

const DEFAULT_CHANNELS: ReleaseChannel[] = [
  {
    id: 'STABLE',
    name: 'Estável (Produção)',
    description: 'Versões validadas para operação comercial diária.',
    autoUpdate: true,
  },
  {
    id: 'PILOT',
    name: 'Piloto',
    description: 'Acesso antecipado controlado para lojas seleccionadas.',
    autoUpdate: true,
  },
  {
    id: 'BETA',
    name: 'Beta',
    description: 'Versões experimentais de validação.',
    autoUpdate: false,
  },
  {
    id: 'PINNED',
    name: 'Versão Fixada',
    description: 'Bloqueia actualizações automáticas para manter versão estável.',
    autoUpdate: false,
  },
];

const DEFAULT_RELEASES: AppRelease[] = [
  {
    id: 'rel-2.0.0',
    version: '2.0.0',
    channelId: 'STABLE',
    minSchemaVersion: 2,
    preUpdateBackupRequired: true,
    rollbackSupported: true,
    releaseNotes: 'Suporte multiempresa local, identidade visual personalizada e recibos térmicos.',
    status: 'PUBLISHED',
    publishedAt: '2026-10-01T08:00:00.000Z',
  },
  {
    id: 'rel-3.0.0',
    version: '3.0.0',
    channelId: 'STABLE',
    minSchemaVersion: 3,
    preUpdateBackupRequired: true,
    rollbackSupported: true,
    releaseNotes:
      'Plataforma SaaS multi-tenant Supabase, sincronização incremental (Políticas A-D), backups ZIP/Storage, SMTP real e RBAC configurável.',
    status: 'PUBLISHED',
    publishedAt: '2026-11-27T08:00:00.000Z',
  },
  {
    id: 'rel-3.1.0-pilot',
    version: '3.1.0-pilot',
    channelId: 'PILOT',
    minSchemaVersion: 3,
    preUpdateBackupRequired: true,
    rollbackSupported: true,
    releaseNotes: 'Pré-lançamento piloto com métricas consolidadas e compressão de sincronização.',
    status: 'PUBLISHED',
    publishedAt: '2026-11-27T10:00:00.000Z',
  },
];

const DEFAULT_FEATURE_FLAGS: FeatureFlag[] = [
  {
    key: 'pos_multi_payment',
    label: 'Pagamento Misto no POS',
    description: 'Permite combinar numerário, M-Pesa, e-Mola e POS numa venda.',
    enabledByDefault: true,
    minPlan: 'FREE',
  },
  {
    key: 'thermal_58mm',
    label: 'Impressão Térmica 58mm / 80mm / A4',
    description: 'Formatos múltiplos de recibos.',
    enabledByDefault: true,
    minPlan: 'FREE',
  },
  {
    key: 'zip_encrypted_backup',
    label: 'Backups ZIP Encriptados (AES-256)',
    description: 'Exportação e restauro em ZIP com verificação SHA-256.',
    enabledByDefault: true,
    minPlan: 'BASIC',
  },
  {
    key: 'cloud_sync',
    label: 'Sincronização Cloud Multi-Dispositivo',
    description: 'Sincronização incremental automática entre dispositivos.',
    enabledByDefault: true,
    minPlan: 'PRO',
  },
  {
    key: 'email_backup_alerts',
    label: 'Alertas e Notificações por Email',
    description: 'Notificações de backups, stock baixo e segurança.',
    enabledByDefault: true,
    minPlan: 'PRO',
  },
  {
    key: 'advanced_reports',
    label: 'Relatórios Avançados e Margens',
    description: 'Análise detalhada de lucro e giro de stock.',
    enabledByDefault: true,
    minPlan: 'PRO',
  },
  {
    key: 'multi_device',
    label: 'Múltiplos Terminais de Caixa',
    description: 'Operação simultânea em vários caixas/tablets.',
    enabledByDefault: true,
    minPlan: 'PREMIUM',
  },
];

const BACKUP_STORAGE_BUCKET = 'mercearia-backups';

export class CentralPlatformStore {
  private tenants = new Map<string, ServerTenant>();
  private devices = new Map<string, ServerDevice>();
  private licenses = new Map<string, ServerLicense>();
  private releaseChannels = new Map<ReleaseChannelId, ReleaseChannel>();
  private releases = new Map<string, AppRelease>();
  private featureFlags = new Map<string, FeatureFlag>();
  private featureOverrides = new Map<string, TenantFeatureOverride>();
  private supportSessions = new Map<string, SupportSession>();
  private syncLogs = new Map<string, SyncLogEntry[]>();
  private entitySnapshots = new Map<
    string,
    Map<string, {updatedAt: string; payload: Record<string, unknown>}>
  >();
  private stockDeltaApplied = new Map<string, number>();
  private backups = new Map<string, CloudBackupRecord[]>();
  private backupSettings = new Map<string, BackupSettingsRecord>();
  private notificationSettings = new Map<string, NotificationSettingsRecord>();
  private emailAlertLogs = new Map<string, BackupEmailAlertLog[]>();
  private technicalErrors: TechnicalErrorRecord[] = [];
  private cloudMemberships = new Map<string, CloudMembershipRecord>();
  private syncSeqCounter = 0;

  private adminCreds: {
    passcodeHash?: string;
    passcodeSalt?: string;
    totpSecret?: string;
    totpEnabled: boolean;
  } = {totpEnabled: false};

  constructor() {
    for (const ch of DEFAULT_CHANNELS) this.releaseChannels.set(ch.id, ch);
    for (const rel of DEFAULT_RELEASES) this.releases.set(rel.id, rel);
    for (const flag of DEFAULT_FEATURE_FLAGS) this.featureFlags.set(flag.key, flag);
    this.seedDefaultTenantIfMissing();
  }

  private seedDefaultTenantIfMissing(): void {
    const now = new Date().toISOString();
    if (!this.tenants.has('MERC_0001')) {
      this.tenants.set('MERC_0001', {
        id: 'MERC_0001',
        code: 'MERC_0001',
        commercialName: 'Minha Mercearia',
        legalName: 'Minha Mercearia, Lda',
        nuit: '',
        address: 'Maputo, Moçambique',
        phone: '',
        email: '',
        ownerName: '',
        currency: 'MT',
        language: 'pt-MZ',
        theme: 'light',
        primaryColor: '#047857',
        secondaryColor: '#0f172a',
        receiptHeaderMessage: '',
        receiptFooterMessage: 'Obrigado pela preferência! Volte sempre.',
        printConfig: '80mm',
        releaseChannelId: 'STABLE',
        pinnedVersion: null,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (!this.licenses.has('MERC_0001')) {
      const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      this.licenses.set('MERC_0001', this.buildSignedLicense('MERC_0001', 'PRO', 'TRIAL', expires));
    }
  }

  private buildSignedLicense(
    tenantId: string,
    plan: LicensePlan,
    status: LicenseStatus,
    expiresAt: string,
    overrides?: {
      maxDevices?: number;
      maxUsers?: number;
      maxProducts?: number;
      storageMb?: number;
      offlineGraceDays?: number;
    }
  ): ServerLicense {
    const now = new Date().toISOString();
    const normalizedPlan = normalizePlan(plan);
    const defaults = PLAN_DEFAULTS[normalizedPlan];
    const base = {
      id: `lic-${tenantId}`,
      tenantId,
      plan: normalizedPlan,
      status,
      maxDevices: overrides?.maxDevices ?? defaults.maxDevices,
      maxUsers: overrides?.maxUsers ?? defaults.maxUsers,
      maxProducts: overrides?.maxProducts ?? defaults.maxProducts,
      storageMb: overrides?.storageMb ?? defaults.storageMb,
      offlineGraceDays: overrides?.offlineGraceDays ?? defaults.offlineGraceDays,
      issuedAt: now,
      expiresAt,
      lastVerifiedAt: now,
      updatedAt: now,
    };
    const signature = signPayloadHmac({
      tenantId: base.tenantId,
      plan: base.plan,
      status: base.status,
      maxDevices: base.maxDevices,
      maxUsers: base.maxUsers,
      maxProducts: base.maxProducts,
      storageMb: base.storageMb,
      offlineGraceDays: base.offlineGraceDays,
      expiresAt: base.expiresAt,
    });
    return {...base, signature};
  }

  async ensureTenantExists(
    tenantId: string,
    partial?: Partial<ServerTenant>
  ): Promise<ServerTenant> {
    const existing = this.tenants.get(tenantId);
    const now = new Date().toISOString();
    const tenant: ServerTenant = existing
      ? {
          ...existing,
          ...partial,
          id: tenantId,
          code: tenantId,
          updatedAt: now,
        }
      : {
          id: tenantId,
          code: tenantId,
          commercialName: partial?.commercialName || `Mercearia ${tenantId}`,
          legalName: partial?.legalName || partial?.commercialName || `Mercearia ${tenantId}`,
          logoDataUrl: partial?.logoDataUrl,
          nuit: partial?.nuit || '',
          address: partial?.address || 'Maputo, Moçambique',
          phone: partial?.phone || '',
          email: partial?.email || '',
          ownerName: partial?.ownerName || '',
          currency: partial?.currency || 'MT',
          language: 'pt-MZ',
          theme: partial?.theme || 'light',
          primaryColor: partial?.primaryColor || '#047857',
          secondaryColor: partial?.secondaryColor || '#0f172a',
          receiptHeaderMessage: partial?.receiptHeaderMessage || '',
          receiptFooterMessage:
            partial?.receiptFooterMessage || 'Obrigado pela preferência! Volte sempre.',
          printConfig: partial?.printConfig || '80mm',
          releaseChannelId: partial?.releaseChannelId || 'STABLE',
          pinnedVersion: partial?.pinnedVersion ?? null,
          active: partial?.active ?? true,
          createdAt: now,
          updatedAt: now,
        };

    this.tenants.set(tenantId, tenant);
    if (!this.licenses.has(tenantId)) {
      const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      this.licenses.set(tenantId, this.buildSignedLicense(tenantId, 'PRO', 'TRIAL', expires));
    }

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('tenants').upsert({
        id: tenant.id,
        code: tenant.code,
        commercial_name: tenant.commercialName,
        legal_name: tenant.legalName,
        logo_data_url: tenant.logoDataUrl ?? null,
        nuit: tenant.nuit,
        address: tenant.address,
        phone: tenant.phone,
        email: tenant.email,
        owner_name: tenant.ownerName,
        currency: tenant.currency,
        language: tenant.language,
        theme: tenant.theme,
        primary_color: tenant.primaryColor,
        secondary_color: tenant.secondaryColor,
        receipt_header_message: tenant.receiptHeaderMessage,
        receipt_footer_message: tenant.receiptFooterMessage,
        print_config: tenant.printConfig,
        release_channel_id: tenant.releaseChannelId,
        pinned_version: tenant.pinnedVersion ?? null,
        active: tenant.active,
        updated_at: tenant.updatedAt,
      });
    }

    return tenant;
  }

  async getTenant(tenantId: string): Promise<ServerTenant | null> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb.from('tenants').select('*').eq('id', tenantId).maybeSingle();
      if (data) {
        const mapped: ServerTenant = {
          id: data.id,
          code: data.code,
          commercialName: data.commercial_name,
          legalName: data.legal_name,
          logoDataUrl: data.logo_data_url ?? undefined,
          nuit: data.nuit,
          address: data.address,
          phone: data.phone,
          email: data.email,
          ownerName: data.owner_name,
          currency: data.currency,
          language: data.language,
          theme: data.theme,
          primaryColor: data.primary_color,
          secondaryColor: data.secondary_color,
          receiptHeaderMessage: data.receipt_header_message,
          receiptFooterMessage: data.receipt_footer_message,
          printConfig: data.print_config,
          releaseChannelId: data.release_channel_id,
          pinnedVersion: data.pinned_version,
          active: data.active,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
        this.tenants.set(tenantId, mapped);
        return mapped;
      }
    }
    return this.tenants.get(tenantId) || null;
  }

  async listTenants(): Promise<ServerTenant[]> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb.from('tenants').select('*').order('code', {ascending: true});
      if (data && data.length > 0) {
        return data.map((r) => ({
          id: r.id,
          code: r.code,
          commercialName: r.commercial_name,
          legalName: r.legal_name,
          logoDataUrl: r.logo_data_url ?? undefined,
          nuit: r.nuit,
          address: r.address,
          phone: r.phone,
          email: r.email,
          ownerName: r.owner_name,
          currency: r.currency,
          language: r.language,
          theme: r.theme,
          primaryColor: r.primary_color,
          secondaryColor: r.secondary_color,
          receiptHeaderMessage: r.receipt_header_message,
          receiptFooterMessage: r.receipt_footer_message,
          printConfig: r.print_config,
          releaseChannelId: r.release_channel_id,
          pinnedVersion: r.pinned_version,
          active: r.active,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
      }
    }
    return Array.from(this.tenants.values()).sort((a, b) => a.code.localeCompare(b.code));
  }

  // --------------------------------------------------------------------------
  // Cloud Memberships (Supabase Auth -> Tenant RBAC Link)
  // --------------------------------------------------------------------------
  async listMembershipsForAuthUser(authUserId: string): Promise<CloudMembershipRecord[]> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('cloud_memberships')
        .select('*')
        .eq('auth_user_id', authUserId)
        .eq('active', true);
      if (data) {
        return data.map((r) => ({
          id: r.id,
          authUserId: r.auth_user_id,
          email: r.email,
          tenantId: r.tenant_id,
          role: r.role,
          permissions: (r.permissions as Record<string, boolean>) || {},
          active: Boolean(r.active),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
      }
    }
    return Array.from(this.cloudMemberships.values()).filter(
      (m) => m.authUserId === authUserId && m.active
    );
  }

  async upsertCloudMembership(input: {
    authUserId: string;
    email: string;
    tenantId: string;
    role: CloudMembershipRecord['role'];
    permissions?: Record<string, boolean>;
  }): Promise<CloudMembershipRecord> {
    await this.ensureTenantExists(input.tenantId);
    const now = new Date().toISOString();
    const id = `${input.authUserId}:${input.tenantId}`;
    const record: CloudMembershipRecord = {
      id,
      authUserId: input.authUserId,
      email: input.email.toLowerCase(),
      tenantId: input.tenantId,
      role: input.role,
      permissions: input.permissions || {},
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    this.cloudMemberships.set(id, record);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('cloud_memberships').upsert(
        {
          auth_user_id: record.authUserId,
          email: record.email,
          tenant_id: record.tenantId,
          role: record.role,
          permissions: record.permissions,
          active: record.active,
          updated_at: record.updatedAt,
        },
        {onConflict: 'auth_user_id,tenant_id'}
      );
    }
    return record;
  }

  async userHasTenantMembership(authUserId: string, tenantId: string): Promise<CloudMembershipRecord | null> {
    const list = await this.listMembershipsForAuthUser(authUserId);
    return list.find((m) => m.tenantId === tenantId && m.active) || null;
  }

  // --------------------------------------------------------------------------
  // Admin Passcode & TOTP 2FA
  // --------------------------------------------------------------------------
  async getAdminBootstrapStatus(): Promise<{
    envPasscodeConfigured: boolean;
    claimed: boolean;
    totpEnabled: boolean;
    supabaseConfigured: boolean;
    smtpConfigured: boolean;
  }> {
    const envConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('platform_admin_credentials')
        .select('passcode_hash, totp_enabled')
        .eq('id', 'singleton')
        .maybeSingle();
      if (data) {
        return {
          envPasscodeConfigured: envConfigured,
          claimed: Boolean(data.passcode_hash),
          totpEnabled: Boolean(data.totp_enabled),
          supabaseConfigured: true,
          smtpConfigured: isSmtpConfigured(),
        };
      }
    }
    return {
      envPasscodeConfigured: envConfigured,
      claimed: Boolean(this.adminCreds.passcodeHash),
      totpEnabled: this.adminCreds.totpEnabled,
      supabaseConfigured: isSupabaseConfigured(),
      smtpConfigured: isSmtpConfigured(),
    };
  }

  async claimAdminPasscode(passcode: string): Promise<void> {
    if (process.env.ADMIN_PASSCODE?.trim()) {
      throw new Error('O código do administrador já está configurado via variável de ambiente.');
    }
    const clean = passcode.trim();
    if (clean.length < 8) {
      throw new Error('O código do administrador deve ter pelo menos 8 caracteres.');
    }
    const status = await this.getAdminBootstrapStatus();
    if (status.claimed) {
      throw new Error('O acesso de administrador já foi reclamado anteriormente.');
    }

    const {hash, salt} = hashPasscodeScrypt(clean);
    this.adminCreds.passcodeHash = hash;
    this.adminCreds.passcodeSalt = salt;

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('platform_admin_credentials').upsert({
        id: 'singleton',
        passcode_hash: hash,
        passcode_salt: salt,
        totp_enabled: this.adminCreds.totpEnabled,
        updated_at: new Date().toISOString(),
      });
    }
  }

  async verifyAdminLogin(
    passcode: string,
    totpCode?: string
  ): Promise<{ok: boolean; mfaRequired: boolean; mfaVerified: boolean; reason?: string}> {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    let passcodeValid = false;

    if (envPasscode) {
      passcodeValid = timingSafeEqualStrings(passcode, envPasscode);
    } else {
      let hash = this.adminCreds.passcodeHash;
      let salt = this.adminCreds.passcodeSalt;
      let totpEnabled = this.adminCreds.totpEnabled;
      let totpSecret = this.adminCreds.totpSecret;

      const sb = getSupabaseAdmin();
      if (sb) {
        const {data} = await sb
          .from('platform_admin_credentials')
          .select('*')
          .eq('id', 'singleton')
          .maybeSingle();
        if (data) {
          hash = data.passcode_hash ?? hash;
          salt = data.passcode_salt ?? salt;
          totpEnabled = Boolean(data.totp_enabled);
          totpSecret = data.totp_secret ?? totpSecret;
        }
      }

      if (!hash || !salt) {
        return {
          ok: false,
          mfaRequired: false,
          mfaVerified: false,
          reason: 'ADMIN_NOT_CLAIMED',
        };
      }
      passcodeValid = verifyPasscodeScrypt(passcode, hash, salt);

      if (!passcodeValid) {
        return {ok: false, mfaRequired: false, mfaVerified: false, reason: 'Código inválido.'};
      }

      if (totpEnabled && totpSecret) {
        if (!totpCode?.trim()) {
          return {ok: false, mfaRequired: true, mfaVerified: false};
        }
        if (!verifyTotpCode(totpSecret, totpCode)) {
          return {
            ok: false,
            mfaRequired: true,
            mfaVerified: false,
            reason: 'Código 2FA (TOTP) inválido ou expirado.',
          };
        }
        return {ok: true, mfaRequired: true, mfaVerified: true};
      }
      return {ok: true, mfaRequired: false, mfaVerified: false};
    }

    if (!passcodeValid) {
      return {ok: false, mfaRequired: false, mfaVerified: false, reason: 'Código inválido.'};
    }

    let totpEnabled = this.adminCreds.totpEnabled;
    let totpSecret = this.adminCreds.totpSecret;
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('platform_admin_credentials')
        .select('totp_enabled, totp_secret')
        .eq('id', 'singleton')
        .maybeSingle();
      if (data) {
        totpEnabled = Boolean(data.totp_enabled);
        totpSecret = data.totp_secret ?? totpSecret;
      }
    }

    if (totpEnabled && totpSecret) {
      if (!totpCode?.trim()) {
        return {ok: false, mfaRequired: true, mfaVerified: false};
      }
      if (!verifyTotpCode(totpSecret, totpCode)) {
        return {
          ok: false,
          mfaRequired: true,
          mfaVerified: false,
          reason: 'Código 2FA (TOTP) inválido ou expirado.',
        };
      }
      return {ok: true, mfaRequired: true, mfaVerified: true};
    }

    return {ok: true, mfaRequired: false, mfaVerified: false};
  }

  async initTotpSetup(): Promise<{secretBase32: string; otpauthUri: string}> {
    const setup = generateTotpSetup('SuperAdmin@MerceariaPOS');
    this.adminCreds.totpSecret = setup.secretBase32;

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('platform_admin_credentials').upsert({
        id: 'singleton',
        totp_secret: setup.secretBase32,
        totp_enabled: false,
        updated_at: new Date().toISOString(),
      });
    }
    return setup;
  }

  async confirmTotpEnrollment(code: string): Promise<boolean> {
    let secret = this.adminCreds.totpSecret;
    const sb = getSupabaseAdmin();
    if (!secret && sb) {
      const {data} = await sb
        .from('platform_admin_credentials')
        .select('totp_secret')
        .eq('id', 'singleton')
        .maybeSingle();
      secret = data?.totp_secret ?? undefined;
    }
    if (!secret) return false;
    if (!verifyTotpCode(secret, code)) return false;

    this.adminCreds.totpSecret = secret;
    this.adminCreds.totpEnabled = true;
    if (sb) {
      await sb.from('platform_admin_credentials').upsert({
        id: 'singleton',
        totp_secret: secret,
        totp_enabled: true,
        updated_at: new Date().toISOString(),
      });
    }
    return true;
  }

  // --------------------------------------------------------------------------
  // Devices & Auth
  // --------------------------------------------------------------------------
  async registerDevice(input: {
    tenantId: string;
    deviceName: string;
    deviceFingerprint: string;
    platform?: string;
    appVersion?: string;
  }): Promise<{device: Omit<ServerDevice, 'deviceTokenHash'>; deviceToken: string; isNewDevice: boolean}> {
    const tenant = await this.ensureTenantExists(input.tenantId);
    if (!tenant.active) {
      throw new Error('Esta conta de empresa encontra-se suspensa.');
    }
    const license = await this.getLicense(input.tenantId);
    if (license.status === 'SUSPENDED') {
      throw new Error('Licença suspensa. Não é possível activar novos dispositivos.');
    }

    const existingList = await this.listDevices(input.tenantId);
    const existingByFingerprint = existingList.find(
      (d) => d.deviceFingerprint === input.deviceFingerprint
    );

    const activeCount = existingList.filter((d) => d.status === 'ACTIVE').length;
    if (!existingByFingerprint && activeCount >= license.maxDevices) {
      throw new Error(
        `Limite de ${license.maxDevices} dispositivo(s) do plano ${license.plan} atingido.`
      );
    }

    const now = new Date().toISOString();
    const deviceToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(deviceToken);
    const id = existingByFingerprint?.id || crypto.randomUUID();
    const isNewDevice = !existingByFingerprint;

    const record: ServerDevice = {
      id,
      tenantId: input.tenantId,
      deviceName: input.deviceName.trim() || 'Terminal POS',
      deviceFingerprint: input.deviceFingerprint,
      platform: input.platform || 'web',
      appVersion: input.appVersion || '3.0.0',
      deviceTokenHash: tokenHash,
      status: 'ACTIVE',
      lastSeenAt: now,
      lastSyncAt: existingByFingerprint?.lastSyncAt ?? null,
      createdAt: existingByFingerprint?.createdAt || now,
      updatedAt: now,
    };

    this.devices.set(id, record);
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('devices').upsert({
        id: record.id,
        tenant_id: record.tenantId,
        device_name: record.deviceName,
        device_fingerprint: record.deviceFingerprint,
        platform: record.platform,
        app_version: record.appVersion,
        device_token_hash: record.deviceTokenHash,
        status: record.status,
        last_seen_at: record.lastSeenAt,
        last_sync_at: record.lastSyncAt,
        updated_at: record.updatedAt,
      });
    }

    if (isNewDevice && existingList.length > 0) {
      await this.dispatchNotificationEvent({
        tenantId: input.tenantId,
        eventType: 'new_device',
        subject: `[MERCEARIA PRO POS · ${input.tenantId}] Novo dispositivo registado`,
        message: `O dispositivo "${record.deviceName}" (${record.platform}) foi associado à sua empresa em ${now}. Se não reconhece este acesso, revogue o dispositivo em Configurações.`,
      }).catch(() => {});
    }

    const {deviceTokenHash: _hidden, ...safeDevice} = record;
    return {device: safeDevice, deviceToken, isNewDevice};
  }

  async verifyDeviceToken(tenantId: string, rawToken: string): Promise<ServerDevice | null> {
    const tokenHash = sha256Hex(rawToken);
    for (const d of this.devices.values()) {
      if (d.tenantId === tenantId && d.deviceTokenHash === tokenHash && d.status === 'ACTIVE') {
        return d;
      }
    }
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('devices')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('device_token_hash', tokenHash)
        .eq('status', 'ACTIVE')
        .maybeSingle();
      if (data) {
        const mapped: ServerDevice = {
          id: data.id,
          tenantId: data.tenant_id,
          deviceName: data.device_name,
          deviceFingerprint: data.device_fingerprint,
          platform: data.platform,
          appVersion: data.app_version,
          deviceTokenHash: data.device_token_hash,
          status: data.status,
          lastSeenAt: data.last_seen_at,
          lastSyncAt: data.last_sync_at,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
        this.devices.set(mapped.id, mapped);
        return mapped;
      }
    }
    return null;
  }

  async getDeviceById(deviceId: string): Promise<Omit<ServerDevice, 'deviceTokenHash'> | null> {
    const existing = this.devices.get(deviceId);
    if (existing) {
      const {deviceTokenHash: _h, ...rest} = existing;
      return rest;
    }
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb.from('devices').select('*').eq('id', deviceId).maybeSingle();
      if (data) {
        return {
          id: data.id,
          tenantId: data.tenant_id,
          deviceName: data.device_name,
          deviceFingerprint: data.device_fingerprint,
          platform: data.platform,
          appVersion: data.app_version,
          status: data.status,
          lastSeenAt: data.last_seen_at,
          lastSyncAt: data.last_sync_at,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
    }
    return null;
  }

  async listDevices(tenantId?: string): Promise<Array<Omit<ServerDevice, 'deviceTokenHash'>>> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const q = sb.from('devices').select('*').order('created_at', {ascending: false});
      const {data} = tenantId ? await q.eq('tenant_id', tenantId) : await q;
      if (data) {
        return data.map((d) => ({
          id: d.id,
          tenantId: d.tenant_id,
          deviceName: d.device_name,
          deviceFingerprint: d.device_fingerprint,
          platform: d.platform,
          appVersion: d.app_version,
          status: d.status,
          lastSeenAt: d.last_seen_at,
          lastSyncAt: d.last_sync_at,
          createdAt: d.created_at,
          updatedAt: d.updated_at,
        }));
      }
    }
    return Array.from(this.devices.values())
      .filter((d) => !tenantId || d.tenantId === tenantId)
      .map(({deviceTokenHash: _h, ...rest}) => rest)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async setDeviceStatus(
    deviceId: string,
    tenantId: string,
    status: 'ACTIVE' | 'REVOKED' | 'BLOCKED'
  ): Promise<Omit<ServerDevice, 'deviceTokenHash'> | null> {
    const existing = this.devices.get(deviceId);
    if (existing && existing.tenantId !== tenantId) {
      return null;
    }
    const now = new Date().toISOString();
    if (existing) {
      existing.status = status;
      existing.updatedAt = now;
      this.devices.set(deviceId, existing);
    }
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('devices')
        .update({status, updated_at: now})
        .eq('id', deviceId)
        .eq('tenant_id', tenantId)
        .select('*')
        .maybeSingle();
      if (data) {
        return {
          id: data.id,
          tenantId: data.tenant_id,
          deviceName: data.device_name,
          deviceFingerprint: data.device_fingerprint,
          platform: data.platform,
          appVersion: data.app_version,
          status: data.status,
          lastSeenAt: data.last_seen_at,
          lastSyncAt: data.last_sync_at,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
    }
    if (!existing) return null;
    const {deviceTokenHash: _h, ...rest} = existing;
    return rest;
  }

  // --------------------------------------------------------------------------
  // Incremental Sync with Conflict Policies A, B, C, D + Supabase Table Materialization
  // --------------------------------------------------------------------------
  private async materializeSyncedEntity(
    tenantId: string,
    op: SyncOperationInput
  ): Promise<void> {
    const sb = getSupabaseAdmin();
    if (!sb) return;

    const p = op.payload || {};
    const now = new Date().toISOString();
    const id = String(p.id || op.entityId);

    try {
      switch (op.entity) {
        case 'categories':
          await sb.from('categories').upsert({
            id,
            tenant_id: tenantId,
            name: String(p.name || ''),
            active: p.active !== false,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'suppliers':
          await sb.from('suppliers').upsert({
            id,
            tenant_id: tenantId,
            name: String(p.name || ''),
            phone: String(p.phone || ''),
            address: String(p.address || ''),
            nuit: String(p.nuit || ''),
            notes: String(p.notes || ''),
            active: p.active !== false,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'products':
          await sb.from('products').upsert({
            id,
            tenant_id: tenantId,
            name: String(p.name || ''),
            internal_code: String(p.internalCode || ''),
            barcode: String(p.barcode || ''),
            category_id: p.categoryId ? String(p.categoryId) : null,
            category_name: String(p.categoryName || ''),
            description: String(p.description || ''),
            unit: String(p.unit || 'UNIDADE'),
            cost_price_cents: Number(p.costPriceCents || 0),
            sale_price_cents: Number(p.salePriceCents || 0),
            quantity: Number(p.quantity || 0),
            min_stock: Number(p.minStock || 0),
            max_stock: p.maxStock != null ? Number(p.maxStock) : null,
            location: String(p.location || ''),
            supplier_id: p.supplierId ? String(p.supplierId) : null,
            expiry_date: p.expiryDate ? String(p.expiryDate) : null,
            favorite: Boolean(p.favorite),
            active: p.active !== false,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'customers':
          await sb.from('customers').upsert({
            id,
            tenant_id: tenantId,
            name: String(p.name || ''),
            phone: String(p.phone || ''),
            address: String(p.address || ''),
            notes: String(p.notes || ''),
            credit_limit_cents: p.creditLimitCents != null ? Number(p.creditLimitCents) : null,
            current_debt_cents: Number(p.currentDebtCents || 0),
            active: p.active !== false,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'users':
          await sb.from('users').upsert({
            id,
            tenant_id: tenantId,
            name: String(p.name || ''),
            role: String(p.role || 'VENDEDOR'),
            pin_hash: String(p.pinHash || ''),
            pin_salt: String(p.pinSalt || ''),
            active: p.active !== false,
            permissions: (p.permissions as Record<string, unknown>) || {},
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'cashSessions':
          await sb.from('cash_sessions').upsert({
            id,
            tenant_id: tenantId,
            opened_by_user_id: String(p.openedByUserId || ''),
            opened_by_name: String(p.openedByName || ''),
            opened_at: String(p.openedAt || now),
            opening_float_cents: Number(p.openingFloatCents || 0),
            status: String(p.status || 'ABERTO'),
            closed_by_user_id: p.closedByUserId ? String(p.closedByUserId) : null,
            closed_by_name: p.closedByName ? String(p.closedByName) : null,
            closed_at: p.closedAt ? String(p.closedAt) : null,
            expected_cash_cents: Number(p.expectedCashCents || 0),
            counted_cash_cents: p.countedCashCents != null ? Number(p.countedCashCents) : null,
            difference_cents: p.differenceCents != null ? Number(p.differenceCents) : null,
            notes: p.notes ? String(p.notes) : null,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'cashMovements':
          await sb.from('cash_movements').upsert({
            id,
            tenant_id: tenantId,
            cash_session_id: String(p.cashSessionId || ''),
            type: String(p.type || ''),
            amount_cents: Number(p.amountCents || 0),
            reason: String(p.reason || ''),
            direction: String(p.direction || 'IN'),
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            reference_id: p.referenceId ? String(p.referenceId) : null,
            created_at: String(p.createdAt || now),
          });
          break;
        case 'sales':
          await sb.from('sales').upsert({
            id,
            tenant_id: tenantId,
            sale_number: String(p.saleNumber || id),
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            customer_id: p.customerId ? String(p.customerId) : null,
            customer_name: p.customerName ? String(p.customerName) : null,
            cash_session_id: p.cashSessionId ? String(p.cashSessionId) : null,
            subtotal_cents: Number(p.subtotalCents || 0),
            discount_cents: Number(p.discountCents || 0),
            total_cents: Number(p.totalCents || 0),
            total_cost_cents: Number(p.totalCostCents || 0),
            paid_cents: Number(p.paidCents || 0),
            change_cents: Number(p.changeCents || 0),
            debt_cents: Number(p.debtCents || 0),
            payment_method: String(p.paymentMethod || 'DINHEIRO'),
            status: String(p.status || 'CONCLUIDA'),
            notes: p.notes ? String(p.notes) : null,
            void_reason: p.voidReason ? String(p.voidReason) : null,
            voided_by: p.voidedBy ? String(p.voidedBy) : null,
            voided_at: p.voidedAt ? String(p.voidedAt) : null,
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'saleItems':
          await sb.from('sale_items').upsert({
            id,
            tenant_id: tenantId,
            sale_id: String(p.saleId || ''),
            product_id: String(p.productId || ''),
            product_name: String(p.productName || ''),
            unit: String(p.unit || 'UNIDADE'),
            quantity: Number(p.quantity || 0),
            unit_cost_cents: Number(p.unitCostCents || 0),
            unit_price_cents: Number(p.unitPriceCents || 0),
            subtotal_cents: Number(p.subtotalCents || 0),
          });
          break;
        case 'payments':
          await sb.from('payments').upsert({
            id,
            tenant_id: tenantId,
            sale_id: p.saleId ? String(p.saleId) : null,
            credit_transaction_id: p.creditTransactionId ? String(p.creditTransactionId) : null,
            customer_id: p.customerId ? String(p.customerId) : null,
            purchase_id: p.purchaseId ? String(p.purchaseId) : null,
            method: String(p.method || 'DINHEIRO'),
            amount_cents: Number(p.amountCents || 0),
            user_id: String(p.userId || ''),
            notes: p.notes ? String(p.notes) : null,
            created_at: String(p.createdAt || now),
          });
          break;
        case 'creditTransactions':
          await sb.from('credit_transactions').upsert({
            id,
            tenant_id: tenantId,
            customer_id: String(p.customerId || ''),
            customer_name: String(p.customerName || ''),
            sale_id: String(p.saleId || ''),
            sale_number: String(p.saleNumber || ''),
            initial_amount_cents: Number(p.initialAmountCents || 0),
            paid_amount_cents: Number(p.paidAmountCents || 0),
            balance_cents: Number(p.balanceCents || 0),
            due_date: p.dueDate ? String(p.dueDate) : null,
            status: String(p.status || 'ABERTO'),
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'creditPayments':
          await sb.from('credit_payments').upsert({
            id,
            tenant_id: tenantId,
            credit_transaction_id: String(p.creditTransactionId || ''),
            customer_id: String(p.customerId || ''),
            amount_cents: Number(p.amountCents || 0),
            method: String(p.method || 'DINHEIRO'),
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            cash_session_id: p.cashSessionId ? String(p.cashSessionId) : null,
            notes: p.notes ? String(p.notes) : null,
            created_at: String(p.createdAt || now),
          });
          break;
        case 'purchases':
          await sb.from('purchases').upsert({
            id,
            tenant_id: tenantId,
            purchase_number: String(p.purchaseNumber || id),
            supplier_id: String(p.supplierId || ''),
            supplier_name: String(p.supplierName || ''),
            invoice_number: p.invoiceNumber ? String(p.invoiceNumber) : null,
            total_cents: Number(p.totalCents || 0),
            paid_cents: Number(p.paidCents || 0),
            balance_cents: Number(p.balanceCents || 0),
            status: String(p.status || 'PAGO'),
            notes: p.notes ? String(p.notes) : null,
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'purchaseItems':
          await sb.from('purchase_items').upsert({
            id,
            tenant_id: tenantId,
            purchase_id: String(p.purchaseId || ''),
            product_id: String(p.productId || ''),
            product_name: String(p.productName || ''),
            quantity: Number(p.quantity || 0),
            unit_cost_cents: Number(p.unitCostCents || 0),
            subtotal_cents: Number(p.subtotalCents || 0),
            expiry_date: p.expiryDate ? String(p.expiryDate) : null,
          });
          break;
        case 'expenses':
          await sb.from('expenses').upsert({
            id,
            tenant_id: tenantId,
            category: String(p.category || 'OUTROS'),
            description: String(p.description || ''),
            amount_cents: Number(p.amountCents || 0),
            payment_method: String(p.paymentMethod || 'DINHEIRO'),
            cash_session_id: p.cashSessionId ? String(p.cashSessionId) : null,
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            expense_date: String(p.expenseDate || now.slice(0, 10)),
            notes: p.notes ? String(p.notes) : null,
            created_at: String(p.createdAt || now),
          });
          break;
        case 'stockMovements':
          await sb.from('stock_movements').upsert({
            id,
            tenant_id: tenantId,
            product_id: String(p.productId || ''),
            product_name: String(p.productName || ''),
            type: String(p.type || ''),
            quantity_delta: Number(p.quantityDelta || 0),
            previous_stock: Number(p.previousStock || 0),
            new_stock: Number(p.newStock || 0),
            reason: String(p.reason || ''),
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            reference_doc: p.referenceDoc ? String(p.referenceDoc) : null,
            created_at: String(p.createdAt || now),
          });
          break;
        case 'auditLogs':
          await sb.from('audit_logs').upsert({
            id,
            tenant_id: tenantId,
            user_id: String(p.userId || ''),
            user_name: String(p.userName || ''),
            action: String(p.action || ''),
            entity: String(p.entity || ''),
            entity_id: String(p.entityId || ''),
            description: String(p.description || ''),
            created_at: String(p.createdAt || now),
          });
          break;
        case 'settings':
          await sb.from('store_settings').upsert({
            id,
            tenant_id: tenantId,
            store_name: String(p.storeName || ''),
            allow_negative_stock: Boolean(p.allowNegativeStock),
            require_open_cash_for_sale: p.requireOpenCashForSale !== false,
            default_credit_limit_cents:
              p.defaultCreditLimitCents != null ? Number(p.defaultCreditLimitCents) : null,
            expiry_alert_days: Number(p.expiryAlertDays || 30),
            auto_lock_minutes: Number(p.autoLockMinutes || 10),
            auto_backup_enabled: p.autoBackupEnabled !== false,
            max_auto_backups: Number(p.maxAutoBackups || 12),
            printer_width: String(p.printerWidth || '80mm'),
            updated_at: String(p.updatedAt || now),
          });
          break;
        case 'tenantProfiles':
          await this.ensureTenantExists(tenantId, {
            commercialName: p.commercialName ? String(p.commercialName) : undefined,
            legalName: p.legalName ? String(p.legalName) : undefined,
            logoDataUrl: p.logoDataUrl ? String(p.logoDataUrl) : undefined,
            nuit: p.nuit != null ? String(p.nuit) : undefined,
            address: p.address != null ? String(p.address) : undefined,
            phone: p.phone != null ? String(p.phone) : undefined,
            email: p.email != null ? String(p.email) : undefined,
            ownerName: p.ownerName != null ? String(p.ownerName) : undefined,
            theme: p.theme === 'dark' ? 'dark' : 'light',
            primaryColor: p.primaryColor ? String(p.primaryColor) : undefined,
            secondaryColor: p.secondaryColor ? String(p.secondaryColor) : undefined,
            receiptHeaderMessage:
              p.receiptHeaderMessage != null ? String(p.receiptHeaderMessage) : undefined,
            receiptFooterMessage:
              p.receiptFooterMessage != null ? String(p.receiptFooterMessage) : undefined,
            printConfig:
              p.printConfig === '58mm' || p.printConfig === 'A4' ? p.printConfig : '80mm',
          });
          break;
        default:
          break;
      }
    } catch (err) {
      await this.recordTechnicalError({
        tenantId,
        source: `sync_materialize:${op.entity}`,
        severity: 'WARN',
        message: err instanceof Error ? err.message : 'Falha ao materializar registo em Supabase.',
        details: {entityId: op.entityId, operationId: op.operationId},
      });
    }
  }

  async pushSyncOperations(
    tenantId: string,
    deviceId: string,
    operations: SyncOperationInput[]
  ): Promise<{
    accepted: Array<{operationId: string; resolution: SyncLogEntry['resolution']; seq: number}>;
    serverCursor: number;
    conflicts: number;
  }> {
    const tenant = await this.ensureTenantExists(tenantId);
    if (!tenant.active) {
      throw new Error('Sincronização bloqueada: empresa suspensa.');
    }

    const tenantLogs = this.syncLogs.get(tenantId) || [];
    let snapshots = this.entitySnapshots.get(tenantId);
    if (!snapshots) {
      snapshots = new Map();
      this.entitySnapshots.set(tenantId, snapshots);
    }

    const accepted: Array<{
      operationId: string;
      resolution: SyncLogEntry['resolution'];
      seq: number;
    }> = [];
    let conflicts = 0;
    const now = new Date().toISOString();

    for (const op of operations) {
      const existingOp = tenantLogs.find((l) => l.operationId === op.operationId);
      if (existingOp) {
        accepted.push({
          operationId: op.operationId,
          resolution: 'DEDUPED',
          seq: existingOp.seq,
        });
        continue;
      }

      let resolution: SyncLogEntry['resolution'] = 'APPLIED';
      const entityKey = `${op.entity}:${op.entityId}`;

      if (APPEND_ONLY_ENTITIES.has(op.entity)) {
        if (op.entity === 'stockMovements') {
          const delta = Number(op.payload.quantityDelta ?? 0);
          const productId = String(op.payload.productId ?? '');
          if (productId && Number.isFinite(delta)) {
            const stockKey = `${tenantId}:${productId}`;
            const cur = this.stockDeltaApplied.get(stockKey) ?? 0;
            this.stockDeltaApplied.set(stockKey, cur + delta);
          }
          resolution = 'DELTA_MERGED';
        } else {
          resolution = 'APPLIED';
        }
        snapshots.set(entityKey, {updatedAt: op.clientTimestamp, payload: op.payload});
        await this.materializeSyncedEntity(tenantId, op);
      } else if (MASTER_LWW_ENTITIES.has(op.entity)) {
        const current = snapshots.get(entityKey);
        if (current && current.updatedAt > op.clientTimestamp) {
          resolution = 'CONFLICT_LOGGED';
          conflicts += 1;
        } else {
          if (current && current.updatedAt < op.clientTimestamp) {
            resolution = 'LWW_MERGED';
          }
          snapshots.set(entityKey, {updatedAt: op.clientTimestamp, payload: op.payload});
          await this.materializeSyncedEntity(tenantId, op);
        }
      } else {
        snapshots.set(entityKey, {updatedAt: op.clientTimestamp, payload: op.payload});
      }

      this.syncSeqCounter += 1;
      const entry: SyncLogEntry = {
        seq: this.syncSeqCounter,
        tenantId,
        deviceId,
        operationId: op.operationId,
        entity: op.entity,
        entityId: op.entityId,
        action: op.action,
        resolution,
        payload: op.payload,
        clientTimestamp: op.clientTimestamp,
        serverTimestamp: now,
      };
      tenantLogs.push(entry);
      accepted.push({operationId: op.operationId, resolution, seq: entry.seq});

      const sb = getSupabaseAdmin();
      if (sb) {
        await sb.from('sync_log').upsert(
          {
            tenant_id: tenantId,
            device_id: deviceId,
            operation_id: op.operationId,
            entity: op.entity,
            entity_id: op.entityId,
            action: op.action,
            resolution,
            payload: op.payload,
            client_timestamp: op.clientTimestamp,
            server_timestamp: now,
          },
          {onConflict: 'tenant_id,operation_id'}
        );
      }
    }

    this.syncLogs.set(tenantId, tenantLogs);
    const dev = this.devices.get(deviceId);
    if (dev) {
      dev.lastSeenAt = now;
      dev.lastSyncAt = now;
    }

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb
        .from('devices')
        .update({last_seen_at: now, last_sync_at: now, updated_at: now})
        .eq('id', deviceId)
        .eq('tenant_id', tenantId);
    }

    return {
      accepted,
      serverCursor: tenantLogs.length > 0 ? tenantLogs[tenantLogs.length - 1].seq : 0,
      conflicts,
    };
  }

  async pullSyncOperations(
    tenantId: string,
    sinceSeq: number,
    excludingDeviceId?: string
  ): Promise<{operations: SyncLogEntry[]; serverCursor: number}> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('sync_log')
        .select('*')
        .eq('tenant_id', tenantId)
        .gt('id', sinceSeq)
        .order('id', {ascending: true})
        .limit(500);
      if (data) {
        const mapped: SyncLogEntry[] = data
          .filter((r) => !excludingDeviceId || r.device_id !== excludingDeviceId)
          .map((r) => ({
            seq: Number(r.id),
            tenantId: r.tenant_id,
            deviceId: r.device_id,
            operationId: r.operation_id,
            entity: r.entity,
            entityId: r.entity_id,
            action: r.action,
            resolution: r.resolution,
            payload: r.payload,
            clientTimestamp: r.client_timestamp,
            serverTimestamp: r.server_timestamp,
          }));
        const maxSeq =
          data.length > 0 ? Number(data[data.length - 1].id) : sinceSeq;
        return {operations: mapped, serverCursor: maxSeq};
      }
    }

    const logs = this.syncLogs.get(tenantId) || [];
    const matching = logs.filter(
      (l) => l.seq > sinceSeq && (!excludingDeviceId || l.deviceId !== excludingDeviceId)
    );
    const maxSeq = logs.length > 0 ? logs[logs.length - 1].seq : sinceSeq;
    return {operations: matching, serverCursor: maxSeq};
  }

  async listSyncHistory(tenantId: string, limit = 30): Promise<Array<Omit<SyncLogEntry, 'payload'>>> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('sync_log')
        .select('id, tenant_id, device_id, operation_id, entity, entity_id, action, resolution, client_timestamp, server_timestamp')
        .eq('tenant_id', tenantId)
        .order('id', {ascending: false})
        .limit(limit);
      if (data) {
        return data.map((r) => ({
          seq: Number(r.id),
          tenantId: r.tenant_id,
          deviceId: r.device_id,
          operationId: r.operation_id,
          entity: r.entity,
          entityId: r.entity_id,
          action: r.action,
          resolution: r.resolution,
          clientTimestamp: r.client_timestamp,
          serverTimestamp: r.server_timestamp,
        }));
      }
    }

    return (this.syncLogs.get(tenantId) || [])
      .slice(-limit)
      .reverse()
      .map(({payload: _p, ...rest}) => rest);
  }

  // --------------------------------------------------------------------------
  // Cloud Backups, Supabase Storage & Retention
  // --------------------------------------------------------------------------
  async saveCloudBackup(record: CloudBackupRecord): Promise<CloudBackupRecord> {
    await this.ensureTenantExists(record.tenantId);

    const sb = getSupabaseAdmin();
    let storagePath: string | null = null;

    if (sb) {
      const objectPath = `${record.tenantId}/${record.id}.json`;
      const {error: storageErr} = await sb.storage
        .from(BACKUP_STORAGE_BUCKET)
        .upload(objectPath, Buffer.from(record.payloadJson, 'utf8'), {
          contentType: 'application/json',
          upsert: true,
        });
      if (!storageErr) {
        storagePath = objectPath;
      }

      await sb.from('backups').upsert({
        id: record.id,
        tenant_id: record.tenantId,
        device_id: record.deviceId ?? null,
        type: record.type,
        size_bytes: record.sizeBytes,
        status: record.status,
        summary: record.summary,
        encrypted: record.encrypted,
        checksum_sha256: record.checksumSha256 ?? null,
        app_version: record.appVersion ?? null,
        payload_json: record.payloadJson,
        created_at: record.createdAt,
      });
    }

    const storedRecord: CloudBackupRecord = {...record, storagePath};
    const list = this.backups.get(record.tenantId) || [];
    const next = [storedRecord, ...list.filter((b) => b.id !== record.id)].slice(0, 50);
    this.backups.set(record.tenantId, next);

    // Optional tenant notification if enabled
    await this.dispatchNotificationEvent({
      tenantId: record.tenantId,
      eventType: record.status === 'CONCLUIDO' ? 'backup_completed' : 'backup_failed',
      subject:
        record.status === 'CONCLUIDO'
          ? `[MERCEARIA PRO POS · ${record.tenantId}] Backup concluído (${record.type})`
          : `[MERCEARIA PRO POS · ${record.tenantId}] Falha no backup (${record.type})`,
      message: `Resumo: ${record.summary}. Tamanho: ${(record.sizeBytes / 1024).toFixed(1)} KB. Data: ${record.createdAt}.`,
    }).catch(() => {});

    return storedRecord;
  }

  async listCloudBackups(tenantId: string): Promise<Array<Omit<CloudBackupRecord, 'payloadJson'>>> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('backups')
        .select('id, tenant_id, device_id, type, size_bytes, status, summary, encrypted, checksum_sha256, app_version, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', {ascending: false})
        .limit(50);
      if (data) {
        return data.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          deviceId: r.device_id,
          type: r.type,
          sizeBytes: Number(r.size_bytes),
          status: r.status,
          summary: r.summary,
          encrypted: r.encrypted,
          checksumSha256: r.checksum_sha256,
          appVersion: r.app_version,
          createdAt: r.created_at,
        }));
      }
    }
    const list = this.backups.get(tenantId) || [];
    return list.map(({payloadJson: _p, ...meta}) => meta);
  }

  async getCloudBackupPayload(tenantId: string, backupId: string): Promise<CloudBackupRecord | null> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('backups')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', backupId)
        .maybeSingle();
      if (data) {
        let payloadJson = data.payload_json;
        if (!payloadJson) {
          const {data: blobData} = await sb.storage
            .from(BACKUP_STORAGE_BUCKET)
            .download(`${tenantId}/${backupId}.json`);
          if (blobData) {
            payloadJson = await blobData.text();
          }
        }
        return {
          id: data.id,
          tenantId: data.tenant_id,
          deviceId: data.device_id,
          type: data.type,
          sizeBytes: Number(data.size_bytes),
          status: data.status,
          summary: data.summary,
          encrypted: data.encrypted,
          checksumSha256: data.checksum_sha256,
          appVersion: data.app_version,
          payloadJson: payloadJson || '',
          createdAt: data.created_at,
        };
      }
    }
    return (this.backups.get(tenantId) || []).find((b) => b.id === backupId) ?? null;
  }

  async getBackupSettings(tenantId: string): Promise<BackupSettingsRecord> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('backup_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (data) {
        const mapped: BackupSettingsRecord = {
          tenantId: data.tenant_id,
          incrementalMinutes: Number(data.incremental_minutes || 5),
          dailyTime: String(data.daily_time || '21:00'),
          weeklyDay: Number(data.weekly_day ?? 0),
          notifyEmail: String(data.notify_email || ''),
          alertOnFailure: Boolean(data.alert_on_failure),
          lastIncrementalAt: data.last_incremental_at,
          lastDailyAt: data.last_daily_at,
          lastWeeklyAt: data.last_weekly_at,
          updatedAt: data.updated_at,
        };
        this.backupSettings.set(tenantId, mapped);
        return mapped;
      }
    }
    const existing = this.backupSettings.get(tenantId);
    if (existing) return existing;
    return {
      tenantId,
      incrementalMinutes: 5,
      dailyTime: '21:00',
      weeklyDay: 0,
      notifyEmail: '',
      alertOnFailure: true,
      updatedAt: new Date().toISOString(),
    };
  }

  async saveBackupSettings(settings: BackupSettingsRecord): Promise<BackupSettingsRecord> {
    await this.ensureTenantExists(settings.tenantId);
    const next = {...settings, updatedAt: new Date().toISOString()};
    this.backupSettings.set(settings.tenantId, next);
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('backup_settings').upsert({
        tenant_id: next.tenantId,
        incremental_minutes: next.incrementalMinutes,
        daily_time: next.dailyTime,
        weekly_day: next.weeklyDay,
        notify_email: next.notifyEmail,
        alert_on_failure: next.alertOnFailure,
        last_incremental_at: next.lastIncrementalAt ?? null,
        last_daily_at: next.lastDailyAt ?? null,
        last_weekly_at: next.lastWeeklyAt ?? null,
        updated_at: next.updatedAt,
      });
    }
    // Sync primary notifyEmail into notification_settings recipients if set
    if (next.notifyEmail.trim()) {
      const notif = await this.getNotificationSettings(next.tenantId);
      if (!notif.recipients.includes(next.notifyEmail.trim().toLowerCase())) {
        await this.saveNotificationSettings({
          ...notif,
          recipients: [next.notifyEmail.trim().toLowerCase(), ...notif.recipients].slice(0, 5),
        });
      }
    }
    return next;
  }

  // --------------------------------------------------------------------------
  // Tenant-Isolated Email Notifications & Global Technical Errors
  // --------------------------------------------------------------------------
  async getNotificationSettings(tenantId: string): Promise<NotificationSettingsRecord> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('notification_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (data) {
        const mapped: NotificationSettingsRecord = {
          tenantId: data.tenant_id,
          recipients: Array.isArray(data.recipients) ? data.recipients : [],
          events: {
            ...DEFAULT_NOTIFICATION_EVENTS,
            ...((data.events as Partial<NotificationEventsConfig>) || {}),
          },
          updatedAt: data.updated_at,
        };
        this.notificationSettings.set(tenantId, mapped);
        return mapped;
      }
    }
    const existing = this.notificationSettings.get(tenantId);
    if (existing) return existing;
    const tenant = this.tenants.get(tenantId);
    const fallbackRecipients = tenant?.email ? [tenant.email.trim().toLowerCase()] : [];
    return {
      tenantId,
      recipients: fallbackRecipients,
      events: {...DEFAULT_NOTIFICATION_EVENTS},
      updatedAt: new Date().toISOString(),
    };
  }

  async saveNotificationSettings(
    input: NotificationSettingsRecord
  ): Promise<NotificationSettingsRecord> {
    await this.ensureTenantExists(input.tenantId);
    const cleanRecipients = Array.from(
      new Set(input.recipients.map((r) => r.trim().toLowerCase()).filter(Boolean))
    ).slice(0, 10);

    const next: NotificationSettingsRecord = {
      tenantId: input.tenantId,
      recipients: cleanRecipients,
      events: {...DEFAULT_NOTIFICATION_EVENTS, ...input.events},
      updatedAt: new Date().toISOString(),
    };
    this.notificationSettings.set(input.tenantId, next);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('notification_settings').upsert({
        tenant_id: next.tenantId,
        recipients: next.recipients,
        events: next.events,
        updated_at: next.updatedAt,
      });
    }
    return next;
  }

  private async saveEmailLog(entry: BackupEmailAlertLog): Promise<void> {
    const list = this.emailAlertLogs.get(entry.tenantId) || [];
    this.emailAlertLogs.set(entry.tenantId, [entry, ...list].slice(0, 50));

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('email_logs').insert({
        id: entry.id,
        tenant_id: entry.tenantId,
        event_type: entry.eventType,
        recipient: entry.recipient,
        subject: entry.subject,
        status: entry.status,
        message: entry.message,
        error_message: entry.errorMessage ?? null,
        created_at: entry.createdAt,
      });
    }
  }

  async dispatchNotificationEvent(input: {
    tenantId: string;
    eventType: NotificationEventKey | 'manual_test';
    subject: string;
    message: string;
    overrideRecipients?: string[];
  }): Promise<BackupEmailAlertLog | null> {
    const settings = await this.getNotificationSettings(input.tenantId);
    if (
      input.eventType !== 'manual_test' &&
      !settings.events[input.eventType] &&
      !input.overrideRecipients?.length
    ) {
      return null;
    }

    const backupCfg = await this.getBackupSettings(input.tenantId);
    const tenant = await this.getTenant(input.tenantId);
    const targets =
      input.overrideRecipients && input.overrideRecipients.length > 0
        ? input.overrideRecipients
        : settings.recipients.length > 0
          ? settings.recipients
          : backupCfg.notifyEmail.trim()
            ? [backupCfg.notifyEmail.trim()]
            : tenant?.email?.trim()
              ? [tenant.email.trim()]
              : [];

    if (targets.length === 0) {
      return null;
    }

    const sendRes = await sendSmtpEmail({
      to: targets,
      subject: input.subject,
      text: input.message,
    });

    const log: BackupEmailAlertLog = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      eventType: input.eventType,
      recipient: targets.join(', '),
      subject: input.subject,
      status: sendRes.status,
      message: input.message,
      errorMessage: sendRes.errorMessage ?? null,
      createdAt: new Date().toISOString(),
    };

    await this.saveEmailLog(log);
    return log;
  }

  async dispatchBackupEmailAlert(input: {
    tenantId: string;
    recipient: string;
    subject: string;
    message: string;
  }): Promise<BackupEmailAlertLog> {
    const log = await this.dispatchNotificationEvent({
      tenantId: input.tenantId,
      eventType: 'manual_test',
      subject: input.subject,
      message: input.message,
      overrideRecipients: [input.recipient],
    });
    if (log) return log;
    return {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      eventType: 'manual_test',
      recipient: input.recipient,
      subject: input.subject,
      status: 'ERRO',
      message: input.message,
      errorMessage: 'Falha ao processar destinatário.',
      createdAt: new Date().toISOString(),
    };
  }

  async listBackupEmailAlerts(tenantId: string): Promise<BackupEmailAlertLog[]> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('email_logs')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', {ascending: false})
        .limit(30);
      if (data) {
        return data.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          eventType: r.event_type,
          recipient: r.recipient,
          subject: r.subject,
          status: r.status,
          message: r.message,
          errorMessage: r.error_message,
          createdAt: r.created_at,
        }));
      }
    }
    return this.emailAlertLogs.get(tenantId) || [];
  }

  async recordTechnicalError(input: {
    tenantId?: string | null;
    source: string;
    severity?: TechnicalErrorRecord['severity'];
    message: string;
    details?: Record<string, unknown>;
  }): Promise<TechnicalErrorRecord> {
    const record: TechnicalErrorRecord = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId ?? null,
      source: input.source,
      severity: input.severity || 'ERROR',
      message: input.message.slice(0, 600),
      details: input.details || {},
      resolved: false,
      createdAt: new Date().toISOString(),
    };
    this.technicalErrors = [record, ...this.technicalErrors].slice(0, 100);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('technical_errors').insert({
        id: record.id,
        tenant_id: record.tenantId,
        source: record.source,
        severity: record.severity,
        message: record.message,
        details: record.details,
        resolved: false,
        created_at: record.createdAt,
      });
    }

    const adminEmail =
      process.env.PLATFORM_ADMIN_EMAIL?.trim() || process.env.BACKUP_ALERT_EMAIL?.trim();
    if (adminEmail && record.severity === 'CRITICAL') {
      const res = await sendSmtpEmail({
        to: adminEmail,
        subject: `[MERCEARIA PRO POS · Erro Técnico Crítico] ${record.source}`,
        text: `Empresa: ${record.tenantId || 'GLOBAL'}\nOrigem: ${record.source}\nMensagem: ${record.message}\nData: ${record.createdAt}`,
      });
      await this.saveEmailLog({
        id: crypto.randomUUID(),
        tenantId: 'PLATFORM',
        eventType: 'technical_error',
        recipient: adminEmail,
        subject: `[Erro Crítico] ${record.source}`,
        status: res.status,
        message: record.message,
        errorMessage: res.errorMessage ?? null,
        createdAt: record.createdAt,
      });
    }

    return record;
  }

  async listTechnicalErrors(limit = 40): Promise<TechnicalErrorRecord[]> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('technical_errors')
        .select('*')
        .order('created_at', {ascending: false})
        .limit(limit);
      if (data) {
        return data.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          source: r.source,
          severity: r.severity,
          message: r.message,
          details: (r.details as Record<string, unknown>) || {},
          resolved: Boolean(r.resolved),
          createdAt: r.created_at,
        }));
      }
    }
    return this.technicalErrors.slice(0, limit);
  }

  // --------------------------------------------------------------------------
  // Licensing
  // --------------------------------------------------------------------------
  async getLicense(tenantId: string): Promise<ServerLicense> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('licenses')
        .select('*')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (data) {
        const plan = normalizePlan(data.plan);
        const def = PLAN_DEFAULTS[plan];
        return {
          id: data.id,
          tenantId: data.tenant_id,
          plan,
          status: data.status,
          maxDevices: Number(data.max_devices ?? def.maxDevices),
          maxUsers: Number(data.max_users ?? def.maxUsers),
          maxProducts: Number(data.max_products ?? def.maxProducts),
          storageMb: Number(data.storage_mb ?? def.storageMb),
          offlineGraceDays: Number(data.offline_grace_days ?? def.offlineGraceDays),
          issuedAt: data.issued_at,
          expiresAt: data.expires_at,
          lastVerifiedAt: data.last_verified_at,
          signature: data.signature,
          updatedAt: data.updated_at,
        };
      }
    }
    const existing = this.licenses.get(tenantId);
    if (existing) return existing;
    const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
    const created = this.buildSignedLicense(tenantId, 'PRO', 'TRIAL', expires);
    this.licenses.set(tenantId, created);
    return created;
  }

  async upsertLicense(input: {
    tenantId: string;
    plan: LicensePlan;
    status: LicenseStatus;
    expiresAt: string;
    maxDevices?: number;
    maxUsers?: number;
    maxProducts?: number;
    storageMb?: number;
    offlineGraceDays?: number;
  }): Promise<ServerLicense> {
    await this.ensureTenantExists(input.tenantId);
    const next = this.buildSignedLicense(
      input.tenantId,
      input.plan,
      input.status,
      input.expiresAt,
      {
        maxDevices: input.maxDevices,
        maxUsers: input.maxUsers,
        maxProducts: input.maxProducts,
        storageMb: input.storageMb,
        offlineGraceDays: input.offlineGraceDays,
      }
    );
    this.licenses.set(input.tenantId, next);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('licenses').upsert(
        {
          id: next.id,
          tenant_id: next.tenantId,
          plan: next.plan,
          status: next.status,
          max_devices: next.maxDevices,
          max_users: next.maxUsers,
          max_products: next.maxProducts,
          storage_mb: next.storageMb,
          offline_grace_days: next.offlineGraceDays,
          issued_at: next.issuedAt,
          expires_at: next.expiresAt,
          last_verified_at: next.lastVerifiedAt,
          signature: next.signature,
          updated_at: next.updatedAt,
        },
        {onConflict: 'tenant_id'}
      );
    }

    if (input.status === 'SUSPENDED') {
      await this.dispatchNotificationEvent({
        tenantId: input.tenantId,
        eventType: 'account_suspended',
        subject: `[MERCEARIA PRO POS · ${input.tenantId}] Aviso de Suspensão da Licença`,
        message: `A subscrição da sua empresa foi suspensa na plataforma. O acesso offline local mantém-se protegido, mas a sincronização na nuvem está temporariamente desactivada.`,
      }).catch(() => {});
    }

    return next;
  }

  // --------------------------------------------------------------------------
  // Releases & Feature Flags
  // --------------------------------------------------------------------------
  listReleaseChannels(): ReleaseChannel[] {
    return Array.from(this.releaseChannels.values());
  }

  listReleases(): AppRelease[] {
    return Array.from(this.releases.values()).sort((a, b) =>
      b.publishedAt.localeCompare(a.publishedAt)
    );
  }

  async publishRelease(input: {
    version: string;
    channelId: ReleaseChannelId;
    minSchemaVersion?: number;
    preUpdateBackupRequired?: boolean;
    rollbackSupported?: boolean;
    releaseNotes: string;
  }): Promise<AppRelease> {
    const now = new Date().toISOString();
    const release: AppRelease = {
      id: `rel-${input.version.trim()}`,
      version: input.version.trim(),
      channelId: input.channelId,
      minSchemaVersion: input.minSchemaVersion ?? 3,
      preUpdateBackupRequired: input.preUpdateBackupRequired ?? true,
      rollbackSupported: input.rollbackSupported ?? true,
      releaseNotes: input.releaseNotes.trim(),
      status: 'PUBLISHED',
      publishedAt: now,
    };
    this.releases.set(release.id, release);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('app_releases').upsert({
        id: release.id,
        version: release.version,
        channel_id: release.channelId,
        min_schema_version: release.minSchemaVersion,
        pre_update_backup_required: release.preUpdateBackupRequired,
        rollback_supported: release.rollbackSupported,
        release_notes: release.releaseNotes,
        status: release.status,
        published_at: release.publishedAt,
      });
    }
    return release;
  }

  async setTenantReleaseChannel(
    tenantId: string,
    channelId: ReleaseChannelId,
    pinnedVersion?: string | null
  ): Promise<ServerTenant> {
    return this.ensureTenantExists(tenantId, {
      releaseChannelId: channelId,
      pinnedVersion: channelId === 'PINNED' ? pinnedVersion || '3.0.0' : null,
    });
  }

  async checkReleaseForTenant(
    tenantId: string,
    currentVersion: string,
    currentSchemaVersion: number
  ): Promise<{
    channelId: ReleaseChannelId;
    pinnedVersion?: string | null;
    updateAvailable: boolean;
    latestRelease: AppRelease | null;
    compatible: boolean;
  }> {
    const tenant = await this.ensureTenantExists(tenantId);
    const channelId = tenant.releaseChannelId || 'STABLE';
    if (channelId === 'PINNED') {
      return {
        channelId,
        pinnedVersion: tenant.pinnedVersion || currentVersion,
        updateAvailable: false,
        latestRelease: null,
        compatible: true,
      };
    }

    const eligible = this.listReleases().filter(
      (r) => r.status === 'PUBLISHED' && r.channelId === channelId
    );
    const latest = eligible[0] ?? null;
    if (!latest) {
      return {
        channelId,
        updateAvailable: false,
        latestRelease: null,
        compatible: true,
      };
    }

    const compatible = currentSchemaVersion >= latest.minSchemaVersion || latest.minSchemaVersion <= 3;
    return {
      channelId,
      updateAvailable: latest.version !== currentVersion,
      latestRelease: latest,
      compatible,
    };
  }

  async getEffectiveFeatureFlags(tenantId: string): Promise<
    Array<FeatureFlag & {effectiveEnabled: boolean; overridden: boolean}>
  > {
    const license = await this.getLicense(tenantId);
    const planRank: Record<LicensePlan, number> = {
      FREE: 1,
      BASIC: 2,
      PRO: 3,
      PREMIUM: 4,
    };
    const currentRank = planRank[normalizePlan(license.plan)];

    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('tenant_feature_overrides')
        .select('*')
        .eq('tenant_id', tenantId);
      if (data) {
        for (const r of data) {
          this.featureOverrides.set(`${tenantId}:${r.feature_key}`, {
            id: r.id,
            tenantId: r.tenant_id,
            featureKey: r.feature_key,
            enabled: Boolean(r.enabled),
            updatedAt: r.updated_at,
          });
        }
      }
    }

    return Array.from(this.featureFlags.values()).map((flag) => {
      const ov = this.featureOverrides.get(`${tenantId}:${flag.key}`);
      const planAllows = currentRank >= planRank[normalizePlan(flag.minPlan)];
      const effectiveEnabled = ov ? ov.enabled : flag.enabledByDefault && planAllows;
      return {
        ...flag,
        effectiveEnabled,
        overridden: Boolean(ov),
      };
    });
  }

  async setFeatureOverride(
    tenantId: string,
    featureKey: string,
    enabled: boolean
  ): Promise<TenantFeatureOverride> {
    const ov: TenantFeatureOverride = {
      id: `${tenantId}:${featureKey}`,
      tenantId,
      featureKey,
      enabled,
      updatedAt: new Date().toISOString(),
    };
    this.featureOverrides.set(ov.id, ov);
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('tenant_feature_overrides').upsert(
        {
          id: ov.id,
          tenant_id: ov.tenantId,
          feature_key: ov.featureKey,
          enabled: ov.enabled,
          updated_at: ov.updatedAt,
        },
        {onConflict: 'tenant_id,feature_key'}
      );
    }
    return ov;
  }

  // --------------------------------------------------------------------------
  // Support Sessions (Tenant-Approved, Time-Limited, Auditable)
  // --------------------------------------------------------------------------
  async requestSupportSession(input: {
    tenantId: string;
    requestedBy: string;
    reason: string;
    scope: SupportSession['scope'];
    durationMinutes: number;
  }): Promise<SupportSession> {
    await this.ensureTenantExists(input.tenantId);
    const session: SupportSession = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      requestedBy: input.requestedBy.trim() || 'Suporte Técnico',
      reason: input.reason.trim(),
      scope: input.scope,
      status: 'PENDING',
      durationMinutes: Math.min(240, Math.max(5, input.durationMinutes)),
      createdAt: new Date().toISOString(),
    };
    this.supportSessions.set(session.id, session);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb.from('support_sessions').insert({
        id: session.id,
        tenant_id: session.tenantId,
        requested_by: session.requestedBy,
        reason: session.reason,
        scope: session.scope,
        status: session.status,
        duration_minutes: session.durationMinutes,
        created_at: session.createdAt,
      });
    }
    return session;
  }

  async getSupportSession(sessionId: string): Promise<SupportSession | null> {
    const mem = this.supportSessions.get(sessionId);
    if (mem) return mem;
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data} = await sb
        .from('support_sessions')
        .select('*')
        .eq('id', sessionId)
        .maybeSingle();
      if (data) {
        const mapped: SupportSession = {
          id: data.id,
          tenantId: data.tenant_id,
          requestedBy: data.requested_by,
          reason: data.reason,
          scope: data.scope,
          status: data.status,
          durationMinutes: data.duration_minutes,
          approvedByUserId: data.approved_by_user_id,
          approvedByName: data.approved_by_name,
          approvedAt: data.approved_at,
          expiresAt: data.expires_at,
          revokedAt: data.revoked_at,
          createdAt: data.created_at,
        };
        this.supportSessions.set(mapped.id, mapped);
        return mapped;
      }
    }
    return null;
  }

  async approveSupportSession(
    sessionId: string,
    tenantId: string,
    approvedByUserId: string,
    approvedByName: string
  ): Promise<SupportSession> {
    const session = await this.getSupportSession(sessionId);
    if (!session || session.tenantId !== tenantId) {
      throw new Error('Pedido de suporte não encontrado para esta empresa.');
    }
    if (session.status !== 'PENDING') {
      throw new Error('Este pedido de suporte já não está pendente.');
    }
    const now = new Date();
    const expires = new Date(now.getTime() + session.durationMinutes * 60 * 1000);
    session.status = 'APPROVED';
    session.approvedByUserId = approvedByUserId;
    session.approvedByName = approvedByName;
    session.approvedAt = now.toISOString();
    session.expiresAt = expires.toISOString();
    this.supportSessions.set(sessionId, session);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb
        .from('support_sessions')
        .update({
          status: session.status,
          approved_by_user_id: session.approvedByUserId,
          approved_by_name: session.approvedByName,
          approved_at: session.approvedAt,
          expires_at: session.expiresAt,
        })
        .eq('id', sessionId)
        .eq('tenant_id', tenantId);
    }
    return session;
  }

  async revokeSupportSession(sessionId: string, tenantId: string): Promise<SupportSession> {
    const session = await this.getSupportSession(sessionId);
    if (!session || session.tenantId !== tenantId) {
      throw new Error('Sessão de suporte não encontrada.');
    }
    session.status = 'REVOKED';
    session.revokedAt = new Date().toISOString();
    this.supportSessions.set(sessionId, session);

    const sb = getSupabaseAdmin();
    if (sb) {
      await sb
        .from('support_sessions')
        .update({status: 'REVOKED', revoked_at: session.revokedAt})
        .eq('id', sessionId)
        .eq('tenant_id', tenantId);
    }
    return session;
  }

  async listSupportSessions(tenantId?: string): Promise<SupportSession[]> {
    const sb = getSupabaseAdmin();
    if (sb) {
      const q = sb.from('support_sessions').select('*').order('created_at', {ascending: false});
      const {data} = tenantId ? await q.eq('tenant_id', tenantId) : await q;
      if (data) {
        const nowIso = new Date().toISOString();
        return data.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          requestedBy: r.requested_by,
          reason: r.reason,
          scope: r.scope,
          status:
            r.status === 'APPROVED' && r.expires_at && r.expires_at < nowIso
              ? 'EXPIRED'
              : r.status,
          durationMinutes: r.duration_minutes,
          approvedByUserId: r.approved_by_user_id,
          approvedByName: r.approved_by_name,
          approvedAt: r.approved_at,
          expiresAt: r.expires_at,
          revokedAt: r.revoked_at,
          createdAt: r.created_at,
        }));
      }
    }

    const nowIso = new Date().toISOString();
    return Array.from(this.supportSessions.values())
      .map((s) => {
        if (s.status === 'APPROVED' && s.expiresAt && s.expiresAt < nowIso) {
          s.status = 'EXPIRED';
        }
        return s;
      })
      .filter((s) => !tenantId || s.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async hasActiveApprovedSupportSession(tenantId: string): Promise<boolean> {
    const sessions = await this.listSupportSessions(tenantId);
    const nowIso = new Date().toISOString();
    return sessions.some(
      (s) => s.status === 'APPROVED' && (!s.expiresAt || s.expiresAt > nowIso)
    );
  }

  // --------------------------------------------------------------------------
  // Consolidated Developer Console Metrics (Zero Cross-Tenant Business Leaks)
  // --------------------------------------------------------------------------
  async getAdminOverview(): Promise<{
    tenantsCount: number;
    activeTenants: number;
    suspendedTenants: number;
    totalDevices: number;
    activeDevices: number;
    pendingSupportSessions: number;
    backupsCompleted: number;
    backupsFailed: number;
    technicalErrorsCount: number;
    planBreakdown: Record<LicensePlan, number>;
    recentErrors: TechnicalErrorRecord[];
    tenants: Array<{
      tenant: ServerTenant;
      license: ServerLicense;
      devicesCount: number;
      backupsCount: number;
      lastSyncAt: string | null;
    }>;
  }> {
    const tenants = await this.listTenants();
    const devices = await this.listDevices();
    let backupsCompleted = 0;
    let backupsFailed = 0;
    const planBreakdown: Record<LicensePlan, number> = {
      FREE: 0,
      BASIC: 0,
      PRO: 0,
      PREMIUM: 0,
    };

    const rows = await Promise.all(
      tenants.map(async (tenant) => {
        const tenantDevices = devices.filter((d) => d.tenantId === tenant.id);
        const license = await this.getLicense(tenant.id);
        planBreakdown[normalizePlan(license.plan)] += 1;
        const backups = await this.listCloudBackups(tenant.id);
        backupsCompleted += backups.filter((b) => b.status === 'CONCLUIDO').length;
        backupsFailed += backups.filter((b) => b.status !== 'CONCLUIDO').length;
        const lastSyncAt =
          tenantDevices
            .map((d) => d.lastSyncAt)
            .filter(Boolean)
            .sort()
            .pop() || null;
        return {
          tenant,
          license,
          devicesCount: tenantDevices.length,
          backupsCount: backups.length,
          lastSyncAt,
        };
      })
    );
    const supportSessions = await this.listSupportSessions();
    const pendingSupport = supportSessions.filter((s) => s.status === 'PENDING').length;
    const recentErrors = await this.listTechnicalErrors(25);

    return {
      tenantsCount: tenants.length,
      activeTenants: tenants.filter((t) => t.active).length,
      suspendedTenants: tenants.filter((t) => !t.active).length,
      totalDevices: devices.length,
      activeDevices: devices.filter((d) => d.status === 'ACTIVE').length,
      pendingSupportSessions: pendingSupport,
      backupsCompleted,
      backupsFailed,
      technicalErrorsCount: recentErrors.filter((e) => !e.resolved).length,
      planBreakdown,
      recentErrors,
      tenants: rows,
    };
  }
}

export const centralStore = new CentralPlatformStore();
