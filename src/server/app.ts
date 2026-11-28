import express, {type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {issueAdminSessionToken, verifyAdminSessionToken} from './crypto.ts';
import {isSmtpConfigured} from './mailer.ts';
import {centralStore, normalizePlan} from './store.ts';
import {getSupabaseAdmin, isSupabaseConfigured} from './supabase.ts';

interface DeviceAuthedRequest extends Request {
  device?: {
    id: string;
    tenantId: string;
    deviceName: string;
  };
}

interface TenantAuthedRequest extends Request {
  tenantAuth?: {
    tenantId: string;
    via: 'DEVICE' | 'SUPABASE_USER' | 'SUPPORT_ADMIN';
    deviceId?: string;
    authUserId?: string;
    role?: string;
  };
}

interface AdminAuthedRequest extends Request {
  admin?: {
    mfaVerified: boolean;
  };
}

// In-memory sliding-window IP rate limiter for authentication & registration endpoints
function createRateLimiter(options: {windowMs: number; max: number; keyPrefix: string}) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= options.max) {
      res.status(429).json({
        error: 'Demasiadas tentativas. Aguarde alguns momentos antes de tentar novamente.',
      });
      return;
    }
    timestamps.push(now);
    buckets.set(key, timestamps);
    next();
  };
}

function extractRequestedTenantId(req: Request): string {
  const explicit =
    req.params.tenantId ||
    req.query.tenantId ||
    (req.body && typeof req.body === 'object' ? (req.body as {tenantId?: string}).tenantId : '');
  return String(explicit || req.headers['x-tenant-id'] || '').trim();
}

async function resolveTenantAuthorization(
  req: Request,
  targetTenantId: string
): Promise<TenantAuthedRequest['tenantAuth'] | null> {
  if (!targetTenantId) return null;

  // 1. Active Device Token matching targetTenantId
  const headerTenantId = String(req.headers['x-tenant-id'] || targetTenantId).trim();
  const deviceToken = String(req.headers['x-device-token'] || '').trim();
  if (deviceToken && headerTenantId === targetTenantId) {
    const dev = await centralStore.verifyDeviceToken(targetTenantId, deviceToken);
    if (dev) {
      return {
        tenantId: targetTenantId,
        via: 'DEVICE',
        deviceId: dev.id,
      };
    }
  }

  // 2. Bearer token: either Supabase Auth JWT (cloud membership) or Super Admin + approved SupportSession
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();

    // Check Super Admin token backed by active tenant-approved SupportSession
    const adminClaims = verifyAdminSessionToken(token);
    if (adminClaims) {
      const hasApprovedSupport = await centralStore.hasActiveApprovedSupportSession(targetTenantId);
      if (hasApprovedSupport) {
        return {
          tenantId: targetTenantId,
          via: 'SUPPORT_ADMIN',
          role: 'SUPER_ADMIN_SUPPORT',
        };
      }
      return null;
    }

    // Check Supabase Auth JWT
    const sb = getSupabaseAdmin();
    if (sb) {
      const {data, error} = await sb.auth.getUser(token);
      if (!error && data.user) {
        const membership = await centralStore.userHasTenantMembership(data.user.id, targetTenantId);
        if (membership) {
          return {
            tenantId: targetTenantId,
            via: 'SUPABASE_USER',
            authUserId: data.user.id,
            role: membership.role,
          };
        }
      }
    }
  }

  return null;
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

async function requireTenantAccess(
  req: TenantAuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const targetTenantId = extractRequestedTenantId(req);
  if (!targetTenantId) {
    res.status(400).json({error: 'tenantId é obrigatório.'});
    return;
  }

  // Prevent mismatched header vs query/param tenantId spoofing
  const headerTenantId = String(req.headers['x-tenant-id'] || '').trim();
  if (headerTenantId && headerTenantId !== targetTenantId) {
    res.status(403).json({error: 'Isolamento multiempresa: tenantId inconsistente.'});
    return;
  }

  const authorized = await resolveTenantAuthorization(req, targetTenantId);
  if (!authorized) {
    res.status(401).json({
      error: 'Acesso não autorizado para esta empresa. Registe o dispositivo ou inicie sessão.',
    });
    return;
  }
  req.tenantAuth = authorized;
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

  const authRateLimit = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 35,
    keyPrefix: 'auth',
  });
  const registerRateLimit = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 25,
    keyPrefix: 'dev_reg',
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: 'MERCEARIA_POS',
      version: '3.0.0',
      supabaseConfigured: isSupabaseConfigured(),
      smtpConfigured: isSmtpConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  // --------------------------------------------------------------------------
  // Supabase Cloud Auth (Optional — Offline PIN continues primary on terminal)
  // --------------------------------------------------------------------------
  app.get('/api/auth/public-config', (_req, res) => {
    const supabaseUrl = process.env.SUPABASE_URL?.trim() || '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim() || '';
    res.json({
      supabaseConfigured: isSupabaseConfigured(),
      authBrowserConfigured: Boolean(supabaseUrl && supabaseAnonKey),
      supabaseUrl: supabaseUrl && supabaseAnonKey ? supabaseUrl : null,
      supabaseAnonKey: supabaseUrl && supabaseAnonKey ? supabaseAnonKey : null,
    });
  });

  app.get('/api/auth/status', async (req, res) => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) {
      res.json({authenticated: false, supabaseConfigured: isSupabaseConfigured(), memberships: []});
      return;
    }
    const sb = getSupabaseAdmin();
    if (!sb) {
      res.json({authenticated: false, supabaseConfigured: false, memberships: []});
      return;
    }
    const {data, error} = await sb.auth.getUser(auth.slice(7).trim());
    if (error || !data.user) {
      res.status(401).json({authenticated: false, error: 'Sessão Supabase inválida.'});
      return;
    }
    const memberships = await centralStore.listMembershipsForAuthUser(data.user.id);
    res.json({
      authenticated: true,
      user: {id: data.user.id, email: data.user.email},
      memberships,
    });
  });

  app.post('/api/auth/session', authRateLimit, async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2).max(64).optional(),
      role: z
        .enum(['PROPRIETARIA', 'GESTOR', 'SUPERVISOR', 'CAIXA', 'ARMAZEM', 'VENDEDOR'])
        .optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({error: 'Parâmetros de associação inválidos.'});
      return;
    }
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) {
      res.status(401).json({error: 'Token Supabase em falta.'});
      return;
    }
    const sb = getSupabaseAdmin();
    if (!sb) {
      res.status(503).json({error: 'Supabase não configurado no servidor.'});
      return;
    }
    const {data, error} = await sb.auth.getUser(auth.slice(7).trim());
    if (error || !data.user) {
      res.status(401).json({error: 'Token Supabase inválido ou expirado.'});
      return;
    }
    const memberships = await centralStore.listMembershipsForAuthUser(data.user.id);

    // Bootstrap link ONLY if user has no membership yet and tenant has no memberships yet
    if (parsed.data.tenantId && memberships.length === 0) {
      const existingTenant = await centralStore.getTenant(parsed.data.tenantId);
      const devToken = String(req.headers['x-device-token'] || '').trim();
      const verifiedDevice = devToken
        ? await centralStore.verifyDeviceToken(parsed.data.tenantId, devToken)
        : null;
      if (!existingTenant || verifiedDevice) {
        const created = await centralStore.upsertCloudMembership({
          authUserId: data.user.id,
          email: data.user.email || '',
          tenantId: parsed.data.tenantId,
          role: parsed.data.role || 'PROPRIETARIA',
        });
        res.json({user: {id: data.user.id, email: data.user.email}, memberships: [created]});
        return;
      }
    }

    res.json({user: {id: data.user.id, email: data.user.email}, memberships});
  });

  app.post('/api/auth/reset-password', authRateLimit, async (req, res) => {
    const schema = z.object({email: z.string().email()});
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Indique um endereço de email válido.'});
      return;
    }
    const sb = getSupabaseAdmin();
    if (!sb) {
      res.status(503).json({error: 'Supabase Auth não configurado neste servidor.'});
      return;
    }
    const {error} = await sb.auth.resetPasswordForEmail(parsed.data.email.trim());
    if (error) {
      res.status(400).json({error: error.message});
      return;
    }
    res.json({ok: true, message: 'Se o email existir na plataforma, receberá instruções de recuperação.'});
  });

  // --------------------------------------------------------------------------
  // Admin Auth & TOTP MFA (Rate Limited)
  // --------------------------------------------------------------------------
  app.get('/api/admin/bootstrap-status', async (_req, res) => {
    try {
      const status = await centralStore.getAdminBootstrapStatus();
      res.json(status);
    } catch {
      res.status(500).json({error: 'Erro ao consultar estado da consola.'});
    }
  });

  app.post('/api/admin/claim', authRateLimit, async (req, res) => {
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

  app.post('/api/admin/login', authRateLimit, async (req, res) => {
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
  // Devices Registration & Lifecycle (Hardened Multi-Tenant Isolation)
  // --------------------------------------------------------------------------
  app.post('/api/devices/register', registerRateLimit, async (req, res) => {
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
      const existingDevices = await centralStore.listDevices(parsed.data.tenantId);
      if (existingDevices.length > 0) {
        // After the first device is enrolled, enrolling another device requires:
        // active tenant device token, Supabase owner/manager membership JWT, or Super Admin token
        const authHeader = req.headers.authorization || '';
        const isAdmin =
          authHeader.startsWith('Bearer ') &&
          Boolean(verifyAdminSessionToken(authHeader.slice(7).trim()));
        const tenantAuth = await resolveTenantAuthorization(req, parsed.data.tenantId);
        if (!isAdmin && !tenantAuth) {
          res.status(401).json({
            error:
              'Esta empresa já tem dispositivos registados. Autorize a partir de um dispositivo activo, conta Supabase da empresa ou Super Admin.',
          });
          return;
        }
      }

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

  app.get('/api/devices', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const devices = await centralStore.listDevices(req.tenantAuth!.tenantId);
    res.json({devices});
  });

  app.post('/api/devices/heartbeat', requireDeviceAuth, async (req: DeviceAuthedRequest, res) => {
    const devices = await centralStore.listDevices(req.device!.tenantId);
    const self = devices.find((d) => d.id === req.device!.id);
    const license = await centralStore.getLicense(req.device!.tenantId);
    res.json({ok: true, device: self, license});
  });

  app.post('/api/devices/:deviceId/revoke', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const updated = await centralStore.setDeviceStatus(
      req.params.deviceId,
      req.tenantAuth!.tenantId,
      'REVOKED'
    );
    if (!updated) {
      res.status(404).json({error: 'Dispositivo não encontrado nesta empresa.'});
      return;
    }
    res.json({device: updated});
  });

  app.post('/api/devices/:deviceId/activate', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const updated = await centralStore.setDeviceStatus(
      req.params.deviceId,
      req.tenantAuth!.tenantId,
      'ACTIVE'
    );
    if (!updated) {
      res.status(404).json({error: 'Dispositivo não encontrado nesta empresa.'});
      return;
    }
    res.json({device: updated});
  });

  // --------------------------------------------------------------------------
  // Incremental Sync (Push, Pull & Tenant Sync History)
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
    } catch (err: unknown) {
      await centralStore.recordTechnicalError({
        tenantId: req.device!.tenantId,
        source: 'api_sync_push',
        severity: 'ERROR',
        message: err instanceof Error ? err.message : 'Erro ao processar sincronização.',
      });
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao processar sincronização.',
      });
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
    } catch (err: unknown) {
      await centralStore.recordTechnicalError({
        tenantId: req.device!.tenantId,
        source: 'api_sync_pull',
        severity: 'ERROR',
        message: err instanceof Error ? err.message : 'Erro ao descarregar actualizações.',
      });
      res.status(500).json({error: 'Erro ao descarregar actualizações.'});
    }
  });

  app.get('/api/sync/history', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const history = await centralStore.listSyncHistory(req.tenantAuth!.tenantId, 30);
    res.json({history});
  });

  // --------------------------------------------------------------------------
  // Cloud Backups, Email Alerts & Notification Preferences (Tenant-Isolated)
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

  app.get('/api/backups', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const backups = await centralStore.listCloudBackups(req.tenantAuth!.tenantId);
    res.json({backups});
  });

  app.get('/api/backups/:backupId/download', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const backup = await centralStore.getCloudBackupPayload(
      req.tenantAuth!.tenantId,
      req.params.backupId
    );
    if (!backup) {
      res.status(404).json({error: 'Backup não encontrado na nuvem.'});
      return;
    }
    res.json({backup});
  });

  app.get('/api/backups/settings', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const tenantId = req.tenantAuth!.tenantId;
    const settings = await centralStore.getBackupSettings(tenantId);
    const alerts = await centralStore.listBackupEmailAlerts(tenantId);
    res.json({settings, alerts, smtpConfigured: isSmtpConfigured()});
  });

  app.put('/api/backups/settings', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const schema = z.object({
      tenantId: z.string().min(2).optional(),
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
      tenantId: req.tenantAuth!.tenantId,
      updatedAt: new Date().toISOString(),
    });
    res.json({settings: saved});
  });

  app.post('/api/backups/email-alert', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const schema = z.object({
      tenantId: z.string().min(2).optional(),
      recipient: z.string().email(),
      subject: z.string().min(2).max(160),
      message: z.string().min(2).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Indique um endereço de email válido.'});
      return;
    }
    const log = await centralStore.dispatchBackupEmailAlert({
      tenantId: req.tenantAuth!.tenantId,
      recipient: parsed.data.recipient,
      subject: parsed.data.subject,
      message: parsed.data.message,
    });
    res.json({alert: log});
  });

  app.get('/api/notifications/settings', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const tenantId = req.tenantAuth!.tenantId;
    const settings = await centralStore.getNotificationSettings(tenantId);
    const logs = await centralStore.listBackupEmailAlerts(tenantId);
    res.json({settings, logs, smtpConfigured: isSmtpConfigured()});
  });

  app.put('/api/notifications/settings', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const schema = z.object({
      recipients: z.array(z.string().email()).max(10),
      events: z.object({
        backup_completed: z.boolean(),
        backup_failed: z.boolean(),
        sync_failed: z.boolean(),
        low_stock: z.boolean(),
        daily_summary: z.boolean(),
        cash_close: z.boolean(),
        new_device: z.boolean(),
        suspicious_access: z.boolean(),
        account_suspended: z.boolean(),
        subscription_expiring: z.boolean(),
      }),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Preferências de notificação inválidas.'});
      return;
    }
    const saved = await centralStore.saveNotificationSettings({
      tenantId: req.tenantAuth!.tenantId,
      recipients: parsed.data.recipients,
      events: parsed.data.events,
      updatedAt: new Date().toISOString(),
    });
    res.json({settings: saved});
  });

  app.post('/api/notifications/dispatch', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const schema = z.object({
      eventType: z.enum([
        'backup_completed',
        'backup_failed',
        'sync_failed',
        'low_stock',
        'daily_summary',
        'cash_close',
        'new_device',
        'suspicious_access',
        'account_suspended',
        'subscription_expiring',
        'manual_test',
      ]),
      subject: z.string().min(2).max(180),
      message: z.string().min(2).max(4000),
      overrideRecipients: z.array(z.string().email()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de notificação inválidos.'});
      return;
    }
    const log = await centralStore.dispatchNotificationEvent({
      tenantId: req.tenantAuth!.tenantId,
      ...parsed.data,
    });
    res.json({alert: log});
  });

  // --------------------------------------------------------------------------
  // Licensing, Releases, Feature Flags & Support Sessions (Tenant-Scoped)
  // --------------------------------------------------------------------------
  app.get('/api/tenants/:tenantId/license', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const license = await centralStore.getLicense(req.tenantAuth!.tenantId);
    res.json({license});
  });

  app.get('/api/releases/check', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const version = String(req.query.version || '3.0.0').trim();
    const schemaVersion = Number.parseInt(String(req.query.schema || '3'), 10) || 3;
    const result = await centralStore.checkReleaseForTenant(
      req.tenantAuth!.tenantId,
      version,
      schemaVersion
    );
    res.json(result);
  });

  app.get('/api/tenants/:tenantId/feature-flags', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const flags = await centralStore.getEffectiveFeatureFlags(req.tenantAuth!.tenantId);
    res.json({flags});
  });

  app.get('/api/support-sessions', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    const sessions = await centralStore.listSupportSessions(req.tenantAuth!.tenantId);
    res.json({sessions});
  });

  app.post('/api/support-sessions/:id/approve', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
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
        req.tenantAuth!.tenantId,
        parsed.data.approvedByUserId,
        parsed.data.approvedByName
      );
      res.json({session});
    } catch (err: unknown) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Erro ao aprovar.'});
    }
  });

  app.post('/api/support-sessions/:id/revoke', requireTenantAccess, async (req: TenantAuthedRequest, res) => {
    try {
      const session = await centralStore.revokeSupportSession(
        req.params.id,
        req.tenantAuth!.tenantId
      );
      res.json({session});
    } catch (err: unknown) {
      res.status(404).json({error: err instanceof Error ? err.message : 'Sessão não encontrada.'});
    }
  });

  // --------------------------------------------------------------------------
  // Super Admin Protected Routes (Aggregate & Infrastructure Management Only)
  // --------------------------------------------------------------------------
  app.get('/api/admin/overview', requireAdminAuth, async (_req, res) => {
    const overview = await centralStore.getAdminOverview();
    const channels = centralStore.listReleaseChannels();
    const releases = centralStore.listReleases();
    const supportSessions = await centralStore.listSupportSessions();
    res.json({...overview, channels, releases, supportSessions});
  });

  app.get('/api/admin/errors', requireAdminAuth, async (_req, res) => {
    const errors = await centralStore.listTechnicalErrors(50);
    res.json({errors});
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
      plan: z.enum(['FREE', 'BASIC', 'PRO', 'PREMIUM', 'BUSINESS']).optional(),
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
        plan: normalizePlan(parsed.data.plan),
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
    if (parsed.data.active === false) {
      await centralStore.dispatchNotificationEvent({
        tenantId: req.params.tenantId,
        eventType: 'account_suspended',
        subject: `[MERCEARIA PRO POS · ${req.params.tenantId}] Conta Suspensa`,
        message: 'A sua conta comercial foi suspensa pelo administrador da plataforma.',
      }).catch(() => {});
    }
    res.json({tenant: updated});
  });

  app.post('/api/admin/licenses', requireAdminAuth, async (req, res) => {
    const schema = z.object({
      tenantId: z.string().min(2),
      plan: z.enum(['FREE', 'BASIC', 'PRO', 'PREMIUM', 'BUSINESS']),
      status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED']),
      expiresAt: z.string().min(10),
      maxDevices: z.number().int().min(1).max(100).optional(),
      maxUsers: z.number().int().min(1).max(500).optional(),
      maxProducts: z.number().int().min(10).max(500000).optional(),
      storageMb: z.number().int().min(10).max(1000000).optional(),
      offlineGraceDays: z.number().int().min(1).max(90).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Dados de licença inválidos.'});
      return;
    }
    const license = await centralStore.upsertLicense({
      ...parsed.data,
      plan: normalizePlan(parsed.data.plan),
    });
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
