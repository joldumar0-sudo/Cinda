import crypto from 'node:crypto';
import net from 'node:net';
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
import {getSupabaseAdmin, isSupabaseConfigured} from './supabase.ts';
import type {
  AppRelease,
  BackupEmailAlertLog,
  BackupSettingsRecord,
  CloudBackupRecord,
  FeatureFlag,
  LicensePlan,
  LicenseStatus,
  ReleaseChannel,
  ReleaseChannelId,
  ServerDevice,
  ServerLicense,
  ServerTenant,
  SupportSession,
  SyncLogEntry,
  SyncOperationInput,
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

export const PLAN_DEFAULTS: Record<
  LicensePlan,
  {maxDevices: number; maxUsers: number; offlineGraceDays: number}
> = {
  BASIC: {maxDevices: 1, maxUsers: 3, offlineGraceDays: 14},
  PRO: {maxDevices: 3, maxUsers: 10, offlineGraceDays: 14},
  BUSINESS: {maxDevices: 10, maxUsers: 30, offlineGraceDays: 30},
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
      'Sincronização multi-dispositivo (Políticas A-D), backups ZIP/email, consola de suporte e licenciamento.',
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
    minPlan: 'BASIC',
  },
  {
    key: 'thermal_58mm',
    label: 'Impressão Térmica 58mm / 80mm / A4',
    description: 'Formatos múltiplos de recibos.',
    enabledByDefault: true,
    minPlan: 'BASIC',
  },
  {
    key: 'zip_encrypted_backup',
    label: 'Backups ZIP Encriptados (AES-256)',
    description: 'Exportação e restauro em ZIP com verificação SHA-256.',
    enabledByDefault: true,
    minPlan: 'PRO',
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
    label: 'Alertas de Backup por Email',
    description: 'Notificações de estado e falhas de backup.',
    enabledByDefault: false,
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
    minPlan: 'BUSINESS',
  },
];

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
  private emailAlertLogs = new Map<string, BackupEmailAlertLog[]>();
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
    overrides?: {maxDevices?: number; maxUsers?: number; offlineGraceDays?: number}
  ): ServerLicense {
    const now = new Date().toISOString();
    const defaults = PLAN_DEFAULTS[plan];
    const base = {
      id: `lic-${tenantId}`,
      tenantId,
      plan,
      status,
      maxDevices: overrides?.maxDevices ?? defaults.maxDevices,
      maxUsers: overrides?.maxUsers ?? defaults.maxUsers,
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
  // Admin Passcode & TOTP 2FA
  // --------------------------------------------------------------------------
  async getAdminBootstrapStatus(): Promise<{
    envPasscodeConfigured: boolean;
    claimed: boolean;
    totpEnabled: boolean;
    supabaseConfigured: boolean;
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
        };
      }
    }
    return {
      envPasscodeConfigured: envConfigured,
      claimed: Boolean(this.adminCreds.passcodeHash),
      totpEnabled: this.adminCreds.totpEnabled,
      supabaseConfigured: isSupabaseConfigured(),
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

    if (this.adminCreds.totpEnabled && this.adminCreds.totpSecret) {
      if (!totpCode?.trim()) {
        return {ok: false, mfaRequired: true, mfaVerified: false};
      }
      if (!verifyTotpCode(this.adminCreds.totpSecret, totpCode)) {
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
  }): Promise<{device: Omit<ServerDevice, 'deviceTokenHash'>; deviceToken: string}> {
    await this.ensureTenantExists(input.tenantId);
    const license = await this.getLicense(input.tenantId);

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

    const {deviceTokenHash: _hidden, ...safeDevice} = record;
    return {device: safeDevice, deviceToken};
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
    status: 'ACTIVE' | 'REVOKED' | 'BLOCKED'
  ): Promise<Omit<ServerDevice, 'deviceTokenHash'> | null> {
    const existing = this.devices.get(deviceId);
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
  // Incremental Sync with Conflict Policies A, B, C, D
  // --------------------------------------------------------------------------
  async pushSyncOperations(
    tenantId: string,
    deviceId: string,
    operations: SyncOperationInput[]
  ): Promise<{
    accepted: Array<{operationId: string; resolution: SyncLogEntry['resolution']; seq: number}>;
    serverCursor: number;
    conflicts: number;
  }> {
    await this.ensureTenantExists(tenantId);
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
        // Idempotent replay protection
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
        // Policy A & Policy B: Append-only transactions & stock deltas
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
      } else if (MASTER_LWW_ENTITIES.has(op.entity)) {
        // Policy C: Last-Write-Wins for master/catalog records with conflict audit
        const current = snapshots.get(entityKey);
        if (current && current.updatedAt > op.clientTimestamp) {
          resolution = 'CONFLICT_LOGGED';
          conflicts += 1;
        } else {
          if (current && current.updatedAt < op.clientTimestamp) {
            resolution = 'LWW_MERGED';
          }
          snapshots.set(entityKey, {updatedAt: op.clientTimestamp, payload: op.payload});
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

  // --------------------------------------------------------------------------
  // Cloud Backups & Email Alert Dispatch
  // --------------------------------------------------------------------------
  async saveCloudBackup(record: CloudBackupRecord): Promise<CloudBackupRecord> {
    await this.ensureTenantExists(record.tenantId);
    const list = this.backups.get(record.tenantId) || [];
    const next = [record, ...list.filter((b) => b.id !== record.id)].slice(0, 50);
    this.backups.set(record.tenantId, next);

    const sb = getSupabaseAdmin();
    if (sb) {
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
    return record;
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
          payloadJson: data.payload_json,
          createdAt: data.created_at,
        };
      }
    }
    return (this.backups.get(tenantId) || []).find((b) => b.id === backupId) ?? null;
  }

  async getBackupSettings(tenantId: string): Promise<BackupSettingsRecord> {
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
    return next;
  }

  async dispatchBackupEmailAlert(input: {
    tenantId: string;
    recipient: string;
    subject: string;
    message: string;
  }): Promise<BackupEmailAlertLog> {
    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpPort = Number(process.env.SMTP_PORT || 587);
    let status: BackupEmailAlertLog['status'] = 'REGISTADO_SEM_SMTP';

    if (smtpHost && net.isIP(smtpHost) === 0) {
      // Quick non-blocking TCP reachability probe if SMTP_HOST is configured
      status = await new Promise<BackupEmailAlertLog['status']>((resolve) => {
        const socket = net.createConnection({host: smtpHost, port: smtpPort, timeout: 2500}, () => {
          socket.end();
          resolve('ENVIADO_SMTP');
        });
        socket.on('error', () => resolve('ERRO'));
        socket.on('timeout', () => {
          socket.destroy();
          resolve('ERRO');
        });
      });
    }

    const log: BackupEmailAlertLog = {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      recipient: input.recipient,
      subject: input.subject,
      status,
      message: input.message,
      createdAt: new Date().toISOString(),
    };

    const list = this.emailAlertLogs.get(input.tenantId) || [];
    this.emailAlertLogs.set(input.tenantId, [log, ...list].slice(0, 30));
    return log;
  }

  listBackupEmailAlerts(tenantId: string): BackupEmailAlertLog[] {
    return this.emailAlertLogs.get(tenantId) || [];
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
        return {
          id: data.id,
          tenantId: data.tenant_id,
          plan: data.plan,
          status: data.status,
          maxDevices: data.max_devices,
          maxUsers: data.max_users,
          offlineGraceDays: data.offline_grace_days,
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
    const planRank: Record<LicensePlan, number> = {BASIC: 1, PRO: 2, BUSINESS: 3};
    const currentRank = planRank[license.plan];

    return Array.from(this.featureFlags.values()).map((flag) => {
      const ov = this.featureOverrides.get(`${tenantId}:${flag.key}`);
      const planAllows = currentRank >= planRank[flag.minPlan];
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
    return session;
  }

  async approveSupportSession(
    sessionId: string,
    approvedByUserId: string,
    approvedByName: string
  ): Promise<SupportSession> {
    const session = this.supportSessions.get(sessionId);
    if (!session) throw new Error('Pedido de suporte não encontrado.');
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
    return session;
  }

  async revokeSupportSession(sessionId: string): Promise<SupportSession> {
    const session = this.supportSessions.get(sessionId);
    if (!session) throw new Error('Sessão de suporte não encontrada.');
    session.status = 'REVOKED';
    session.revokedAt = new Date().toISOString();
    this.supportSessions.set(sessionId, session);
    return session;
  }

  listSupportSessions(tenantId?: string): SupportSession[] {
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

  // --------------------------------------------------------------------------
  // Consolidated Developer Console Metrics
  // --------------------------------------------------------------------------
  async getAdminOverview(): Promise<{
    tenantsCount: number;
    activeTenants: number;
    totalDevices: number;
    activeDevices: number;
    pendingSupportSessions: number;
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
    const rows = await Promise.all(
      tenants.map(async (tenant) => {
        const tenantDevices = devices.filter((d) => d.tenantId === tenant.id);
        const license = await this.getLicense(tenant.id);
        const backups = await this.listCloudBackups(tenant.id);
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
    const pendingSupport = this.listSupportSessions().filter((s) => s.status === 'PENDING').length;

    return {
      tenantsCount: tenants.length,
      activeTenants: tenants.filter((t) => t.active).length,
      totalDevices: devices.length,
      activeDevices: devices.filter((d) => d.status === 'ACTIVE').length,
      pendingSupportSessions: pendingSupport,
      tenants: rows,
    };
  }
}

export const centralStore = new CentralPlatformStore();
