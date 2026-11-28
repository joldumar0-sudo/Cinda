export type LicensePlan = 'FREE' | 'BASIC' | 'PRO' | 'PREMIUM';
export type LicenseStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED';
export type ReleaseChannelId = 'STABLE' | 'PILOT' | 'BETA' | 'PINNED';
export type DeviceStatus = 'ACTIVE' | 'REVOKED' | 'BLOCKED';
export type SupportSessionStatus = 'PENDING' | 'APPROVED' | 'REVOKED' | 'EXPIRED';

export type NotificationEventKey =
  | 'backup_completed'
  | 'backup_failed'
  | 'sync_failed'
  | 'low_stock'
  | 'daily_summary'
  | 'cash_close'
  | 'new_device'
  | 'suspicious_access'
  | 'account_suspended'
  | 'subscription_expiring';

export interface ServerTenant {
  id: string;
  code: string;
  commercialName: string;
  legalName: string;
  logoDataUrl?: string;
  nuit: string;
  address: string;
  phone: string;
  email: string;
  ownerName: string;
  currency: 'MT' | 'MZN';
  language: 'pt-MZ';
  theme: 'light' | 'dark';
  primaryColor: string;
  secondaryColor: string;
  receiptHeaderMessage: string;
  receiptFooterMessage: string;
  printConfig: '58mm' | '80mm' | 'A4';
  releaseChannelId: ReleaseChannelId;
  pinnedVersion?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ServerDevice {
  id: string;
  tenantId: string;
  deviceName: string;
  deviceFingerprint: string;
  platform: string;
  appVersion: string;
  deviceTokenHash: string;
  status: DeviceStatus;
  lastSeenAt: string;
  lastSyncAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerLicense {
  id: string;
  tenantId: string;
  plan: LicensePlan;
  status: LicenseStatus;
  maxDevices: number;
  maxUsers: number;
  maxProducts: number;
  storageMb: number;
  offlineGraceDays: number;
  issuedAt: string;
  expiresAt: string;
  lastVerifiedAt: string;
  signature: string;
  updatedAt: string;
}

export interface ReleaseChannel {
  id: ReleaseChannelId;
  name: string;
  description: string;
  autoUpdate: boolean;
}

export interface AppRelease {
  id: string;
  version: string;
  channelId: ReleaseChannelId;
  minSchemaVersion: number;
  preUpdateBackupRequired: boolean;
  rollbackSupported: boolean;
  releaseNotes: string;
  status: 'DRAFT' | 'PUBLISHED' | 'DEPRECATED' | 'ROLLED_BACK';
  publishedAt: string;
}

export interface FeatureFlag {
  key: string;
  label: string;
  description: string;
  enabledByDefault: boolean;
  minPlan: LicensePlan;
}

export interface TenantFeatureOverride {
  id: string;
  tenantId: string;
  featureKey: string;
  enabled: boolean;
  updatedAt: string;
}

export interface SupportSession {
  id: string;
  tenantId: string;
  requestedBy: string;
  reason: string;
  scope: 'READ_DIAGNOSTICS' | 'SYNC_REPAIR' | 'BACKUP_RECOVERY';
  status: SupportSessionStatus;
  durationMinutes: number;
  approvedByUserId?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

export interface SyncOperationInput {
  operationId: string;
  entity: string;
  entityId: string;
  action: 'UPSERT' | 'DELETE' | 'DELTA';
  payload: Record<string, unknown>;
  clientTimestamp: string;
}

export interface SyncLogEntry {
  seq: number;
  tenantId: string;
  deviceId: string;
  operationId: string;
  entity: string;
  entityId: string;
  action: 'UPSERT' | 'DELETE' | 'DELTA';
  resolution: 'APPLIED' | 'DEDUPED' | 'LWW_MERGED' | 'DELTA_MERGED' | 'CONFLICT_LOGGED';
  payload: Record<string, unknown>;
  clientTimestamp: string;
  serverTimestamp: string;
}

export interface CloudBackupRecord {
  id: string;
  tenantId: string;
  deviceId?: string | null;
  type: string;
  sizeBytes: number;
  status: 'CONCLUIDO' | 'ERRO';
  summary: string;
  encrypted: boolean;
  checksumSha256?: string | null;
  appVersion?: string | null;
  storagePath?: string | null;
  payloadJson: string;
  createdAt: string;
}

export interface BackupSettingsRecord {
  tenantId: string;
  incrementalMinutes: number;
  dailyTime: string;
  weeklyDay: number;
  notifyEmail: string;
  alertOnFailure: boolean;
  lastIncrementalAt?: string | null;
  lastDailyAt?: string | null;
  lastWeeklyAt?: string | null;
  updatedAt: string;
}

export type NotificationEventsConfig = Record<NotificationEventKey, boolean>;

export interface NotificationSettingsRecord {
  tenantId: string;
  recipients: string[];
  events: NotificationEventsConfig;
  updatedAt: string;
}

export interface BackupEmailAlertLog {
  id: string;
  tenantId: string;
  eventType: string;
  recipient: string;
  subject: string;
  status: 'ENVIADO_SMTP' | 'SMTP_NAO_CONFIGURADO' | 'ERRO';
  message: string;
  errorMessage?: string | null;
  createdAt: string;
}

export interface TechnicalErrorRecord {
  id: string;
  tenantId?: string | null;
  source: string;
  severity: 'WARN' | 'ERROR' | 'CRITICAL';
  message: string;
  details?: Record<string, unknown>;
  resolved: boolean;
  createdAt: string;
}

export interface CloudMembershipRecord {
  id: string;
  authUserId: string;
  email: string;
  tenantId: string;
  role: 'PROPRIETARIA' | 'GESTOR' | 'SUPERVISOR' | 'CAIXA' | 'ARMAZEM' | 'VENDEDOR';
  permissions: Record<string, boolean>;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}
