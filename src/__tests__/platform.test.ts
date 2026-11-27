import 'fake-indexeddb/auto';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import type {AddressInfo} from 'node:net';
import * as OTPAuth from 'otpauth';
import {db, DEFAULT_TENANT_ID} from '../database/db';
import {createApiApp} from '../server/app';
import {setupInitialOwner} from '../services/authentication.service';
import {
  buildBackupZipBlob,
  runScheduledBackupCheck,
  validateUploadedBackupBuffer,
} from '../services/backup.service';
import {openCashSession} from '../services/cash.service';
import {evaluateLicense} from '../services/license.service';
import {applyReleaseUpdate, rollbackReleaseUpdate} from '../services/release.service';
import {createProduct} from '../services/stock.service';
import {
  applyRemoteOperationsLocally,
  registerDeviceWithServer,
  runIncrementalSync,
} from '../services/sync.service';
import {createLocalTenant, ensureTenantSetup, setActiveTenantId} from '../services/tenant.service';
import {
  CreditStatus,
  PaymentMethod,
  ProductUnit,
  StockMovementType,
  SyncStatus,
} from '../types/enums';
import {generateUUID} from '../utils/identifiers';

async function resetIndexedDb() {
  await Promise.all(db.tables.map((t) => t.clear()));
  setActiveTenantId(DEFAULT_TENANT_ID);
  await ensureTenantSetup(DEFAULT_TENANT_ID);
}

describe('MERCEARIA POS Platform — Fases 3 a 8 (Supabase Backend, Sync, ZIP, TOTP, Licenças & Canais)', () => {
  let server: ReturnType<ReturnType<typeof createApiApp>['listen']>;
  let baseUrl = '';

  const apiFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' && input.startsWith('/') ? `${baseUrl}${input}` : input;
    return fetch(url, init);
  };

  beforeAll(async () => {
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(async () => {
    await resetIndexedDb();
  });

  it('FASE 3 & 4 — regista dispositivos, sincroniza incrementalmente entre servidor e Dexie e aplica políticas A, B, C e D', async () => {
    const owner = await setupInitialOwner('Helena Sync', '1234', DEFAULT_TENANT_ID);
    await openCashSession(owner, {openingFloatCents: 10000});

    const cat = (await db.categories.toArray())[0];
    const prod = await createProduct(owner, {
      name: 'Óleo Alimentar 1L',
      internalCode: 'OLEO-1',
      categoryId: cat.id,
      unit: ProductUnit.LITRO,
      costPriceCents: 11000,
      salePriceCents: 14500,
      quantity: 20,
      minStock: 4,
    });

    const devConfig = await registerDeviceWithServer(
      DEFAULT_TENANT_ID,
      'Caixa 01',
      'Mercearia Teste Sync',
      apiFetch
    );
    expect(devConfig.deviceToken).toBeTruthy();

    const syncRes = await runIncrementalSync(DEFAULT_TENANT_ID, apiFetch);
    expect(syncRes.pushed).toBeGreaterThan(0);

    // Confirm local records switched from LOCAL to SINCRONIZADO
    const syncedProd = await db.products.get(prod.id);
    expect(syncedProd?.syncStatus).toBe(SyncStatus.SINCRONIZADO);

    // Apply remote operations from another virtual device:
    // Policy B (stock delta -3) + Policy C (newer product name) + Policy D (credit balance)
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 5000).toISOString();
    const custId = generateUUID();

    await applyRemoteOperationsLocally(DEFAULT_TENANT_ID, [
      {
        seq: 500,
        tenantId: DEFAULT_TENANT_ID,
        deviceId: 'dev-other',
        operationId: 'op-move-1',
        entity: 'stockMovements',
        entityId: generateUUID(),
        action: 'DELTA',
        resolution: 'DELTA_MERGED',
        clientTimestamp: later,
        serverTimestamp: later,
        payload: {
          id: 'sm-remote-1',
          tenantId: DEFAULT_TENANT_ID,
          productId: prod.id,
          productName: prod.name,
          type: StockMovementType.VENDA,
          quantityDelta: -3,
          previousStock: 20,
          newStock: 17,
          reason: 'Venda Caixa 02',
          userId: owner.id,
          userName: owner.name,
          createdAt: later,
          updatedAt: later,
        },
      },
      {
        seq: 501,
        tenantId: DEFAULT_TENANT_ID,
        deviceId: 'dev-other',
        operationId: 'op-prod-lww',
        entity: 'products',
        entityId: prod.id,
        action: 'UPSERT',
        resolution: 'LWW_MERGED',
        clientTimestamp: later,
        serverTimestamp: later,
        payload: {
          ...syncedProd,
          name: 'Óleo Alimentar Premium 1L',
          quantity: 999, // Must NOT overwrite Policy B stock quantity
          updatedAt: later,
        },
      },
      {
        seq: 502,
        tenantId: DEFAULT_TENANT_ID,
        deviceId: 'dev-other',
        operationId: 'op-cust-1',
        entity: 'customers',
        entityId: custId,
        action: 'UPSERT',
        resolution: 'APPLIED',
        clientTimestamp: now,
        serverTimestamp: now,
        payload: {
          id: custId,
          tenantId: DEFAULT_TENANT_ID,
          name: 'Cliente Fiado Remoto',
          phone: '840000111',
          address: 'Maputo',
          notes: '',
          creditLimitCents: 100000,
          currentDebtCents: 0,
          active: true,
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        seq: 503,
        tenantId: DEFAULT_TENANT_ID,
        deviceId: 'dev-other',
        operationId: 'op-credit-1',
        entity: 'creditTransactions',
        entityId: generateUUID(),
        action: 'UPSERT',
        resolution: 'APPLIED',
        clientTimestamp: later,
        serverTimestamp: later,
        payload: {
          id: 'ct-remote-1',
          tenantId: DEFAULT_TENANT_ID,
          customerId: custId,
          customerName: 'Cliente Fiado Remoto',
          saleId: generateUUID(),
          saleNumber: 'VD-REM-01',
          initialAmountCents: 35000,
          paidAmountCents: 10000,
          balanceCents: 25000,
          status: CreditStatus.PARCIAL,
          createdAt: later,
          updatedAt: later,
        },
      },
    ]);

    const afterProd = await db.products.get(prod.id);
    expect(afterProd?.quantity).toBe(17); // 20 - 3 via Policy B, NOT 999
    expect(afterProd?.name).toBe('Óleo Alimentar Premium 1L'); // LWW Policy C applied

    const afterCustomer = await db.customers.get(custId);
    expect(afterCustomer?.currentDebtCents).toBe(25000); // Policy D recalculated debt
  });

  it('FASE 5 — exporta e valida backup ZIP encriptado (AES-256 + SHA-256) e executa agenda diária 21:00', async () => {
    const owner = await setupInitialOwner('Amélia Zip', '9988', DEFAULT_TENANT_ID);

    const {blob, filename} = await buildBackupZipBlob(owner, 'ChaveZip2026!');
    expect(filename.endsWith('.zip')).toBe(true);
    const buffer = await blob.arrayBuffer();

    await expect(validateUploadedBackupBuffer(filename, buffer)).rejects.toThrow(
      /BACKUP_PASSWORD_REQUIRED/
    );

    const validated = await validateUploadedBackupBuffer(
      filename,
      buffer,
      'ChaveZip2026!'
    );
    expect(validated.preview.encrypted).toBe(true);
    expect(validated.preview.checksumVerified).toBe(true);
    expect(validated.envelope.tenantId).toBe(DEFAULT_TENANT_ID);

    // Scheduled 21:00 daily backup trigger
    const atNinePm = new Date();
    atNinePm.setHours(21, 15, 0, 0);
    // Ensure not Sunday so weekly doesn't preempt daily
    if (atNinePm.getDay() === 0) {
      atNinePm.setDate(atNinePm.getDate() + 1);
    }
    const sched = await runScheduledBackupCheck(DEFAULT_TENANT_ID, owner, atNinePm);
    expect(sched.createdType).toBe('DIARIO');
  });

  it('FASE 6, 7 & 8 — consola Super Admin com TOTP 2FA, sessões de suporte aprovadas, canais com backup prévio e período de tolerância offline', async () => {
    const owner = await setupInitialOwner('Dona Clara', '7744', DEFAULT_TENANT_ID);

    // 1. Claim admin passcode and login
    const claimRes = await apiFetch('/api/admin/claim', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({passcode: 'AdminSegredo2026!'}),
    });
    expect(claimRes.ok).toBe(true);
    const {token: initialToken} = (await claimRes.json()) as {token: string};

    // 2. Enroll & verify TOTP 2FA
    const setupRes = await apiFetch('/api/admin/totp/setup', {
      method: 'POST',
      headers: {Authorization: `Bearer ${initialToken}`},
    });
    const {secretBase32} = (await setupRes.json()) as {secretBase32: string};
    const totp = new OTPAuth.TOTP({
      issuer: 'MERCEARIA POS',
      label: 'SuperAdmin@MerceariaPOS',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
    const code = totp.generate();
    const verifyRes = await apiFetch('/api/admin/totp/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${initialToken}`,
      },
      body: JSON.stringify({code}),
    });
    expect(verifyRes.ok).toBe(true);

    // Login without TOTP fails once enabled; login with TOTP succeeds
    const failLogin = await apiFetch('/api/admin/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({passcode: 'AdminSegredo2026!'}),
    });
    expect(failLogin.status).toBe(403);

    const okLogin = await apiFetch('/api/admin/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        passcode: 'AdminSegredo2026!',
        totpCode: totp.generate(),
      }),
    });
    expect(okLogin.ok).toBe(true);
    const {token: adminToken} = (await okLogin.json()) as {token: string};

    // 3. Request support session -> Owner approves -> Owner revokes
    const supReq = await apiFetch('/api/admin/support-sessions/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        tenantId: DEFAULT_TENANT_ID,
        requestedBy: 'Suporte',
        reason: 'Diagnóstico de sincronização',
        scope: 'READ_DIAGNOSTICS',
        durationMinutes: 30,
      }),
    });
    const {session} = (await supReq.json()) as {session: {id: string; status: string}};
    expect(session.status).toBe('PENDING');

    const appRes = await apiFetch(`/api/support-sessions/${session.id}/approve`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        approvedByUserId: owner.id,
        approvedByName: owner.name,
      }),
    });
    const approvedData = (await appRes.json()) as {session: {status: string}};
    expect(approvedData.session.status).toBe('APPROVED');

    const revRes = await apiFetch(`/api/support-sessions/${session.id}/revoke`, {
      method: 'POST',
    });
    const revokedData = (await revRes.json()) as {session: {status: string}};
    expect(revokedData.session.status).toBe('REVOKED');

    // 4. Release update creates PRE_ACTUALIZACAO backup + supports rollback
    const nextRelease = await applyReleaseUpdate(owner, DEFAULT_TENANT_ID, '3.1.0', 'PILOT');
    expect(nextRelease.currentVersion).toBe('3.1.0');
    const preUpdateBackup = await db.backups
      .where('type')
      .equals('PRE_ACTUALIZACAO')
      .first();
    expect(preUpdateBackup).toBeTruthy();

    const rolled = await rollbackReleaseUpdate(owner, DEFAULT_TENANT_ID);
    expect(rolled.currentVersion).toBe('3.0.0');

    // 5. License offline grace period keeps POS operational when offline
    const expiredYesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const verifiedTwoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
    const evalGrace = evaluateLicense({
      id: DEFAULT_TENANT_ID,
      tenantId: DEFAULT_TENANT_ID,
      plan: 'PRO',
      status: 'EXPIRED',
      maxDevices: 3,
      maxUsers: 10,
      offlineGraceDays: 14,
      issuedAt: verifiedTwoDaysAgo,
      expiresAt: expiredYesterday,
      lastVerifiedAt: verifiedTwoDaysAgo,
      signature: 'sig',
      updatedAt: verifiedTwoDaysAgo,
    });
    expect(evalGrace.inOfflineGrace).toBe(true);
    expect(evalGrace.operationalAllowed).toBe(true);
    expect(evalGrace.graceDaysRemaining).toBe(12);
  });
});
