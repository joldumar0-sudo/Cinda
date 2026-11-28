import React, {useCallback, useEffect, useState} from 'react';
import {
  Bell,
  CheckCircle2,
  Cloud,
  CloudCog,
  Crown,
  Laptop,
  Mail,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {useToast} from '../../components/ui/ToastProvider';
import {fetchPublicSupabaseConfig, getBrowserSupabaseClient} from '../../lib/supabaseClient';
import {authorizeOwnerActionByPin} from '../../services/authentication.service';
import {
  ensureLocalLicense,
  evaluateLicense,
  PLAN_CATALOG,
  syncLicenseFromServer,
  type LicenseEvaluation,
} from '../../services/license.service';
import {
  applyReleaseUpdate,
  checkForReleaseUpdates,
  fetchTenantFeatureFlags,
  getLocalReleaseState,
  rollbackReleaseUpdate,
  type EffectiveFeatureFlag,
  type ReleaseCheckResult,
} from '../../services/release.service';
import {
  countPendingSyncOperations,
  fetchSyncHistory,
  getLocalDeviceConfig,
  getTenantDeviceHeaders,
  listRemoteDevices,
  registerDeviceWithServer,
  runIncrementalSync,
  setRemoteDeviceStatus,
} from '../../services/sync.service';
import type {
  LocalDeviceConfig,
  LocalReleaseState,
  TenantProfile,
  User,
} from '../../types/models';
import {formatDateMZ, formatDateTimeMZ} from '../../utils/dates';
import {formatMT} from '../../utils/currency';

interface PlatformManagementPanelsProps {
  user: User;
  tenant?: TenantProfile;
  tenantId: string;
  onOpenDeveloperConsole: () => void;
}

const NOTIFICATION_EVENT_LABELS: Array<{
  key:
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
  label: string;
}> = [
  {key: 'backup_completed', label: 'Backup concluído'},
  {key: 'backup_failed', label: 'Falha de backup'},
  {key: 'sync_failed', label: 'Falha de sincronização'},
  {key: 'low_stock', label: 'Stock baixo'},
  {key: 'daily_summary', label: 'Resumo diário de vendas'},
  {key: 'cash_close', label: 'Fecho de caixa'},
  {key: 'new_device', label: 'Novo dispositivo registado'},
  {key: 'suspicious_access', label: 'Tentativa de acesso suspeito'},
  {key: 'account_suspended', label: 'Conta suspensa'},
  {key: 'subscription_expiring', label: 'Subscrição a expirar'},
];

export function PlatformManagementPanels({
  user,
  tenant,
  tenantId,
  onOpenDeveloperConsole,
}: PlatformManagementPanelsProps) {
  const {showToast} = useToast();

  // Device & Sync
  const [deviceConfig, setDeviceConfig] = useState<LocalDeviceConfig | null>(null);
  const [deviceNameInput, setDeviceNameInput] = useState('Caixa Principal');
  const [pendingCount, setPendingCount] = useState(0);
  const [remoteDevices, setRemoteDevices] = useState<any[]>([]);
  const [syncHistory, setSyncHistory] = useState<any[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [registeringDevice, setRegisteringDevice] = useState(false);

  // License
  const [licenseEval, setLicenseEval] = useState<LicenseEvaluation | null>(null);

  // Releases & Feature Flags
  const [releaseState, setReleaseState] = useState<LocalReleaseState | null>(null);
  const [releaseCheck, setReleaseCheck] = useState<ReleaseCheckResult | null>(null);
  const [featureFlags, setFeatureFlags] = useState<EffectiveFeatureFlag[]>([]);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // Support Sessions
  const [supportSessions, setSupportSessions] = useState<any[]>([]);
  const [ownerPinForSupport, setOwnerPinForSupport] = useState('');

  // Tenant Email Notification Settings
  const [recipientsInput, setRecipientsInput] = useState(tenant?.email || '');
  const [notifEvents, setNotifEvents] = useState<Record<string, boolean>>({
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
  });
  const [emailLogs, setEmailLogs] = useState<any[]>([]);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [savingNotifs, setSavingNotifs] = useState(false);

  // Optional Supabase Cloud Auth
  const [cloudAuthReady, setCloudAuthReady] = useState(false);
  const [cloudEmail, setCloudEmail] = useState(tenant?.email || '');
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudUserEmail, setCloudUserEmail] = useState<string | null>(null);
  const [cloudAuthBusy, setCloudAuthBusy] = useState(false);

  const loadAll = useCallback(async () => {
    const [devCfg, pending, lic, relState, flags, pubCfg] = await Promise.all([
      getLocalDeviceConfig(tenantId),
      countPendingSyncOperations(tenantId),
      ensureLocalLicense(tenantId),
      getLocalReleaseState(tenantId),
      fetchTenantFeatureFlags(tenantId),
      fetchPublicSupabaseConfig(),
    ]);
    setDeviceConfig(devCfg || null);
    setPendingCount(pending);
    setLicenseEval(evaluateLicense(lic));
    setReleaseState(relState);
    setFeatureFlags(flags);
    setCloudAuthReady(pubCfg.authBrowserConfigured);

    try {
      const headers = await getTenantDeviceHeaders(tenantId);
      if (headers['x-device-token']) {
        const [devs, sup, notifRes, history] = await Promise.all([
          listRemoteDevices(tenantId),
          fetch(`/api/support-sessions?tenantId=${encodeURIComponent(tenantId)}`, {headers})
            .then((r) => (r.ok ? r.json() : {sessions: []}))
            .then((d: {sessions?: any[]}) => d.sessions || []),
          fetch(`/api/notifications/settings?tenantId=${encodeURIComponent(tenantId)}`, {headers})
            .then((r) => (r.ok ? r.json() : null)),
          fetchSyncHistory(tenantId),
        ]);
        setRemoteDevices(devs);
        setSupportSessions(sup);
        setSyncHistory(history);
        if (notifRes?.settings) {
          setRecipientsInput((notifRes.settings.recipients || []).join(', '));
          setNotifEvents(notifRes.settings.events || {});
          setEmailLogs(notifRes.logs || []);
          setSmtpConfigured(Boolean(notifRes.smtpConfigured));
        }
      }
    } catch {
      // Offline mode
    }

    try {
      const sb = await getBrowserSupabaseClient();
      if (sb) {
        const {data} = await sb.auth.getUser();
        setCloudUserEmail(data.user?.email || null);
      }
    } catch {
      // Offline / unconfigured
    }
  }, [tenantId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisteringDevice(true);
    try {
      const cfg = await registerDeviceWithServer(
        tenantId,
        deviceNameInput,
        tenant?.commercialName
      );
      setDeviceConfig(cfg);
      showToast('Dispositivo registado e autorizado para sincronização!', 'success');
      await loadAll();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Falha ao registar dispositivo.',
        'error'
      );
    } finally {
      setRegisteringDevice(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await runIncrementalSync(tenantId);
      showToast(
        `Sincronização concluída: ${res.pushed} enviado(s), ${res.pulled} recebido(s).`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Não foi possível sincronizar agora.',
        'error'
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleDevice = async (deviceId: string, currentStatus: string) => {
    try {
      await setRemoteDeviceStatus(
        tenantId,
        deviceId,
        currentStatus === 'ACTIVE' ? 'revoke' : 'activate'
      );
      showToast('Estado do dispositivo actualizado.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao actualizar dispositivo.', 'error');
    }
  };

  const handleRefreshLicense = async () => {
    const lic = await syncLicenseFromServer(tenantId);
    setLicenseEval(evaluateLicense(lic));
    showToast('Licença sincronizada com o servidor.', 'success');
  };

  const handleSaveNotifSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const recipients = recipientsInput
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    setSavingNotifs(true);
    try {
      const headers = await getTenantDeviceHeaders(tenantId);
      if (!headers['x-device-token']) {
        throw new Error('Registe primeiro este dispositivo na nuvem.');
      }
      const res = await fetch('/api/notifications/settings', {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify({
          tenantId,
          recipients,
          events: notifEvents,
        }),
      });
      const data = (await res.json()) as {error?: string};
      if (!res.ok) throw new Error(data.error || 'Erro ao guardar preferências.');
      showToast('Notificações por email da empresa guardadas.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar notificações.', 'error');
    } finally {
      setSavingNotifs(false);
    }
  };

  const handleSendTestNotification = async () => {
    try {
      const headers = await getTenantDeviceHeaders(tenantId);
      if (!headers['x-device-token']) {
        throw new Error('Registe primeiro este dispositivo na nuvem.');
      }
      const recipients = recipientsInput
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const res = await fetch('/api/notifications/dispatch', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify({
          tenantId,
          eventType: 'manual_test',
          subject: `[MERCEARIA PRO POS · ${tenantId}] Teste de Notificações`,
          message: `Notificação de verificação para ${tenant?.commercialName || tenantId}.`,
          overrideRecipients: recipients.length ? recipients : undefined,
        }),
      });
      const data = (await res.json()) as {alert?: {status: string; errorMessage?: string}; error?: string};
      if (!res.ok) throw new Error(data.error || 'Falha no envio.');
      if (data.alert?.status === 'ENVIADO_SMTP') {
        showToast('Email de teste enviado com sucesso via SMTP.', 'success');
      } else if (data.alert?.status === 'SMTP_NAO_CONFIGURADO') {
        showToast('SMTP ainda não configurado no servidor (SMTP_HOST/USER/PASS).', 'info');
      } else {
        showToast(data.alert?.errorMessage || 'Sem destinatário ou erro SMTP.', 'error');
      }
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao testar email.', 'error');
    }
  };

  const handleCloudSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setCloudAuthBusy(true);
    try {
      const sb = await getBrowserSupabaseClient();
      if (!sb) throw new Error('Supabase Auth ainda não está configurado no servidor.');
      const {data, error} = await sb.auth.signInWithPassword({
        email: cloudEmail.trim(),
        password: cloudPassword,
      });
      if (error || !data.session) {
        throw new Error(error?.message || 'Credenciais inválidas.');
      }
      const headers = await getTenantDeviceHeaders(tenantId);
      await fetch('/api/auth/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data.session.access_token}`,
          ...(headers['x-device-token'] ? {'x-device-token': headers['x-device-token']} : {}),
        },
        body: JSON.stringify({tenantId, role: user.role}),
      });
      setCloudUserEmail(data.user.email || cloudEmail.trim());
      setCloudPassword('');
      showToast('Sessão Cloud Supabase ligada à empresa!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro na sessão Supabase.', 'error');
    } finally {
      setCloudAuthBusy(false);
    }
  };

  const handleCloudResetPassword = async () => {
    if (!cloudEmail.trim()) {
      showToast('Indique o seu endereço de email primeiro.', 'error');
      return;
    }
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({email: cloudEmail.trim()}),
      });
      const data = (await res.json()) as {message?: string; error?: string};
      if (!res.ok) throw new Error(data.error || 'Falha ao enviar recuperação.');
      showToast(data.message || 'Instruções enviadas se o email existir.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao recuperar palavra-passe.', 'error');
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const result = await checkForReleaseUpdates(tenantId);
      setReleaseCheck(result);
      if (result.updateAvailable && result.latestRelease) {
        showToast(`Nova versão disponível: v${result.latestRelease.version}`, 'success');
      } else {
        showToast('A aplicação já está na versão mais recente do seu canal.', 'info');
      }
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao verificar actualizações.', 'error');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (!releaseCheck?.latestRelease) return;
    try {
      await applyReleaseUpdate(
        user,
        tenantId,
        releaseCheck.latestRelease.version,
        releaseCheck.channelId
      );
      showToast(
        `Actualizado para v${releaseCheck.latestRelease.version} com backup prévio automático!`,
        'success'
      );
      setReleaseCheck(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao aplicar actualização.', 'error');
    }
  };

  const handleRollback = async () => {
    try {
      const next = await rollbackReleaseUpdate(user, tenantId);
      showToast(`Versão revertida para v${next.currentVersion}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao reverter versão.', 'error');
    }
  };

  const handleApproveSupport = async (sessionId: string) => {
    if (!/^\d{4,8}$/.test(ownerPinForSupport)) {
      showToast('Introduza o PIN da Proprietária para autorizar o acesso de suporte.', 'error');
      return;
    }
    const auth = await authorizeOwnerActionByPin(ownerPinForSupport, {
      tenantId,
      actorId: user.id,
      actorName: user.name,
      actionLabel: 'Aprovar Sessão de Suporte Técnico',
    });
    if (!auth.success) {
      showToast(auth.error || 'PIN inválido.', 'error');
      return;
    }
    const headers = await getTenantDeviceHeaders(tenantId);
    const res = await fetch(`/api/support-sessions/${encodeURIComponent(sessionId)}/approve`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers},
      body: JSON.stringify({
        approvedByUserId: user.id,
        approvedByName: user.name,
      }),
    });
    if (!res.ok) {
      showToast('Não foi possível aprovar a sessão de suporte.', 'error');
      return;
    }
    setOwnerPinForSupport('');
    showToast('Sessão de suporte temporária autorizada.', 'success');
    await loadAll();
  };

  const handleRevokeSupport = async (sessionId: string) => {
    const headers = await getTenantDeviceHeaders(tenantId);
    await fetch(`/api/support-sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: 'POST',
      headers,
    });
    showToast('Sessão de suporte revogada imediatamente.', 'success');
    await loadAll();
  };

  const primaryColor = tenant?.primaryColor || '#047857';
  const pendingSupportList = supportSessions.filter(
    (s) => s.status === 'PENDING' || s.status === 'APPROVED'
  );

  return (
    <div className="space-y-6">
      {/* 1. Sync & Authorized Devices */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Laptop className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Dispositivos & Sincronização Incremental ({pendingCount} pendente(s))
              </h2>
              <p className="text-xs text-slate-500">
                Operação 100% offline-first com sincronização automática quando houver internet (Políticas A-D).
              </p>
            </div>
          </div>

          {deviceConfig && (
            <button
              type="button"
              onClick={handleSyncNow}
              disabled={syncing}
              style={{backgroundColor: primaryColor}}
              className="min-h-[42px] px-4 rounded-xl text-white text-xs font-semibold hover:opacity-95 flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'A sincronizar...' : 'Sincronizar Agora'}</span>
            </button>
          )}
        </div>

        {!deviceConfig ? (
          <form
            onSubmit={handleRegisterDevice}
            className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col sm:flex-row gap-3 items-end"
          >
            <div className="flex-1 w-full">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nome deste Terminal / Dispositivo
              </label>
              <input
                type="text"
                value={deviceNameInput}
                onChange={(e) => setDeviceNameInput(e.target.value)}
                placeholder="Ex.: Caixa Principal / Tablet Balcão"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm"
                required
              />
            </div>
            <button
              type="submit"
              disabled={registeringDevice}
              className="min-h-[42px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {registeringDevice ? 'A registar...' : 'Registar Dispositivo na Nuvem'}
            </button>
          </form>
        ) : (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-emerald-950">
                Terminal ligado: {deviceConfig.deviceName}
              </p>
              <p className="text-emerald-800">
                Última sincronização:{' '}
                {deviceConfig.lastSyncAt
                  ? formatDateTimeMZ(deviceConfig.lastSyncAt)
                  : 'Ainda não sincronizado'}{' '}
                · Cursor #{deviceConfig.lastSyncCursor}
              </p>
            </div>
            <span className="font-semibold text-emerald-800">
              Estado: {deviceConfig.status === 'ACTIVE' ? 'Activo' : deviceConfig.status}
            </span>
          </div>
        )}

        {remoteDevices.length > 0 && (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
            {remoteDevices.map((d) => (
              <div
                key={d.id}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-semibold text-slate-900">{d.deviceName}</p>
                  <p className="text-slate-500">
                    Plataforma: {d.platform} · v{d.appVersion} · Visto em{' '}
                    {formatDateTimeMZ(d.lastSeenAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleDevice(d.id, d.status)}
                  className={`min-h-[34px] px-3 rounded-lg border font-semibold ${
                    d.status === 'ACTIVE'
                      ? 'border-red-200 text-red-700 hover:bg-red-50'
                      : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                  }`}
                >
                  {d.status === 'ACTIVE' ? 'Revogar Acesso' : 'Reactivar'}
                </button>
              </div>
            ))}
          </div>
        )}

        {syncHistory.length > 0 && (
          <div className="pt-1">
            <p className="text-xs font-semibold text-slate-700 mb-2">
              Histórico Recente de Sincronização ({syncHistory.length})
            </p>
            <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl text-[11px]">
              {syncHistory.slice(0, 10).map((h) => (
                <div key={`${h.seq}-${h.entityId}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-slate-700 truncate">
                    #{h.seq} · <strong>{h.entity}</strong> ({h.resolution})
                  </span>
                  <span className="text-slate-500 shrink-0 tabular-nums">
                    {formatDateTimeMZ(h.serverTimestamp)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 2. Commercial License & Offline Grace Period */}
      {licenseEval && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Crown className="h-5 w-5 text-amber-600" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Licença Comercial — Plano {PLAN_CATALOG[licenseEval.license.plan].name}
                </h2>
                <p className="text-xs text-slate-500">
                  Estado: {licenseEval.statusLabel} · Validade até{' '}
                  {formatDateMZ(licenseEval.license.expiresAt)} · Limites: {licenseEval.license.maxDevices} disp. /{' '}
                  {licenseEval.license.maxUsers} util. / {licenseEval.license.maxProducts ?? 5000} prod. · Tolerância:{' '}
                  {licenseEval.license.offlineGraceDays} dias
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRefreshLicense}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Verificar Licença
            </button>
          </div>

          {licenseEval.warningMessage && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              {licenseEval.warningMessage}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {(Object.values(PLAN_CATALOG) as Array<(typeof PLAN_CATALOG)['FREE']>).map(
              (plan) => {
                const isCurrent = plan.id === licenseEval.license.plan;
                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl border p-3.5 space-y-2 ${
                      isCurrent
                        ? 'border-emerald-500 bg-emerald-50/50'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">{plan.name}</span>
                      <span className="font-semibold text-emerald-700 tabular-nums">
                        {plan.monthlyPriceMt === 0
                          ? 'Gratuito'
                          : `${formatMT(plan.monthlyPriceMt * 100)}/mês`}
                      </span>
                    </div>
                    <ul className="space-y-1 text-slate-600">
                      {plan.highlights.map((h) => (
                        <li key={h} className="flex items-start gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              }
            )}
          </div>
        </div>
      )}

      {/* 3. Tenant Email Notifications (Isolated Per Store) */}
      <form
        onSubmit={handleSaveNotifSettings}
        className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Bell className="h-5 w-5 text-emerald-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Notificações por Email da Mercearia
              </h2>
              <p className="text-xs text-slate-500">
                Alertas isolados enviados apenas para os contactos desta loja ({smtpConfigured ? 'SMTP activo' : 'configure SMTP_* no servidor para envio externo'}).
              </p>
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Destinatários (separados por vírgula)
          </label>
          <div className="relative">
            <Mail className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={recipientsInput}
              onChange={(e) => setRecipientsInput(e.target.value)}
              placeholder="proprietaria@mercearia.co.mz, gestor@mercearia.co.mz"
              className="w-full min-h-[42px] pl-9 pr-3.5 rounded-xl border border-slate-300 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
          {NOTIFICATION_EVENT_LABELS.map((item) => (
            <label
              key={item.key}
              className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={Boolean(notifEvents[item.key])}
                onChange={(e) =>
                  setNotifEvents((prev) => ({...prev, [item.key]: e.target.checked}))
                }
                className="h-4 w-4 accent-emerald-700"
              />
              <span className="text-slate-700">{item.label}</span>
            </label>
          ))}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={handleSendTestNotification}
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Testar Notificação
          </button>
          <button
            type="submit"
            disabled={savingNotifs}
            className="min-h-[40px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
          >
            {savingNotifs ? 'A guardar...' : 'Guardar Notificações'}
          </button>
        </div>

        {emailLogs.length > 0 && (
          <div className="pt-2 border-t border-slate-100 space-y-1 text-[11px]">
            <p className="font-semibold text-slate-600">Últimos envios desta empresa:</p>
            {emailLogs.slice(0, 4).map((l) => (
              <div key={l.id} className="flex items-center justify-between text-slate-500">
                <span className="truncate">
                  [{l.status}] {l.subject} → {l.recipient}
                </span>
                <span className="shrink-0 ml-2 tabular-nums">
                  {formatDateTimeMZ(l.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </form>

      {/* 4. Optional Supabase Cloud Account */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
        <div className="flex items-center gap-2.5">
          <Cloud className="h-5 w-5 text-slate-700" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Conta Cloud Supabase (Opcional)
            </h2>
            <p className="text-xs text-slate-500">
              Autenticação na nuvem para recuperação remota de dispositivos. O acesso diário ao balcão continua a funcionar offline por PIN.
            </p>
          </div>
        </div>

        {!cloudAuthReady ? (
          <p className="text-xs text-slate-500 rounded-xl bg-slate-50 border border-slate-200 p-3">
            Para activar contas email Supabase, configure <span className="font-mono">SUPABASE_URL</span>,{' '}
            <span className="font-mono">SUPABASE_ANON_KEY</span> e <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> no servidor.
          </p>
        ) : cloudUserEmail ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs flex items-center justify-between">
            <span className="text-emerald-950 font-medium">
              Sessão cloud ligada como <strong>{cloudUserEmail}</strong>
            </span>
          </div>
        ) : (
          <form onSubmit={handleCloudSignIn} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs items-center">
            <input
              type="email"
              value={cloudEmail}
              onChange={(e) => setCloudEmail(e.target.value)}
              placeholder="Email Supabase"
              className="min-h-[40px] px-3 rounded-xl border border-slate-300"
              required
            />
            <input
              type="password"
              value={cloudPassword}
              onChange={(e) => setCloudPassword(e.target.value)}
              placeholder="Palavra-passe"
              className="min-h-[40px] px-3 rounded-xl border border-slate-300"
              required
            />
            <button
              type="submit"
              disabled={cloudAuthBusy}
              className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800"
            >
              {cloudAuthBusy ? 'A ligar...' : 'Ligar Conta Cloud'}
            </button>
            <button
              type="button"
              onClick={handleCloudResetPassword}
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 text-slate-700 font-medium hover:bg-slate-50"
            >
              Recuperar Palavra-passe
            </button>
          </form>
        )}
      </div>

      {/* 5. Independent Updates & Feature Flags */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CloudCog className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Actualizações & Canal de Lançamento (v{releaseState?.currentVersion || '3.0.0'})
              </h2>
              <p className="text-xs text-slate-500">
                Canal activo: {releaseState?.channelId || 'STABLE'}
                {releaseState?.pinnedVersion ? ` (Fixado em ${releaseState.pinnedVersion})` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {releaseState?.rollbackVersion && (
              <button
                type="button"
                onClick={handleRollback}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reverter para v{releaseState.rollbackVersion}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCheckUpdates}
              disabled={checkingUpdate}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {checkingUpdate ? 'A verificar...' : 'Procurar Actualizações'}
            </button>
          </div>
        </div>

        {releaseCheck?.updateAvailable && releaseCheck.latestRelease && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-1">
              <p className="font-semibold text-emerald-950">
                Nova versão disponível: v{releaseCheck.latestRelease.version} ({releaseCheck.channelId})
              </p>
              <p className="text-emerald-800">{releaseCheck.latestRelease.releaseNotes}</p>
            </div>
            <button
              type="button"
              onClick={handleApplyUpdate}
              className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800 whitespace-nowrap shrink-0"
            >
              Actualizar com Backup Prévio
            </button>
          </div>
        )}

        {featureFlags.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            {featureFlags.map((flag) => (
              <div
                key={flag.key}
                className="rounded-xl border border-slate-200 p-3 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-slate-800 truncate">{flag.label}</p>
                  <p className="text-[11px] text-slate-500">Plano mín.: {flag.minPlan}</p>
                </div>
                <span
                  className={`font-semibold shrink-0 ${
                    flag.effectiveEnabled ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  {flag.effectiveEnabled ? 'Activo' : 'Inactivo'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 6. Authorized Technical Support Sessions */}
      {pendingSupportList.length > 0 && (
        <div className="bg-white rounded-2xl border border-amber-300 p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-amber-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Pedidos de Sessão de Suporte Técnico
              </h2>
              <p className="text-xs text-slate-600">
                O acesso técnico requer autorização explícita da Proprietária e é limitado por tempo.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {pendingSupportList.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-semibold text-slate-900">
                    {s.requestedBy} · {s.scope} ({s.durationMinutes} min)
                  </p>
                  <p className="text-slate-600">Motivo: {s.reason}</p>
                  {s.expiresAt && (
                    <p className="text-emerald-700 font-medium">
                      Activa até {formatDateTimeMZ(s.expiresAt)}
                    </p>
                  )}
                </div>

                {s.status === 'PENDING' ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={8}
                      value={ownerPinForSupport}
                      onChange={(e) =>
                        setOwnerPinForSupport(e.target.value.replace(/\D/g, ''))
                      }
                      placeholder="PIN Proprietária"
                      className="w-32 min-h-[38px] px-3 rounded-lg border border-slate-300 font-mono-num"
                    />
                    <button
                      type="button"
                      onClick={() => handleApproveSupport(s.id)}
                      className="min-h-[38px] px-3.5 rounded-lg bg-emerald-700 text-white font-semibold hover:bg-emerald-800"
                    >
                      Aprovar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleRevokeSupport(s.id)}
                    className="min-h-[38px] px-3.5 rounded-lg border border-red-300 text-red-700 font-semibold hover:bg-red-50 flex items-center gap-1.5"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Revogar Acesso</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Subtle Developer Console Access */}
      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={onOpenDeveloperConsole}
          className="min-h-[38px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 flex items-center gap-2"
        >
          <Terminal className="h-3.5 w-3.5" />
          <span>Consola do Desenvolvedor (Super Admin)</span>
        </button>
      </div>
    </div>
  );
}
