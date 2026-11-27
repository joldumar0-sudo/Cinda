import express, {type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {issueAdminSessionToken, verifyAdminSessionToken} from './crypto.ts';
import {centralStore} from './store.ts';
import {isSupabaseConfigured} from './supabase.ts';

interface DeviceAuthedRequest extends Request {
  device?: {
    id: string;
    tenantId: string;
    deviceName: string;
  };
}

interface AdminAuthedRequest extends Request {
  admin?: {
    mfaVerified: boolean;
  };
}

async function requireDeviceAuth(
  req: DeviceAuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const tenantId = String(req.headers['x-tenant-id'] || req.query.tenantId || '').trim();
  const deviceToken = String(req.headers['x-device-token'] || '').trim();
  if (!tenantId || !deviceToken) {
    res.status(401).json({error: 'Credenciais do dispositivo em falta.'});
    return;
  }
  const dev = await centralStore.verifyDeviceToken(tenantId, deviceToken);
  if (!dev) {
    res.status(401).json({error: 'Dispositivo não autorizado ou revogado.'});
    return;
  }
  req.device = {id: dev.id, tenantId: dev.tenantId, deviceName: dev.deviceName};
  next();
}

function requireAdminAuth(
  req: AdminAuthedRequest,
  res: Response,
  next: NextFunction
): void {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    res.status(401).json({error: 'Autenticação de Super Admin necessária.'});
    return;
  }
  const claims = verifyAdminSessionToken(auth.slice(7).trim());
  if (!claims) {
    res.status(401).json({error: 'Sessão de Super Admin expirada ou inválida.'});
    return;
  }
  req.admin = {mfaVerified: claims.mfaVerified};
  next();
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({limit: '15mb'}));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: 'MERCEARIA_POS',
      version: '3.0.0',
      supabaseConfigured: isSupabaseConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  // --------------------------------------------------------------------------
  // Admin Auth & TOTP MFA
  // --------------------------------------------------------------------------
  app.get('/api/admin/bootstrap-status', async (_req, res) => {
    try {
      const status = await centralStore.getAdminBootstrapStatus();
      res.json(status);
    } catch {
      res.status(500).json({error: 'Erro ao consultar estado da consola.'});
    }
  });

  app.post('/api/admin/claim', async (req, res) => {
    const schema = z.object({passcode: z.string().min(8).max(128)});
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Indique um código com pelo menos 8 caracteres.'});
      return;
    }
    try {
      await centralStore.claimAdminPasscode(parsed.data.passcode);
      const token = issueAdminSessionToken(false);
      res.json({token, mfaVerified: false});
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Não foi possível activar o acesso.';
      res.status(400).json({error: message});
    }
  });

  app.post('/api/admin/login', async (req, res) => {
    const schema = z.object({
      passcode: z.string().min(1),
      totpCode: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de autenticação inválidos.'});
      return;
    }
    const result = await centralStore.verifyAdminLogin(
      parsed.data.passcode,
      parsed.data.totpCode
    );
    if (!result.ok) {
      res.status(result.mfaRequired ? 403 : 401).json({
        error: result.reason || (result.mfaRequired ? 'Código 2FA obrigatório.' : 'Acesso negado.'),
        mfaRequired: result.mfaRequired,
      });
      return;
    }
    const token = issueAdminSessionToken(result.mfaVerified);
    res.json({
      token,
      mfaRequired: result.mfaRequired,
      mfaVerified: result.mfaVerified,
    });
  });

  app.post('/api/admin/totp/setup', requireAdminAuth, async (_req, res) => {
    try {
      const setup = await centralStore.initTotpSetup();
      res.json(setup);
    } catch {
      res.status(500).json({error: 'Não foi possível gerar chave TOTP.'});
    }
  });

  app.post('/api/admin/totp/verify', requireAdminAuth, async (req, res) => {
    const schema = z.object({code: z.string().regex(/^\d{6}$/)});
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Introduza o código TOTP de 6 dígitos.'});
      return;
    }
    const ok = await centralStore.confirmTotpEnrollment(parsed.data.code);
    if (!ok) {
      res.status(400).json({error: 'Código TOTP inválido. Tente novamente.'});
      return;
    }
    const token = issueAdminSessionToken(true);
    res.json({totpEnabled: true, token});
  });

  // --------------------------------------------------------------------------
  // Devices Registration & Lifecycle
  // --------------------------------------------------------------------------
  app.post('/api/devices/register', async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2).max(64),
      deviceName: z.string().min(2).max(80),
      deviceFingerprint: z.string().min(4).max(160),
      platform: z.string().max(40).optional(),
      appVersion: z.string().max(32).optional(),
      commercialName: z.string().max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de registo do dispositivo inválidos.'});
      return;
    }
    try {
      if (parsed.data.commercialName) {
        await centralStore.ensureTenantExists(parsed.data.tenantId, {
          commercialName: parsed.data.commercialName,
        });
      }
      const reg = await centralStore.registerDevice(parsed.data);
      const license = await centralStore.getLicense(parsed.data.tenantId);
      res.json({device: reg.device, deviceToken: reg.deviceToken, license});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro ao registar dispositivo.';
      res.status(403).json({error: msg});
    }
  });

  app.get('/api/devices', async (req, res) => {
    const tenantId = String(req.query.tenantId || '').trim();
    if (!tenantId) {
      res.status(400).json({error: 'tenantId é obrigatório.'});
      return;
    }
    const devices = await centralStore.listDevices(tenantId);
    res.json({devices});
  });

  app.post('/api/devices/heartbeat', requireDeviceAuth, async (req: DeviceAuthedRequest, res) => {
    const devices = await centralStore.listDevices(req.device!.tenantId);
    const self = devices.find((d) => d.id === req.device!.id);
    const license = await centralStore.getLicense(req.device!.tenantId);
    res.json({ok: true, device: self, license});
  });

  app.post('/api/devices/:deviceId/revoke', async (req, res) => {
    const updated = await centralStore.setDeviceStatus(req.params.deviceId, 'REVOKED');
    if (!updated) {
      res.status(404).json({error: 'Dispositivo não encontrado.'});
      return;
    }
    res.json({device: updated});
  });

  app.post('/api/devices/:deviceId/activate', async (req, res) => {
    const updated = await centralStore.setDeviceStatus(req.params.deviceId, 'ACTIVE');
    if (!updated) {
      res.status(404).json({error: 'Dispositivo não encontrado.'});
      return;
    }
    res.json({device: updated});
  });

  // --------------------------------------------------------------------------
  // Incremental Sync (Push & Pull)
  // --------------------------------------------------------------------------
  app.post('/api/sync/push', requireDeviceAuth, async (req: DeviceAuthedRequest, res) => {
    const schema = z.object({
      operations: z
        .array(
          z.object({
            operationId: z.string().min(4).max(120),
            entity: z.string().min(2).max(60),
            entityId: z.string().min(1).max(120),
            action: z.enum(['UPSERT', 'DELETE', 'DELTA']),
            payload: z.record(z.string(), z.unknown()),
            clientTimestamp: z.string().min(10),
          })
        )
        .max(250),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Formato de lote de sincronização inválido.'});
      return;
    }

    try {
      const result = await centralStore.pushSyncOperations(
        req.device!.tenantId,
        req.device!.id,
        parsed.data.operations
      );
      res.json(result);
    } catch {
      res.status(500).json({error: 'Erro ao processar sincronização.'});
    }
  });

  app.get('/api/sync/pull', requireDeviceAuth, async (req: DeviceAuthedRequest, res) => {
    const since = Number.parseInt(String(req.query.since || '0'), 10) || 0;
    try {
      const result = await centralStore.pullSyncOperations(
        req.device!.tenantId,
        since,
        req.device!.id
      );
      res.json(result);
    } catch {
      res.status(500).json({error: 'Erro ao descarregar actualizações.'});
    }
  });

  // --------------------------------------------------------------------------
  // Cloud Backups & Email Alert Settings
  // --------------------------------------------------------------------------
  app.post('/api/backups/upload', requireDeviceAuth, async (req: DeviceAuthedRequest, res) => {
    const schema = z.object({
      id: z.string().min(4),
      type: z.string().min(2),
      sizeBytes: z.number().int().nonnegative(),
      summary: z.string(),
      encrypted: z.boolean().optional().default(false),
      checksumSha256: z.string().optional().nullable(),
      appVersion: z.string().optional().nullable(),
      payloadJson: z.string().min(2),
      createdAt: z.string(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados do backup inválidos.'});
      return;
    }

    const saved = await centralStore.saveCloudBackup({
      ...parsed.data,
      tenantId: req.device!.tenantId,
      deviceId: req.device!.id,
      status: 'CONCLUIDO',
    });
    res.json({backup: {...saved, payloadJson: undefined}});
  });

  app.get('/api/backups', async (req, res) => {
    const tenantId = String(req.query.tenantId || '').trim();
    if (!tenantId) {
      res.status(400).json({error: 'tenantId é obrigatório.'});
      return;
    }
    const backups = await centralStore.listCloudBackups(tenantId);
    res.json({backups});
  });

  app.get('/api/backups/:backupId/download', async (req, res) => {
    const tenantId = String(req.query.tenantId || '').trim();
    if (!tenantId) {
      res.status(400).json({error: 'tenantId é obrigatório.'});
      return;
    }
    const backup = await centralStore.getCloudBackupPayload(tenantId, req.params.backupId);
    if (!backup) {
      res.status(404).json({error: 'Backup não encontrado na nuvem.'});
      return;
    }
    res.json({backup});
  });

  app.get('/api/backups/settings', async (req, res) => {
    const tenantId = String(req.query.tenantId || '').trim();
    if (!tenantId) {
      res.status(400).json({error: 'tenantId é obrigatório.'});
      return;
    }
    const settings = await centralStore.getBackupSettings(tenantId);
    const alerts = centralStore.listBackupEmailAlerts(tenantId);
    res.json({settings, alerts});
  });

  app.put('/api/backups/settings', async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      incrementalMinutes: z.number().int().min(1).max(120),
      dailyTime: z.string().regex(/^\d{2}:\d{2}$/),
      weeklyDay: z.number().int().min(0).max(6),
      notifyEmail: z.string().max(160),
      alertOnFailure: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Configurações de backup inválidas.'});
      return;
    }
    const saved = await centralStore.saveBackupSettings({
      ...parsed.data,
      updatedAt: new Date().toISOString(),
    });
    res.json({settings: saved});
  });

  app.post('/api/backups/email-alert', async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      recipient: z.string().email(),
      subject: z.string().min(2).max(160),
      message: z.string().min(2).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Indique um endereço de email válido.'});
      return;
    }
    const log = await centralStore.dispatchBackupEmailAlert(parsed.data);
    res.json({alert: log});
  });

  // --------------------------------------------------------------------------
  // Licensing, Releases, Feature Flags & Support Sessions (Tenant-Scoped)
  // --------------------------------------------------------------------------
  app.get('/api/tenants/:tenantId/license', async (req, res) => {
    const license = await centralStore.getLicense(req.params.tenantId);
    res.json({license});
  });

  app.get('/api/releases/check', async (req, res) => {
    const tenantId = String(req.query.tenantId || 'MERC_0001').trim();
    const version = String(req.query.version || '2.0.0').trim();
    const schemaVersion = Number.parseInt(String(req.query.schema || '3'), 10) || 3;
    const result = await centralStore.checkReleaseForTenant(
      tenantId,
      version,
      schemaVersion
    );
    res.json(result);
  });

  app.get('/api/tenants/:tenantId/feature-flags', async (req, res) => {
    const flags = await centralStore.getEffectiveFeatureFlags(req.params.tenantId);
    res.json({flags});
  });

  app.get('/api/support-sessions', (req, res) => {
    const tenantId = req.query.tenantId ? String(req.query.tenantId).trim() : undefined;
    const sessions = centralStore.listSupportSessions(tenantId);
    res.json({sessions});
  });

  app.post('/api/support-sessions/:id/approve', async (req, res) => {
    const schema = z.object({
      approvedByUserId: z.string().min(1),
      approvedByName: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de aprovação inválidos.'});
      return;
    }
    try {
      const session = await centralStore.approveSupportSession(
        req.params.id,
        parsed.data.approvedByUserId,
        parsed.data.approvedByName
      );
      res.json({session});
    } catch (err: unknown) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Erro ao aprovar.'});
    }
  });

  app.post('/api/support-sessions/:id/revoke', async (req, res) => {
    try {
      const session = await centralStore.revokeSupportSession(req.params.id);
      res.json({session});
    } catch (err: unknown) {
      res.status(404).json({error: err instanceof Error ? err.message : 'Sessão não encontrada.'});
    }
  });

  // --------------------------------------------------------------------------
  // Super Admin Protected Routes
  // --------------------------------------------------------------------------
  app.get('/api/admin/overview', requireAdminAuth, async (_req, res) => {
    const overview = await centralStore.getAdminOverview();
    const channels = centralStore.listReleaseChannels();
    const releases = centralStore.listReleases();
    const supportSessions = centralStore.listSupportSessions();
    res.json({...overview, channels, releases, supportSessions});
  });

  app.post('/api/admin/tenants', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      code: z.string().min(3).max(40),
      commercialName: z.string().min(2).max(120),
      legalName: z.string().max(140).optional(),
      ownerName: z.string().max(100).optional(),
      phone: z.string().max(40).optional(),
      email: z.string().max(120).optional(),
      address: z.string().max(200).optional(),
      nuit: z.string().max(30).optional(),
      plan: z.enum(['BASIC', 'PRO', 'BUSINESS']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados da empresa inválidos.'});
      return;
    }
    const tenant = await centralStore.ensureTenantExists(parsed.data.code.trim(), {
      commercialName: parsed.data.commercialName,
      legalName: parsed.data.legalName,
      ownerName: parsed.data.ownerName,
      phone: parsed.data.phone,
      email: parsed.data.email,
      address: parsed.data.address,
      nuit: parsed.data.nuit,
    });
    if (parsed.data.plan) {
      const expires = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
      await centralStore.upsertLicense({
        tenantId: tenant.id,
        plan: parsed.data.plan,
        status: 'ACTIVE',
        expiresAt: expires,
      });
    }
    res.json({tenant});
  });

  app.patch('/api/admin/tenants/:tenantId', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      active: z.boolean().optional(),
      releaseChannelId: z.enum(['STABLE', 'PILOT', 'BETA', 'PINNED']).optional(),
      pinnedVersion: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Parâmetros inválidos.'});
      return;
    }
    const updated = await centralStore.ensureTenantExists(req.params.tenantId, parsed.data);
    res.json({tenant: updated});
  });

  app.post('/api/admin/licenses', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      plan: z.enum(['BASIC', 'PRO', 'BUSINESS']),
      status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED']),
      expiresAt: z.string().min(10),
      maxDevices: z.number().int().min(1).max(100).optional(),
      maxUsers: z.number().int().min(1).max(500).optional(),
      offlineGraceDays: z.number().int().min(1).max(90).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de licença inválidos.'});
      return;
    }
    const license = await centralStore.upsertLicense(parsed.data);
    res.json({license});
  });

  app.post('/api/admin/releases', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      version: z.string().min(3).max(40),
      channelId: z.enum(['STABLE', 'PILOT', 'BETA', 'PINNED']),
      minSchemaVersion: z.number().int().min(1).optional(),
      preUpdateBackupRequired: z.boolean().optional(),
      rollbackSupported: z.boolean().optional(),
      releaseNotes: z.string().min(2).max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados da versão inválidos.'});
      return;
    }
    const release = await centralStore.publishRelease(parsed.data);
    res.json({release});
  });

  app.post('/api/admin/tenants/:tenantId/channel', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      channelId: z.enum(['STABLE', 'PILOT', 'BETA', 'PINNED']),
      pinnedVersion: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Canal inválido.'});
      return;
    }
    const tenant = await centralStore.setTenantReleaseChannel(
      req.params.tenantId,
      parsed.data.channelId,
      parsed.data.pinnedVersion
    );
    res.json({tenant});
  });

  app.post('/api/admin/feature-flags', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      featureKey: z.string().min(2),
      enabled: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Parâmetros de funcionalidade inválidos.'});
      return;
    }
    const override = await centralStore.setFeatureOverride(
      parsed.data.tenantId,
      parsed.data.featureKey,
      parsed.data.enabled
    );
    res.json({override});
  });

  app.get('/api/admin/tenants/:tenantId/feature-flags', requireAdminAuth, async (req, res) => {
    const flags = await centralStore.getEffectiveFeatureFlags(req.params.tenantId);
    res.json({flags});
  });

  app.post('/api/admin/support-sessions/request', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      requestedBy: z.string().min(2).max(80),
      reason: z.string().min(3).max(300),
      scope: z.enum(['READ_DIAGNOSTICS', 'SYNC_REPAIR', 'BACKUP_RECOVERY']),
      durationMinutes: z.number().int().min(5).max(240),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Pedido de sessão de suporte inválido.'});
      return;
    }
    const session = await centralStore.requestSupportSession(parsed.data);
    res.json({session});
  });

  return app;
}
