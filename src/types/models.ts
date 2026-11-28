import {
  CashMovementType,
  CashSessionStatus,
  CreditStatus,
  ExpenseCategory,
  PaymentMethod,
  ProductUnit,
  PurchaseStatus,
  SaleStatus,
  StockMovementType,
  SyncStatus,
  UserRole,
} from './enums';

export interface SyncMetadata {
  tenantId?: string;
  syncStatus: SyncStatus;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export interface UserPermissions {
  canSell: boolean;
  canReceivePayments: boolean;
  canApplyDiscount: boolean;
  canViewOwnSales: boolean;
  canCreateCustomerOnSale: boolean;
  canOpenCash: boolean;
  canManageProducts?: boolean;
  canManageStock?: boolean;
  canViewReports?: boolean;
  canManageSuppliersPurchases?: boolean;
  canManageExpenses?: boolean;
  canManageCustomersCredit?: boolean;
}

export interface User extends SyncMetadata {
  id: string;
  name: string;
  role: UserRole;
  pinHash: string;
  pinSalt: string;
  active: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  permissions: UserPermissions;
  isDemo?: boolean;
}

export interface Category extends SyncMetadata {
  id: string;
  name: string;
  active: boolean;
  isDemo?: boolean;
}

export interface Product extends SyncMetadata {
  id: string;
  name: string;
  internalCode: string;
  barcode: string;
  categoryId: string;
  categoryName: string;
  description: string;
  unit: ProductUnit;
  costPriceCents: number;
  salePriceCents: number;
  quantity: number; // Supports decimals (e.g. Kg, Liters)
  minStock: number;
  maxStock?: number | null;
  location: string;
  supplierId?: string | null;
  expiryDate?: string | null; // YYYY-MM-DD
  favorite: boolean;
  active: boolean;
  isDemo?: boolean;
}

export interface Sale extends SyncMetadata {
  id: string;
  saleNumber: string;
  userId: string;
  userName: string;
  customerId?: string | null;
  customerName?: string | null;
  cashSessionId?: string | null;
  subtotalCents: number;
  discountCents: number;
  discountReason?: string;
  discountAuthorizedById?: string;
  discountAuthorizedByName?: string;
  discountAuthorizedAt?: string;
  totalCents: number;
  totalCostCents: number; // Historical cost sum at sale time
  paidCents: number;
  changeCents: number;
  debtCents: number;
  paymentMethod: PaymentMethod;
  status: SaleStatus;
  notes?: string;
  voidReason?: string;
  voidedBy?: string;
  voidedAt?: string;
}

export interface SaleItem extends SyncMetadata {
  id: string;
  saleId: string;
  productId: string;
  productName: string;
  unit: ProductUnit;
  quantity: number;
  unitCostCents: number; // Historical acquisition cost preserved on sale
  unitPriceCents: number;
  subtotalCents: number;
}

export interface Payment extends SyncMetadata {
  id: string;
  saleId?: string | null;
  creditTransactionId?: string | null;
  customerId?: string | null;
  purchaseId?: string | null;
  method: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
  amountCents: number; // Revenue recognized (excluding change)
  tenderedCents: number; // Cash delivered by customer
  changeCents: number;
  userId: string;
  userName: string;
  reference?: string;
}

export interface Customer extends SyncMetadata {
  id: string;
  name: string;
  phone: string;
  address: string;
  notes: string;
  creditLimitCents: number | null;
  currentDebtCents: number;
  active: boolean;
  isDemo?: boolean;
}

export interface CreditTransaction extends SyncMetadata {
  id: string;
  customerId: string;
  customerName: string;
  saleId: string;
  saleNumber: string;
  initialAmountCents: number;
  paidAmountCents: number;
  balanceCents: number;
  dueDate?: string | null; // YYYY-MM-DD
  status: CreditStatus;
}

export interface CreditPaymentRecord extends SyncMetadata {
  id: string;
  creditTransactionId: string;
  customerId: string;
  customerName: string;
  amountCents: number;
  method: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
  userId: string;
  userName: string;
  cashSessionId?: string | null;
  notes?: string;
}

export interface Supplier extends SyncMetadata {
  id: string;
  name: string;
  phone: string;
  address: string;
  nuit: string;
  contactPerson: string;
  notes: string;
  balancePayableCents: number;
  active: boolean;
  isDemo?: boolean;
}

export interface Purchase extends SyncMetadata {
  id: string;
  purchaseNumber: string;
  supplierId: string;
  supplierName: string;
  userId: string;
  userName: string;
  date: string; // YYYY-MM-DD
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  paidCents: number;
  balancePayableCents: number;
  paymentMethod: Exclude<PaymentMethod, PaymentMethod.MISTO>;
  status: PurchaseStatus;
  notes?: string;
}

export interface PurchaseItem extends SyncMetadata {
  id: string;
  purchaseId: string;
  productId: string;
  productName: string;
  unit: ProductUnit;
  quantity: number;
  unitCostCents: number;
  subtotalCents: number;
}

export interface Expense extends SyncMetadata {
  id: string;
  description: string;
  category: ExpenseCategory;
  amountCents: number;
  date: string; // YYYY-MM-DD
  paymentMethod: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
  cashSessionId?: string | null;
  userId: string;
  userName: string;
  receiptRef?: string;
}

export interface CashSession extends SyncMetadata {
  id: string;
  openedAt: string;
  openedByUserId: string;
  openedByUserName: string;
  openingFloatCents: number;
  openingNotes: string;
  status: CashSessionStatus;
  closedAt?: string | null;
  closedByUserId?: string | null;
  closedByUserName?: string | null;
  expectedClosingCents?: number | null;
  countedClosingCents?: number | null;
  differenceCents?: number | null;
  closingNotes?: string | null;
}

export interface CashMovement extends SyncMetadata {
  id: string;
  cashSessionId: string;
  type: CashMovementType;
  category: string;
  description: string;
  amountCents: number; // Always positive; direction determined by type
  direction: 'IN' | 'OUT';
  userId: string;
  userName: string;
  referenceId?: string;
}

export interface StockMovement extends SyncMetadata {
  id: string;
  productId: string;
  productName: string;
  type: StockMovementType;
  quantityDelta: number; // Positive for increase, negative for decrease
  previousStock: number;
  newStock: number;
  reason: string;
  userId: string;
  userName: string;
  referenceDoc?: string;
}

export interface TenantProfile extends SyncMetadata {
  id: string; // e.g. 'MERC_0001'
  code: string; // e.g. 'MERC_0001'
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
  active: boolean;
}

export interface StoreSettings extends SyncMetadata {
  id: string; // 'default' for MERC_0001 or tenantId for additional local tenants
  storeName: string;
  logoDataUrl?: string;
  address: string;
  phone: string;
  nuit: string;
  receiptFooterMessage: string;
  currency: string; // 'MT'
  dateFormat: string; // 'DD/MM/YYYY'
  allowNegativeStock: boolean;
  requireOpenCashForSale: boolean;
  defaultCreditLimitCents: number | null;
  expiryAlertDays: 7 | 15 | 30 | 60;
  autoLockMinutes: number; // 0 = disabled
  autoBackupEnabled: boolean;
  maxAutoBackups: number;
  printerWidth: '58mm' | '80mm';
  customUnits: string[];
  demoInstalled: boolean;
}

export interface AuditLog {
  id: string;
  tenantId?: string;
  userId: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string;
  description: string;
  createdAt: string; // ISO
}

export type BackupRecordType =
  | 'AUTO'
  | 'MANUAL'
  | 'PRE_RESTAURE'
  | 'FECHO_CAIXA'
  | 'PRE_ACTUALIZACAO'
  | 'CRITICO'
  | 'DIARIO'
  | 'SEMANAL';

export interface BackupRecord {
  id: string;
  tenantId?: string;
  createdAt: string;
  type: BackupRecordType;
  sizeBytes: number;
  status: 'CONCLUIDO' | 'ERRO';
  summary: string;
  payloadJson: string;
  encrypted?: boolean;
  checksumSha256?: string;
  appVersion?: string;
}

export interface SyncQueueItem {
  id: string;
  tenantId: string;
  deviceId: string;
  operationId: string;
  entity: string;
  entityId: string;
  action: 'UPSERT' | 'DELETE' | 'DELTA';
  payload: Record<string, unknown>;
  clientTimestamp: string;
  status: 'PENDING' | 'SYNCED' | 'CONFLICT' | 'FAILED';
  attempts: number;
  lastError?: string;
  createdAt: string;
}

export interface LocalDeviceConfig {
  id: string; // tenantId
  tenantId: string;
  deviceId: string;
  deviceName: string;
  deviceFingerprint: string;
  deviceToken: string;
  status: 'ACTIVE' | 'REVOKED' | 'BLOCKED';
  lastSyncCursor: number;
  lastSyncAt?: string | null;
  updatedAt: string;
}

export interface LocalLicenseCache {
  id: string; // tenantId
  tenantId: string;
  plan: 'FREE' | 'BASIC' | 'PRO' | 'PREMIUM';
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED';
  maxDevices: number;
  maxUsers: number;
  maxProducts?: number;
  storageMb?: number;
  offlineGraceDays: number;
  issuedAt: string;
  expiresAt: string;
  lastVerifiedAt: string;
  signature: string;
  updatedAt: string;
}

export interface LocalReleaseState {
  id: string; // tenantId
  tenantId: string;
  currentVersion: string;
  channelId: 'STABLE' | 'PILOT' | 'BETA' | 'PINNED';
  pinnedVersion?: string | null;
  lastCheckedAt?: string | null;
  lastUpdatedAt?: string | null;
  rollbackVersion?: string | null;
}

export interface LocalBackupPolicy {
  id: string; // tenantId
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

