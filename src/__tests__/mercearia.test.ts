import Dexie from 'dexie';
import {beforeEach, describe, expect, it} from 'vitest';
import {
  db,
  DEFAULT_TENANT_ID,
  ensureInitialSettings,
  MerceariaDB,
} from '../database/db';
import {
  authenticateWithPin,
  authorizeOwnerActionByPin,
  createUserAccount,
  getActiveUsers,
  setupInitialOwner,
} from '../services/authentication.service';
import {
  buildBackupPayload,
  createEncryptedBackupJson,
  restoreFromBackupEnvelope,
  validateBackupFileContent,
  validateBackupJson,
} from '../services/backup.service';
import {
  addCashMovement,
  closeCashSession,
  computeCashSessionSummary,
  getOpenCashSession,
  openCashSession,
} from '../services/cash.service';
import {createCustomer, payCreditTransaction} from '../services/credit.service';
import {createExpense} from '../services/expense.service';
import {createPurchase, createSupplier} from '../services/purchase.service';
import {generateFinancialReport} from '../services/reports.service';
import {createSale, voidSale} from '../services/sales.service';
import {adjustStock, createProduct, getStockAlerts} from '../services/stock.service';
import {
  createLocalTenant,
  setActiveTenantId,
  updateTenantBranding,
} from '../services/tenant.service';
import {
  CashMovementType,
  ExpenseCategory,
  PaymentMethod,
  ProductUnit,
  SaleStatus,
  StockMovementType,
  UserRole,
} from '../types/enums';
import {formatMT, mtToCents} from '../utils/currency';
import {formatDateMZ, toIsoDateOnly} from '../utils/dates';
import {generateUUID} from '../utils/identifiers';

describe('MERCEARIA POS V1 — Suite de Testes Comerciais e Segurança', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await ensureInitialSettings();
  });

  it('formata valores monetários em Meticais (centavos) e datas DD/MM/AAAA', () => {
    expect(mtToCents('1234,50')).toBe(123450);
    expect(formatMT(123450)).toBe('1 234,50 MT');
    expect(formatMT(100000)).toBe('1 000,00 MT');
    expect(formatMT(25050)).toBe('250,50 MT');
    expect(formatDateMZ('2026-11-27')).toBe('27/11/2026');
  });

  it('autentica por PIN com hash PBKDF2, bloqueia após 5 falhas e aplica RBAC', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '4829');
    expect(owner.pinHash).not.toBe('4829');

    const ok = await authenticateWithPin(owner.id, '4829');
    expect(ok.success).toBe(true);

    const seller = await createUserAccount(owner, {
      name: 'Carlos',
      role: UserRole.VENDEDOR,
      pin: '1122',
    });

    // 5 wrong attempts trigger lockout
    for (let i = 0; i < 4; i++) {
      const fail = await authenticateWithPin(seller.id, '9999');
      expect(fail.success).toBe(false);
    }
    const fifth = await authenticateWithPin(seller.id, '9999');
    expect(fifth.success).toBe(false);
    expect(fifth.lockedRemainingSeconds).toBeGreaterThan(0);

    // RBAC checks: seller cannot create products or view financial reports
    await expect(
      createProduct(seller, {
        name: 'Teste',
        internalCode: 'T1',
        categoryId: (await db.categories.toArray())[0].id,
        unit: ProductUnit.UNIDADE,
        costPriceCents: 1000,
        salePriceCents: 1500,
        quantity: 5,
        minStock: 1,
      })
    ).rejects.toThrow();

    await expect(
      generateFinancialReport(seller, {
        startDate: toIsoDateOnly(),
        endDate: toIsoDateOnly(),
      })
    ).rejects.toThrow();
  });

  it('gere caixa diário: abertura única, entradas/despesas e fecho com diferença', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '1234');
    const session = await openCashSession(owner, {openingFloatCents: 100000});

    // Cannot open duplicate cash session
    await expect(
      openCashSession(owner, {openingFloatCents: 50000})
    ).rejects.toThrow();

    await addCashMovement(owner, {
      cashSessionId: session.id,
      type: CashMovementType.REFORCO,
      category: 'Reforço',
      description: 'Reforço para trocos',
      amountCents: 50000,
    });

    await createExpense(owner, {
      description: 'Energia Credelec',
      category: ExpenseCategory.ENERGIA,
      amountCents: 20000,
      date: toIsoDateOnly(),
      paymentMethod: PaymentMethod.DINHEIRO,
      deductFromOpenCash: true,
    });

    const summary = await computeCashSessionSummary(session.id);
    expect(summary.expectedClosingCents).toBe(130000);

    // Closing with difference requires notes
    await expect(
      closeCashSession(owner, {
        cashSessionId: session.id,
        countedClosingCents: 125000,
        closingNotes: '',
      })
    ).rejects.toThrow();

    const closed = await closeCashSession(owner, {
      cashSessionId: session.id,
      countedClosingCents: 125000,
      closingNotes: 'Falta de 50 MT confirmada',
    });
    expect(closed.differenceCents).toBe(-5000);
  });

  it('executa vendas (dinheiro com troco, misto, fiado parcial), impede stock insuficiente e duplicação', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '2580');
    const cats = await db.categories.toArray();
    const cash = await openCashSession(owner, {openingFloatCents: 50000});

    const arroz = await createProduct(owner, {
      name: 'Arroz 1 kg',
      internalCode: 'ARR-01',
      categoryId: cats[0].id,
      unit: ProductUnit.KG,
      costPriceCents: 6000,
      salePriceCents: 8000,
      quantity: 10,
      minStock: 2,
    });

    const oleo = await createProduct(owner, {
      name: 'Óleo 1 L',
      internalCode: 'OLE-01',
      categoryId: cats[0].id,
      unit: ProductUnit.LITRO,
      costPriceCents: 12000,
      salePriceCents: 15000,
      quantity: 5,
      minStock: 1,
    });

    // 1. Cash sale with change + idempotency double click check
    const key1 = generateUUID();
    const sale1 = await createSale(owner, {
      idempotencyKey: key1,
      items: [{productId: arroz.id, quantity: 2}], // 160,00 MT
      discountCents: 0,
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 20000}],
    });
    expect(sale1.sale.totalCents).toBe(16000);
    expect(sale1.sale.changeCents).toBe(4000);
    expect(sale1.sale.paidCents).toBe(16000);

    // Repeat with same idempotencyKey -> must NOT deduct stock twice
    await createSale(owner, {
      idempotencyKey: key1,
      items: [{productId: arroz.id, quantity: 2}],
      discountCents: 0,
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 20000}],
    });
    expect((await db.products.get(arroz.id))?.quantity).toBe(8);

    // 2. Mixed payment: 500 MT cash + 300 MT M-Pesa (total 800 MT)
    // 1 Arroz (80) + 4 Óleo (600) -> 680 MT, paid 500 cash + 180 M-Pesa
    const sale2 = await createSale(owner, {
      idempotencyKey: generateUUID(),
      items: [
        {productId: arroz.id, quantity: 1},
        {productId: oleo.id, quantity: 4},
      ],
      discountCents: 0,
      paymentMethod: PaymentMethod.MISTO,
      payments: [
        {method: PaymentMethod.DINHEIRO, tenderedCents: 50000},
        {method: PaymentMethod.MPESA, tenderedCents: 18000},
      ],
    });
    expect(sale2.sale.totalCents).toBe(68000);
    expect((await db.products.get(oleo.id))?.quantity).toBe(1);

    // 3. Insufficient stock rejected
    await expect(
      createSale(owner, {
        idempotencyKey: generateUUID(),
        items: [{productId: oleo.id, quantity: 3}],
        discountCents: 0,
        paymentMethod: PaymentMethod.DINHEIRO,
        payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 45000}],
      })
    ).rejects.toThrow();

    // 4. Credit / Fiado + partial payment (1000 MT debt, 300 MT payment => 700 MT balance)
    const customer = await createCustomer(owner, {
      name: 'João Mucavel',
      phone: '841112233',
      creditLimitCents: 200000,
    });
    const sale3 = await createSale(owner, {
      idempotencyKey: generateUUID(),
      items: [{productId: arroz.id, quantity: 5}], // 400 MT
      discountCents: 0,
      paymentMethod: PaymentMethod.CREDITO,
      payments: [],
      customerId: customer.id,
    });
    expect(sale3.creditTransaction?.balanceCents).toBe(40000);

    await payCreditTransaction(owner, {
      creditTransactionId: sale3.creditTransaction!.id,
      amountCents: 15000,
      method: PaymentMethod.MPESA,
    });
    const updatedCustomer = await db.customers.get(customer.id);
    expect(updatedCustomer?.currentDebtCents).toBe(25000);

    // Verify cash drawer expected balance: 500 + 160 + 500 = 1160 MT
    const cashSummary = await computeCashSessionSummary(cash.id);
    expect(cashSummary.expectedClosingCents).toBe(116000);

    // Void sale restores stock
    await voidSale(owner, sale2.sale.id, 'Teste de anulação');
    const voided = await db.sales.get(sale2.sale.id);
    expect(voided?.status).toBe(SaleStatus.ANULADA);
    expect((await db.products.get(oleo.id))?.quantity).toBe(5);
  });

  it('preserva custo histórico nos relatórios de lucro após nova compra com preço diferente e restaura backup com segurança', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '4455');
    const cats = await db.categories.toArray();
    await openCashSession(owner, {openingFloatCents: 0});

    const prod = await createProduct(owner, {
      name: 'Açúcar 1 kg',
      internalCode: 'AC-01',
      categoryId: cats[0].id,
      unit: ProductUnit.KG,
      costPriceCents: 7000, // 70 MT
      salePriceCents: 9000, // 90 MT
      quantity: 10,
      minStock: 2,
    });

    // Sell 2 units when cost was 70 MT (profit = 2 * (90 - 70) = 40 MT)
    await createSale(owner, {
      idempotencyKey: generateUUID(),
      items: [{productId: prod.id, quantity: 2}],
      discountCents: 0,
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 18000}],
    });

    // Purchase more at a higher cost (85 MT)
    const supplier = await createSupplier(owner, {name: 'Distribuidora Sul'});
    await createPurchase(owner, {
      supplierId: supplier.id,
      date: toIsoDateOnly(),
      items: [{productId: prod.id, quantity: 10, unitCostCents: 8500}],
      discountCents: 0,
      paidCents: 85000,
      paymentMethod: PaymentMethod.MPESA,
    });

    // Report must STILL compute historical cost of the previous sale as 2 * 70 = 140 MT!
    const report = await generateFinancialReport(owner, {
      startDate: toIsoDateOnly(),
      endDate: toIsoDateOnly(),
    });
    expect(report.profitSummary.historicalCostCents).toBe(14000);
    expect(report.profitSummary.grossProfitCents).toBe(4000);

    // Adjust stock loss
    await adjustStock(owner, {
      productId: prod.id,
      type: StockMovementType.DANIFICADO,
      quantity: 1,
      reason: 'Saco rasgado',
    });
    expect((await db.products.get(prod.id))?.quantity).toBe(17);

    // Backup & Restore roundtrip
    const payload = await buildBackupPayload();
    const rawJson = JSON.stringify(payload);
    const validated = validateBackupJson(rawJson);

    // Wipe products then restore
    await db.products.clear();
    expect(await db.products.count()).toBe(0);

    await restoreFromBackupEnvelope(owner, validated.envelope);
    expect(await db.products.count()).toBe(1);
    expect((await db.products.get(prod.id))?.quantity).toBe(17);
  });

  it('FASE 1 — exige PIN da Proprietária e motivo no serviço de venda, bloqueia força bruta e regista auditoria', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '7788');
    const seller = await createUserAccount(owner, {
      name: 'Berta',
      role: UserRole.VENDEDOR,
      pin: '1010',
    });
    const cats = await db.categories.toArray();
    await openCashSession(owner, {openingFloatCents: 10000});

    const pao = await createProduct(owner, {
      name: 'Pão Integral',
      internalCode: 'PAO-01',
      categoryId: cats[0].id,
      unit: ProductUnit.UNIDADE,
      costPriceCents: 1000,
      salePriceCents: 2000,
      quantity: 20,
      minStock: 2,
    });

    // 1. Seller cannot apply discount without owner PIN or reason
    await expect(
      createSale(seller, {
        idempotencyKey: generateUUID(),
        items: [{productId: pao.id, quantity: 2}], // 40 MT
        discountCents: 500,
        paymentMethod: PaymentMethod.DINHEIRO,
        payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 3500}],
      })
    ).rejects.toThrow();

    // 2. Seller with reason but wrong PIN is rejected
    await expect(
      createSale(seller, {
        idempotencyKey: generateUUID(),
        items: [{productId: pao.id, quantity: 2}],
        discountCents: 500,
        discountReason: 'Cliente habitual',
        discountAuthorizationPin: '0000',
        paymentMethod: PaymentMethod.DINHEIRO,
        payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 3500}],
      })
    ).rejects.toThrow();

    // 3. Seller with valid owner PIN + reason succeeds and records audit trail
    const authorizedSale = await createSale(seller, {
      idempotencyKey: generateUUID(),
      items: [{productId: pao.id, quantity: 2}],
      discountCents: 500,
      discountReason: 'Cliente habitual',
      discountAuthorizationPin: '7788',
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 3500}],
    });

    expect(authorizedSale.sale.totalCents).toBe(3500);
    expect(authorizedSale.sale.discountAuthorizedById).toBe(owner.id);
    expect(authorizedSale.sale.discountAuthorizedByName).toBe(owner.name);
    expect(authorizedSale.sale.discountReason).toBe('Cliente habitual');
    expect(authorizedSale.sale.discountAuthorizedAt).toBeTruthy();

    const auditDiscount = await db.auditLogs
      .where('action')
      .equals('DESCONTO_AUTORIZADO')
      .first();
    expect(auditDiscount).toBeTruthy();

    // 4. Brute-force 5 wrong attempts on owner authorization triggers lockout
    for (let i = 0; i < 4; i++) {
      const attempt = await authorizeOwnerActionByPin('9999', {
        actorId: seller.id,
        actorName: seller.name,
        actionLabel: 'Teste força bruta',
      });
      expect(attempt.success).toBe(false);
    }
    const fifth = await authorizeOwnerActionByPin('9999', {
      actorId: seller.id,
      actorName: seller.name,
      actionLabel: 'Teste força bruta',
    });
    expect(fifth.success).toBe(false);
    expect(fifth.lockedRemainingSeconds).toBeGreaterThan(0);

    // Even valid PIN is blocked during lockout
    const blockedValid = await authorizeOwnerActionByPin('7788');
    expect(blockedValid.success).toBe(false);
    expect(blockedValid.lockedRemainingSeconds).toBeGreaterThan(0);
  });

  it('FASE 1 — encripta backups com AES-GCM, valida checksum SHA-256 e cria backup automático no fecho de caixa', async () => {
    const owner = await setupInitialOwner('Rosa Tembe', '5566');
    const session = await openCashSession(owner, {openingFloatCents: 25000});

    // Closing cash creates automatic FECHO_CAIXA backup
    await closeCashSession(owner, {
      cashSessionId: session.id,
      countedClosingCents: 25000,
    });
    const cashCloseBackup = await db.backups
      .where('type')
      .equals('FECHO_CAIXA')
      .first();
    expect(cashCloseBackup).toBeTruthy();
    expect(cashCloseBackup?.checksumSha256).toBeTruthy();

    // Tampered unencrypted backup fails checksum verification
    const plainPayload = await buildBackupPayload();
    plainPayload.tables.users[0].name = 'Adulterado';
    await expect(
      validateBackupFileContent(JSON.stringify(plainPayload))
    ).rejects.toThrow(/checksum|integridade/i);

    // Encrypted backup roundtrip
    const encrypted = await createEncryptedBackupJson(owner, 'SegredoForte2026');
    await expect(validateBackupFileContent(encrypted.json)).rejects.toThrow(
      /BACKUP_PASSWORD_REQUIRED/
    );
    await expect(
      validateBackupFileContent(encrypted.json, 'SenhaErrada')
    ).rejects.toThrow();

    const decrypted = await validateBackupFileContent(
      encrypted.json,
      'SegredoForte2026'
    );
    expect(decrypted.preview.encrypted).toBe(true);
    expect(decrypted.preview.checksumVerified).toBe(true);
    expect(decrypted.envelope.tables.users[0].name).toBe('Rosa Tembe');
  });

  it('FASE 2 — migra base V1 para V2 sem perda de dados e cria perfil padrão MERC_0001', async () => {
    const tempName = `test_v1_mig_${Date.now()}`;
    const v1Db = new Dexie(tempName);
    v1Db.version(1).stores({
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

    try {
      await v1Db.open();
      const now = new Date().toISOString();
      await v1Db.table('settings').put({
        id: 'default',
        storeName: 'Mercearia Vitória V1',
        address: 'Beira, Sofala',
        phone: '849998877',
        nuit: '400999888',
        receiptFooterMessage: 'Obrigado!',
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
        customUnits: [ProductUnit.UNIDADE],
        demoInstalled: false,
        syncStatus: 'LOCAL',
        createdAt: now,
        updatedAt: now,
      });
      await v1Db.table('users').put({
        id: 'u-v1',
        name: 'Fátima V1',
        role: UserRole.PROPRIETARIA,
        pinHash: 'hash',
        pinSalt: 'salt',
        active: true,
        failedAttempts: 0,
        lockedUntil: null,
        permissions: {
          canApplyDiscount: true,
          canOpenCash: true,
          canCreateCustomerOnSale: true,
          canViewOwnSales: true,
        },
        syncStatus: 'LOCAL',
        createdAt: now,
        updatedAt: now,
      });
      await v1Db.table('categories').put({
        id: 'cat-v1',
        name: 'Cereais',
        active: true,
        syncStatus: 'LOCAL',
        createdAt: now,
        updatedAt: now,
      });
      await v1Db.table('products').put({
        id: 'prod-v1',
        name: 'Milho Branco V1',
        internalCode: 'MIL-01',
        barcode: '',
        categoryId: 'cat-v1',
        description: '',
        unit: ProductUnit.KG,
        costPriceCents: 3000,
        salePriceCents: 4500,
        quantity: 25,
        minStock: 5,
        location: '',
        active: true,
        favorite: false,
        syncStatus: 'LOCAL',
        createdAt: now,
        updatedAt: now,
      });
      v1Db.close();

      const upgraded = new MerceariaDB(tempName);
      await upgraded.open();

      const profile = await upgraded.tenantProfiles.get(DEFAULT_TENANT_ID);
      expect(profile).toBeTruthy();
      expect(profile?.commercialName).toBe('Mercearia Vitória V1');

      const settings = await upgraded.settings.get('default');
      expect(settings?.tenantId).toBe(DEFAULT_TENANT_ID);
      expect(settings?.storeName).toBe('Mercearia Vitória V1');

      const migratedUser = await upgraded.users.get('u-v1');
      expect(migratedUser?.tenantId).toBe(DEFAULT_TENANT_ID);

      const migratedProduct = await upgraded.products.get('prod-v1');
      expect(migratedProduct?.tenantId).toBe(DEFAULT_TENANT_ID);
      expect(migratedProduct?.quantity).toBe(25);

      upgraded.close();
    } finally {
      await Dexie.delete(tempName);
    }
  });

  it('FASE 2 — garante isolamento total multiempresa entre MERC_0001 e MERC_0002', async () => {
    setActiveTenantId(DEFAULT_TENANT_ID);
    const owner1 = await setupInitialOwner('Rosa Matriz', '1111', DEFAULT_TENANT_ID);
    await updateTenantBranding(owner1, DEFAULT_TENANT_ID, {
      commercialName: 'Mercearia Matriz',
      primaryColor: '#0369a1',
    });

    const tenant2 = await createLocalTenant({
      commercialName: 'Mercearia Filial Sul',
      ownerName: 'Paulo Filial',
      ownerPin: '2222',
      primaryColor: '#b45309',
    });
    const owner2 = tenant2.owner;

    const cats1 = (await db.categories.toArray()).filter(
      (c) => c.tenantId === DEFAULT_TENANT_ID
    );
    const cats2 = (await db.categories.toArray()).filter(
      (c) => c.tenantId === tenant2.tenant.id
    );

    const cash1 = await openCashSession(owner1, {openingFloatCents: 10000});
    const cash2 = await openCashSession(owner2, {openingFloatCents: 20000});
    expect((await getOpenCashSession(DEFAULT_TENANT_ID))?.id).toBe(cash1.id);
    expect((await getOpenCashSession(tenant2.tenant.id))?.id).toBe(cash2.id);

    const prod1 = await createProduct(owner1, {
      name: 'Produto Empresa 1',
      internalCode: 'E1-01',
      categoryId: cats1[0].id,
      unit: ProductUnit.UNIDADE,
      costPriceCents: 5000,
      salePriceCents: 7000,
      quantity: 2,
      minStock: 5, // triggers low stock alert only in tenant 1
    });
    const prod2 = await createProduct(owner2, {
      name: 'Produto Empresa 2',
      internalCode: 'E2-01',
      categoryId: cats2[0].id,
      unit: ProductUnit.UNIDADE,
      costPriceCents: 4000,
      salePriceCents: 6000,
      quantity: 15,
      minStock: 2,
    });

    await createSale(owner1, {
      idempotencyKey: generateUUID(),
      items: [{productId: prod1.id, quantity: 1}],
      discountCents: 0,
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 7000}],
    });
    await createSale(owner2, {
      idempotencyKey: generateUUID(),
      items: [{productId: prod2.id, quantity: 2}],
      discountCents: 0,
      paymentMethod: PaymentMethod.DINHEIRO,
      payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 12000}],
    });

    // Users isolation
    const users1 = await getActiveUsers(DEFAULT_TENANT_ID);
    const users2 = await getActiveUsers(tenant2.tenant.id);
    expect(users1.map((u) => u.name)).toEqual(['Rosa Matriz']);
    expect(users2.map((u) => u.name)).toEqual(['Paulo Filial']);

    // Stock alerts isolation
    const alerts1 = await getStockAlerts(30, DEFAULT_TENANT_ID);
    const alerts2 = await getStockAlerts(30, tenant2.tenant.id);
    expect(alerts1.lowStock.map((p) => p.name)).toContain('Produto Empresa 1');
    expect(alerts2.lowStock).toHaveLength(0);

    // Financial reports isolation
    const today = toIsoDateOnly();
    const rep1 = await generateFinancialReport(owner1, {startDate: today, endDate: today});
    const rep2 = await generateFinancialReport(owner2, {startDate: today, endDate: today});
    expect(rep1.salesSummary.totalSalesCents).toBe(7000);
    expect(rep2.salesSummary.totalSalesCents).toBe(12000);

    // Cross-tenant product reference rejected
    await expect(
      createSale(owner1, {
        idempotencyKey: generateUUID(),
        items: [{productId: prod2.id, quantity: 1}],
        discountCents: 0,
        paymentMethod: PaymentMethod.DINHEIRO,
        payments: [{method: PaymentMethod.DINHEIRO, tenderedCents: 6000}],
      })
    ).rejects.toThrow();
  });

  it('FASE 2 — protege backups contra restauro cruzado entre empresas sem autorização e preserva dados de outros tenants', async () => {
    setActiveTenantId(DEFAULT_TENANT_ID);
    const owner1 = await setupInitialOwner('Dona Matriz', '3333', DEFAULT_TENANT_ID);
    const tenant2 = await createLocalTenant({
      commercialName: 'Loja Norte',
      ownerName: 'Dona Norte',
      ownerPin: '4444',
    });
    const owner2 = tenant2.owner;

    const cats1 = (await db.categories.toArray()).filter(
      (c) => c.tenantId === DEFAULT_TENANT_ID
    );
    const cats2 = (await db.categories.toArray()).filter(
      (c) => c.tenantId === tenant2.tenant.id
    );

    const p1 = await createProduct(owner1, {
      name: 'Arroz Matriz',
      internalCode: 'MAT-01',
      categoryId: cats1[0].id,
      unit: ProductUnit.KG,
      costPriceCents: 5000,
      salePriceCents: 7500,
      quantity: 12,
      minStock: 2,
    });
    const p2 = await createProduct(owner2, {
      name: 'Feijão Norte',
      internalCode: 'NOR-01',
      categoryId: cats2[0].id,
      unit: ProductUnit.KG,
      costPriceCents: 8000,
      salePriceCents: 11000,
      quantity: 20,
      minStock: 2,
    });

    const payload1 = await buildBackupPayload(DEFAULT_TENANT_ID);
    const payload2 = await buildBackupPayload(tenant2.tenant.id);
    expect(payload1.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(payload1.tables.products.map((p) => p.id)).toEqual([p1.id]);
    expect(payload2.tables.products.map((p) => p.id)).toEqual([p2.id]);

    // Unauthorised cross-tenant restore blocked
    await expect(
      restoreFromBackupEnvelope(owner2, validateBackupJson(JSON.stringify(payload1)).envelope)
    ).rejects.toThrow(/empresa/i);

    // Same-tenant restore of MERC_0002 preserves MERC_0001 untouched
    await db.products.delete(p2.id);
    expect(await db.products.get(p2.id)).toBeUndefined();

    await restoreFromBackupEnvelope(
      owner2,
      validateBackupJson(JSON.stringify(payload2)).envelope
    );
    expect((await db.products.get(p2.id))?.name).toBe('Feijão Norte');
    expect((await db.products.get(p1.id))?.name).toBe('Arroz Matriz');

    // Authorised cross-tenant restore succeeds without overwriting MERC_0001 original rows
    await restoreFromBackupEnvelope(
      owner2,
      validateBackupJson(JSON.stringify(payload1)).envelope,
      {
        allowCrossTenant: true,
        crossTenantAuthorizationPin: '4444',
      }
    );
    expect((await db.products.get(p1.id))?.tenantId).toBe(DEFAULT_TENANT_ID);
    const tenant2Products = (await db.products.toArray()).filter(
      (p) => p.tenantId === tenant2.tenant.id
    );
    expect(tenant2Products.some((p) => p.name === 'Arroz Matriz')).toBe(true);
  });
});
