import Dexie, {type EntityTable} from 'dexie';
import {ProductUnit, SyncStatus} from '../types/enums';
import type {
  AuditLog,
  BackupRecord,
  CashMovement,
  CashSession,
  Category,
  CreditPaymentRecord,
  CreditTransaction,
  Customer,
  Expense,
  LocalBackupPolicy,
  LocalDeviceConfig,
  LocalLicenseCache,
  LocalReleaseState,
  Payment,
  Product,
  Purchase,
  PurchaseItem,
  Sale,
  SaleItem,
  StockMovement,
  StoreSettings,
  Supplier,
  SyncQueueItem,
  TenantProfile,
  User,
} from '../types/models';
import {generateUUID} from '../utils/identifiers';

export const DEFAULT_TENANT_ID = 'MERC_0001';

export class MerceariaDB extends Dexie {
  tenantProfiles!: EntityTable<TenantProfile, 'id'>;
  users!: EntityTable<User, 'id'>;
  categories!: EntityTable<Category, 'id'>;
  products!: EntityTable<Product, 'id'>;
  sales!: EntityTable<Sale, 'id'>;
  saleItems!: EntityTable<SaleItem, 'id'>;
  payments!: EntityTable<Payment, 'id'>;
  customers!: EntityTable<Customer, 'id'>;
  creditTransactions!: EntityTable<CreditTransaction, 'id'>;
  creditPayments!: EntityTable<CreditPaymentRecord, 'id'>;
  suppliers!: EntityTable<Supplier, 'id'>;
  purchases!: EntityTable<Purchase, 'id'>;
  purchaseItems!: EntityTable<PurchaseItem, 'id'>;
  expenses!: EntityTable<Expense, 'id'>;
  cashSessions!: EntityTable<CashSession, 'id'>;
  cashMovements!: EntityTable<CashMovement, 'id'>;
  stockMovements!: EntityTable<StockMovement, 'id'>;
  settings!: EntityTable<StoreSettings, 'id'>;
  auditLogs!: EntityTable<AuditLog, 'id'>;
  backups!: EntityTable<BackupRecord, 'id'>;
  syncQueue!: EntityTable<SyncQueueItem, 'id'>;
  deviceConfigs!: EntityTable<LocalDeviceConfig, 'id'>;
  licenseCache!: EntityTable<LocalLicenseCache, 'id'>;
  releaseStates!: EntityTable<LocalReleaseState, 'id'>;
  backupPolicies!: EntityTable<LocalBackupPolicy, 'id'>;

  constructor(name = 'mercearia_pos_db') {
    super(name);

    this.version(1).stores({
      users: 'id, name, role, active',
      categories: 'id, name, active',
      products:
        'id, name, internalCode, barcode, categoryId, supplierId, expiryDate, active, favorite',
      sales:
        'id, saleNumber, userId, customerId, cashSessionId, paymentMethod, status, createdAt',
      saleItems: 'id, saleId, productId',
      payments: 'id, saleId, creditTransactionId, customerId, purchaseId, method, createdAt',
      customers: 'id, name, phone, active, currentDebtCents',
      creditTransactions:
        'id, customerId, saleId, status, dueDate, createdAt',
      creditPayments: 'id, creditTransactionId, customerId, createdAt',
      suppliers: 'id, name, nuit, active',
      purchases: 'id, purchaseNumber, supplierId, status, date, createdAt',
      purchaseItems: 'id, purchaseId, productId',
      expenses: 'id, category, date, cashSessionId, userId, createdAt',
      cashSessions: 'id, status, openedAt, openedByUserId',
      cashMovements: 'id, cashSessionId, type, direction, createdAt',
      stockMovements: 'id, productId, type, createdAt, referenceDoc',
      settings: 'id',
      auditLogs: 'id, userId, action, entity, entityId, createdAt',
      backups: 'id, type, createdAt',
    });

    this.version(2)
      .stores({
        tenantProfiles: 'id, code, commercialName, active',
        users: 'id, tenantId, name, role, active',
        categories: 'id, tenantId, name, active',
        products:
          'id, tenantId, name, internalCode, barcode, categoryId, supplierId, expiryDate, active, favorite',
        sales:
          'id, tenantId, saleNumber, userId, customerId, cashSessionId, paymentMethod, status, createdAt',
        saleItems: 'id, tenantId, saleId, productId',
        payments:
          'id, tenantId, saleId, creditTransactionId, customerId, purchaseId, method, createdAt',
        customers: 'id, tenantId, name, phone, active, currentDebtCents',
        creditTransactions:
          'id, tenantId, customerId, saleId, status, dueDate, createdAt',
        creditPayments: 'id, tenantId, creditTransactionId, customerId, createdAt',
        suppliers: 'id, tenantId, name, nuit, active',
        purchases: 'id, tenantId, purchaseNumber, supplierId, status, date, createdAt',
        purchaseItems: 'id, tenantId, purchaseId, productId',
        expenses: 'id, tenantId, category, date, cashSessionId, userId, createdAt',
        cashSessions: 'id, tenantId, status, openedAt, openedByUserId',
        cashMovements: 'id, tenantId, cashSessionId, type, direction, createdAt',
        stockMovements: 'id, tenantId, productId, type, createdAt, referenceDoc',
        settings: 'id, tenantId',
        auditLogs: 'id, tenantId, userId, action, entity, entityId, createdAt',
        backups: 'id, tenantId, type, createdAt',
      })
      .upgrade(async (tx) => {
        const now = new Date().toISOString();
        const existingSettings = (await tx.table('settings').get('default')) as
          | StoreSettings
          | undefined;

        const existingProfiles = await tx.table('tenantProfiles').count();
        if (existingProfiles === 0) {
          await tx.table('tenantProfiles').put({
            id: DEFAULT_TENANT_ID,
            tenantId: DEFAULT_TENANT_ID,
            code: DEFAULT_TENANT_ID,
            commercialName: existingSettings?.storeName || 'Minha Mercearia',
            legalName: existingSettings?.storeName || 'Minha Mercearia, Lda',
            logoDataUrl: existingSettings?.logoDataUrl,
            nuit: existingSettings?.nuit || '',
            address: existingSettings?.address || 'Maputo, Moçambique',
            phone: existingSettings?.phone || '',
            email: '',
            ownerName: '',
            currency: 'MT',
            language: 'pt-MZ',
            theme: 'light',
            primaryColor: '#047857',
            secondaryColor: '#0f172a',
            receiptHeaderMessage: '',
            receiptFooterMessage:
              existingSettings?.receiptFooterMessage ||
              'Obrigado pela preferência! Volte sempre.',
            printConfig: existingSettings?.printerWidth === '58mm' ? '58mm' : '80mm',
            active: true,
            syncStatus: SyncStatus.LOCAL,
            createdAt: existingSettings?.createdAt || now,
            updatedAt: now,
          });
        }

        const tablesToMigrate = [
          'users',
          'categories',
          'products',
          'sales',
          'saleItems',
          'payments',
          'customers',
          'creditTransactions',
          'creditPayments',
          'suppliers',
          'purchases',
          'purchaseItems',
          'expenses',
          'cashSessions',
          'cashMovements',
          'stockMovements',
          'settings',
          'auditLogs',
          'backups',
        ];

        for (const tableName of tablesToMigrate) {
          await tx
            .table(tableName)
            .toCollection()
            .modify((row: {tenantId?: string}) => {
              if (!row.tenantId) {
                row.tenantId = DEFAULT_TENANT_ID;
              }
            });
        }
      });

    this.version(3).stores({
      tenantProfiles: 'id, code, commercialName, active',
      users: 'id, tenantId, name, role, active',
      categories: 'id, tenantId, name, active',
      products:
        'id, tenantId, name, internalCode, barcode, categoryId, supplierId, expiryDate, active, favorite',
      sales:
        'id, tenantId, saleNumber, userId, customerId, cashSessionId, paymentMethod, status, createdAt',
      saleItems: 'id, tenantId, saleId, productId',
      payments:
        'id, tenantId, saleId, creditTransactionId, customerId, purchaseId, method, createdAt',
      customers: 'id, tenantId, name, phone, active, currentDebtCents',
      creditTransactions:
        'id, tenantId, customerId, saleId, status, dueDate, createdAt',
      creditPayments: 'id, tenantId, creditTransactionId, customerId, createdAt',
      suppliers: 'id, tenantId, name, nuit, active',
      purchases: 'id, tenantId, purchaseNumber, supplierId, status, date, createdAt',
      purchaseItems: 'id, tenantId, purchaseId, productId',
      expenses: 'id, tenantId, category, date, cashSessionId, userId, createdAt',
      cashSessions: 'id, tenantId, status, openedAt, openedByUserId',
      cashMovements: 'id, tenantId, cashSessionId, type, direction, createdAt',
      stockMovements: 'id, tenantId, productId, type, createdAt, referenceDoc',
      settings: 'id, tenantId',
      auditLogs: 'id, tenantId, userId, action, entity, entityId, createdAt',
      backups: 'id, tenantId, type, createdAt',
      syncQueue: 'id, tenantId, status, entity, operationId, createdAt',
      deviceConfigs: 'id, tenantId, deviceId, status',
      licenseCache: 'id, tenantId, plan, status, expiresAt',
      releaseStates: 'id, tenantId, channelId, currentVersion',
      backupPolicies: 'id, tenantId',
    });
  }
}

export const db = new MerceariaDB();

export const DEFAULT_CATEGORIES = [
  'Cereais e Grãos',
  'Óleos e Temperos',
  'Bebidas',
  'Higiene e Limpeza',
  'Laticínios e Ovos',
  'Padaria e Bolachas',
  'Enlatados',
  'Diversos',
];

export async function ensureInitialSettings(
  tenantId = DEFAULT_TENANT_ID
): Promise<StoreSettings> {
  const existing =
    (await db.settings.where('tenantId').equals(tenantId).first()) ||
    (tenantId === DEFAULT_TENANT_ID ? await db.settings.get('default') : undefined);
  const now = new Date().toISOString();

  let settings: StoreSettings;
  if (existing) {
    if (!existing.tenantId) {
      await db.settings.update(existing.id, {tenantId});
      settings = {...existing, tenantId};
    } else {
      settings = existing;
    }
  } else {
    settings = {
      id: tenantId === DEFAULT_TENANT_ID ? 'default' : tenantId,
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
      defaultCreditLimitCents: 500000, // 5 000,00 MT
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
  }

  const existingProfile = await db.tenantProfiles.get(tenantId);
  if (!existingProfile) {
    await db.tenantProfiles.put({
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
      receiptFooterMessage: settings.receiptFooterMessage,
      printConfig: settings.printerWidth === '58mm' ? '58mm' : '80mm',
      active: true,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    });
  }

  const catCount = await db.categories
    .filter((c) => (c.tenantId || DEFAULT_TENANT_ID) === tenantId)
    .count();
  if (catCount === 0) {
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

  return settings;
}
