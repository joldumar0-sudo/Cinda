import React, {useCallback, useEffect, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  KeyRound,
  Lock,
  Plus,
  Radio,
  ShieldCheck,
  Sliders,
  Terminal,
  Wrench,
} from 'lucide-react';
import {useToast} from '../../components/ui/ToastProvider';
import {formatDateMZ, formatDateTimeMZ} from '../../utils/dates';

interface DeveloperConsolePageProps {
  onClose: () => void;
}

export function DeveloperConsolePage({onClose}: DeveloperConsolePageProps) {
  const {showToast} = useToast();

  const [bootstrap, setBootstrap] = useState<{
    envPasscodeConfigured: boolean;
    claimed: boolean;
    totpEnabled: boolean;
    supabaseConfigured: boolean;
  } | null>(null);

  // Token strictly kept in React memory (never localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [mfaPrompted, setMfaPrompted] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  // TOTP enrollment state
  const [totpSetup, setTotpSetup] = useState<{
    secretBase32: string;
    otpauthUri: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');

  // Overview data
  const [overview, setOverview] = useState<any>(null);
  const [selectedTenantId, setSelectedTenantId] = useState('MERC_0001');
  const [tenantFlags, setTenantFlags] = useState<any[]>([]);

  // New Tenant form
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newPlan, setNewPlan] = useState<'FREE' | 'BASIC' | 'PRO' | 'PREMIUM'>('PRO');

  // New Release form
  const [relVersion, setRelVersion] = useState('3.0.1');
  const [relChannel, setRelChannel] = useState<'STABLE' | 'PILOT' | 'BETA'>('PILOT');
  const [relNotes, setRelNotes] = useState('');

  // Support Request form
  const [supReason, setSupReason] = useState('');
  const [supScope, setSupScope] = useState<
    'READ_DIAGNOSTICS' | 'SYNC_REPAIR' | 'BACKUP_RECOVERY'
  >('READ_DIAGNOSTICS');
  const [supDuration, setSupDuration] = useState(30);

  const loadBootstrap = useCallback(async () => {
    const res = await fetch('/api/admin/bootstrap-status');
    if (res.ok) {
      setBootstrap(await res.json());
    }
  }, []);

  const loadOverview = useCallback(
    async (token: string) => {
      const res = await fetch('/api/admin/overview', {
        headers: {Authorization: `Bearer ${token}`},
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setOverview(data);
      }
    },
    []
  );

  const loadFlags = useCallback(async (token: string, tenantId: string) => {
    const res = await fetch(
      `/api/admin/tenants/${encodeURIComponent(tenantId)}/feature-flags`,
      {headers: {Authorization: `Bearer ${token}`}}
    );
    if (res.ok) {
      const d = (await res.json()) as {flags?: any[]};
      setTenantFlags(d.flags || []);
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (adminToken) {
      loadOverview(adminToken);
    }
  }, [adminToken, loadOverview]);

  useEffect(() => {
    if (adminToken && selectedTenantId) {
      loadFlags(adminToken, selectedTenantId);
    }
  }, [adminToken, selectedTenantId, loadFlags]);

  const needsFirstRunClaim = Boolean(
    bootstrap && !bootstrap.envPasscodeConfigured && !bootstrap.claimed
  );

  const handleClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/claim', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({passcode: passcodeInput}),
      });
      const data = (await res.json()) as {token?: string; error?: string};
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Erro ao activar acesso.');
      }
      setAdminToken(data.token);
      setPasscodeInput('');
      await loadBootstrap();
      showToast('Acesso Super Admin configurado com sucesso.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro.', 'error');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          passcode: passcodeInput,
          totpCode: totpCodeInput || undefined,
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        mfaRequired?: boolean;
        error?: string;
      };
      if (!res.ok || !data.token) {
        if (data.mfaRequired) setMfaPrompted(true);
        throw new Error(data.error || 'Falha na autenticação.');
      }
      setAdminToken(data.token);
      setPasscodeInput('');
      setTotpCodeInput('');
      setMfaPrompted(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Acesso negado.', 'error');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleStartTotp = async () => {
    if (!adminToken) return;
    const res = await fetch('/api/admin/totp/setup', {
      method: 'POST',
      headers: {Authorization: `Bearer ${adminToken}`},
    });
    if (res.ok) {
      setTotpSetup(await res.json());
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    const res = await fetch('/api/admin/totp/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({code: totpVerifyCode}),
    });
    const data = (await res.json()) as {token?: string; error?: string};
    if (!res.ok) {
      showToast(data.error || 'Código 2FA inválido.', 'error');
      return;
    }
    if (data.token) setAdminToken(data.token);
    setTotpSetup(null);
    setTotpVerifyCode('');
    await loadBootstrap();
    showToast('Autenticação 2FA (TOTP) activada para Super Admin.', 'success');
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    const res = await fetch('/api/admin/tenants', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        code: newCode.trim().toUpperCase(),
        commercialName: newName.trim(),
        ownerName: newOwner.trim(),
        plan: newPlan,
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {error?: string};
      showToast(err.error || 'Erro ao criar empresa.', 'error');
      return;
    }
    setNewCode('');
    setNewName('');
    setNewOwner('');
    showToast('Empresa registada na consola central.', 'success');
    await loadOverview(adminToken);
  };

  const handleUpdateLicense = async (
    tenantId: string,
    plan: 'FREE' | 'BASIC' | 'PRO' | 'PREMIUM',
    status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED'
  ) => {
    if (!adminToken) return;
    const expiresAt = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
    const res = await fetch('/api/admin/licenses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({tenantId, plan, status, expiresAt}),
    });
    if (res.ok) {
      showToast(`Licença de ${tenantId} actualizada (${plan} · ${status}).`, 'success');
      await loadOverview(adminToken);
    }
  };

  const handleToggleTenantActive = async (tenantId: string, active: boolean) => {
    if (!adminToken) return;
    const res = await fetch(`/api/admin/tenants/${encodeURIComponent(tenantId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({active}),
    });
    if (res.ok) {
      showToast(
        active ? `Empresa ${tenantId} activada.` : `Empresa ${tenantId} suspensa.`,
        'success'
      );
      await loadOverview(adminToken);
    }
  };

  const handleUpdateChannel = async (
    tenantId: string,
    channelId: 'STABLE' | 'PILOT' | 'BETA' | 'PINNED'
  ) => {
    if (!adminToken) return;
    const res = await fetch(
      `/api/admin/tenants/${encodeURIComponent(tenantId)}/channel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          channelId,
          pinnedVersion: channelId === 'PINNED' ? '3.0.0' : null,
        }),
      }
    );
    if (res.ok) {
      showToast(`Canal de ${tenantId} definido para ${channelId}.`, 'success');
      await loadOverview(adminToken);
    }
  };

  const handleToggleFlag = async (featureKey: string, nextEnabled: boolean) => {
    if (!adminToken) return;
    const res = await fetch('/api/admin/feature-flags', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        tenantId: selectedTenantId,
        featureKey,
        enabled: nextEnabled,
      }),
    });
    if (res.ok) {
      await loadFlags(adminToken, selectedTenantId);
    }
  };

  const handlePublishRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    const res = await fetch('/api/admin/releases', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        version: relVersion,
        channelId: relChannel,
        releaseNotes: relNotes,
      }),
    });
    if (res.ok) {
      setRelNotes('');
      showToast(`Versão v${relVersion} publicada no canal ${relChannel}.`, 'success');
      await loadOverview(adminToken);
    }
  };

  const handleRequestSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    const res = await fetch('/api/admin/support-sessions/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        tenantId: selectedTenantId,
        requestedBy: 'Engenharia / Suporte Mercearia POS',
        reason: supReason,
        scope: supScope,
        durationMinutes: supDuration,
      }),
    });
    if (res.ok) {
      setSupReason('');
      showToast(
        `Pedido de suporte enviado para ${selectedTenantId} (aguarda aprovação da Proprietária).`,
        'success'
      );
      await loadOverview(adminToken);
    }
  };

  // Auth Gate
  if (!adminToken) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Terminal className="h-5 w-5 text-emerald-400" />
              <h1 className="text-base font-bold">Consola do Desenvolvedor</h1>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-slate-400 hover:text-white flex items-center gap-1"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Voltar</span>
            </button>
          </div>

          {!bootstrap ? (
            <p className="text-xs text-slate-400">A verificar estado de acesso...</p>
          ) : needsFirstRunClaim ? (
            <form onSubmit={handleClaim} className="space-y-4">
              <div className="rounded-xl bg-amber-950/50 border border-amber-800 p-3 text-xs text-amber-200">
                Configuração inicial: defina o código mestre de Super Admin (mín. 8 caracteres). Em produção, configure <span className="font-mono">ADMIN_PASSCODE</span> nas variáveis de ambiente.
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Novo Código de Super Admin
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500"
              >
                {submittingAuth ? 'A activar...' : 'Definir Código & Entrar'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Código de Super Admin
                </label>
                <div className="relative">
                  <Lock className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    className="w-full min-h-[44px] pl-9 pr-3.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white"
                    required
                  />
                </div>
              </div>

              {(bootstrap.totpEnabled || mfaPrompted) && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Código 2FA (TOTP — 6 dígitos)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCodeInput}
                    onChange={(e) => setTotpCodeInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="000000"
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-950 border border-slate-700 text-center text-base tracking-widest font-mono-num text-white"
                    required
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500"
              >
                {submittingAuth ? 'A autenticar...' : 'Entrar na Consola'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-slate-900 text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Terminal className="h-5 w-5 text-emerald-400" />
          <div>
            <h1 className="text-base font-bold">
              Consola do Desenvolvedor — Plataforma MERCEARIA POS
            </h1>
            <p className="text-xs text-slate-400">
              Armazenamento central: {bootstrap?.supabaseConfigured ? 'Supabase PostgreSQL' : 'Modo Local Preview (configure SUPABASE_URL)'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          {!bootstrap?.totpEnabled && (
            <button
              type="button"
              onClick={handleStartTotp}
              className="min-h-[38px] px-3 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-500 flex items-center gap-1.5"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Activar 2FA (TOTP)</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setAdminToken(null);
              onClose();
            }}
            className="min-h-[38px] px-3.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold hover:bg-slate-700 flex items-center gap-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Sair da Consola</span>
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 lg:p-6 space-y-6">
        {/* TOTP 2FA Enrollment Card */}
        {totpSetup && (
          <form
            onSubmit={handleConfirmTotp}
            className="bg-white rounded-2xl border border-amber-300 p-5 space-y-3"
          >
            <h2 className="text-sm font-bold text-slate-900">
              Configuração de Autenticação 2FA (TOTP)
            </h2>
            <p className="text-xs text-slate-600">
              Adicione esta chave secreta na sua app autenticadora (Google Authenticator / Authy) e introduza o código de 6 dígitos gerado:
            </p>
            <div className="rounded-xl bg-slate-100 p-3 font-mono text-xs break-all select-all">
              Chave secreta: <strong>{totpSetup.secretBase32}</strong>
              <br />
              URI: {totpSetup.otpauthUri}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={totpVerifyCode}
                onChange={(e) => setTotpVerifyCode(e.target.value.replace(/\D/g, ''))}
                placeholder="Código 6 dígitos"
                className="w-40 min-h-[40px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
                required
              />
              <button
                type="submit"
                className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold"
              >
                Confirmar 2FA
              </button>
            </div>
          </form>
        )}

        {/* KPI Cards */}
        {overview && (
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Mercearias (Activas / Suspensas)</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">
                {overview.activeTenants} / {overview.suspendedTenants ?? 0}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Dispositivos Activos</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">
                {overview.activeDevices} / {overview.totalDevices}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Backups (OK / Falhas)</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">
                {overview.backupsCompleted ?? 0} /{' '}
                <span className={(overview.backupsFailed ?? 0) > 0 ? 'text-red-600' : 'text-slate-400'}>
                  {overview.backupsFailed ?? 0}
                </span>
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Erros Técnicos / Suporte</p>
              <p className="text-2xl font-bold text-amber-700 mt-1">
                {overview.technicalErrorsCount ?? 0} / {overview.pendingSupportSessions}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">2FA Super Admin</p>
              <p className="text-sm font-bold text-emerald-700 mt-2 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4" />
                <span>{bootstrap?.totpEnabled ? 'Activo (TOTP)' : 'Apenas Passcode'}</span>
              </p>
            </div>
          </div>
        )}

        {/* Tenants Table + Quick Actions */}
        {overview && (
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-slate-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Empresas Registadas, Licenças & Canais de Actualização
                </h2>
              </div>
              {overview.planBreakdown && (
                <div className="flex items-center gap-2 text-[11px] text-slate-600">
                  <span>FREE: {overview.planBreakdown.FREE ?? 0}</span>
                  <span>· BASIC: {overview.planBreakdown.BASIC ?? 0}</span>
                  <span>· PRO: {overview.planBreakdown.PRO ?? 0}</span>
                  <span>· PREMIUM: {overview.planBreakdown.PREMIUM ?? 0}</span>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Empresa</th>
                    <th className="py-3 px-4 font-semibold">Plano / Licença</th>
                    <th className="py-3 px-4 font-semibold">Validade</th>
                    <th className="py-3 px-4 font-semibold">Dispositivos</th>
                    <th className="py-3 px-4 font-semibold">Canal</th>
                    <th className="py-3 px-4 font-semibold">Acções Rápidas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.tenants.map((row: any) => (
                    <tr
                      key={row.tenant.id}
                      className={
                        selectedTenantId === row.tenant.id ? 'bg-emerald-50/40' : ''
                      }
                    >
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => setSelectedTenantId(row.tenant.id)}
                          className="text-left hover:underline font-semibold text-slate-900"
                        >
                          {row.tenant.commercialName} ({row.tenant.code})
                        </button>
                        <p className="text-[11px] text-slate-500">
                          {row.tenant.ownerName || 'Sem proprietária definida'} ·{' '}
                          <span className={row.tenant.active ? 'text-emerald-700' : 'text-red-600 font-semibold'}>
                            {row.tenant.active ? 'Activa' : 'Suspensa'}
                          </span>
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <span className="font-semibold text-slate-800">
                          {row.license.plan}
                        </span>{' '}
                        · {row.license.status}
                      </td>
                      <td className="py-3 px-4 tabular-nums">
                        {formatDateMZ(row.license.expiresAt)}
                      </td>
                      <td className="py-3 px-4 tabular-nums">
                        {row.devicesCount} / {row.license.maxDevices}
                      </td>
                      <td className="py-3 px-4">
                        <select
                          value={row.tenant.releaseChannelId}
                          onChange={(e) =>
                            handleUpdateChannel(row.tenant.id, e.target.value as any)
                          }
                          className="min-h-[32px] px-2 rounded-lg border border-slate-300 bg-white text-xs"
                        >
                          <option value="STABLE">STABLE</option>
                          <option value="PILOT">PILOT</option>
                          <option value="BETA">BETA</option>
                          <option value="PINNED">PINNED</option>
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLicense(row.tenant.id, 'PRO', 'ACTIVE')
                            }
                            className="px-2 py-1 rounded-lg border border-emerald-300 text-emerald-700 font-semibold hover:bg-emerald-50"
                          >
                            PRO
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLicense(row.tenant.id, 'PREMIUM', 'ACTIVE')
                            }
                            className="px-2 py-1 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                          >
                            PREMIUM
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleToggleTenantActive(row.tenant.id, !row.tenant.active)
                            }
                            className={`px-2 py-1 rounded-lg border font-semibold ${
                              row.tenant.active
                                ? 'border-red-200 text-red-700 hover:bg-red-50'
                                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            {row.tenant.active ? 'Suspender' : 'Activar'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Create Tenant + Feature Flags */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handleCreateTenant}
            className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Plus className="h-4 w-4 text-emerald-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Provisionar Nova Empresa / Licença
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <input
                type="text"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder="Código (ex: MERC_0002)"
                className="min-h-[40px] px-3 rounded-xl border border-slate-300"
                required
              />
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nome Comercial *"
                className="min-h-[40px] px-3 rounded-xl border border-slate-300"
                required
              />
              <input
                type="text"
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
                placeholder="Nome da Proprietária"
                className="min-h-[40px] px-3 rounded-xl border border-slate-300"
              />
              <select
                value={newPlan}
                onChange={(e) => setNewPlan(e.target.value as any)}
                className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white"
              >
                <option value="FREE">Plano FREE</option>
                <option value="BASIC">Plano BASIC</option>
                <option value="PRO">Plano PRO</option>
                <option value="PREMIUM">Plano PREMIUM</option>
              </select>
            </div>
            <button
              type="submit"
              className="min-h-[40px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
            >
              Criar Empresa & Emitir Licença
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-slate-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Feature Flags — {selectedTenantId}
              </h3>
            </div>
            <div className="space-y-2 text-xs">
              {tenantFlags.map((f) => (
                <div
                  key={f.key}
                  className="flex items-center justify-between border border-slate-200 rounded-xl px-3 py-2"
                >
                  <div>
                    <p className="font-semibold text-slate-800">{f.label}</p>
                    <p className="text-[11px] text-slate-500">Plano mín.: {f.minPlan}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleFlag(f.key, !f.effectiveEnabled)}
                    className={`min-h-[30px] px-3 rounded-lg font-semibold ${
                      f.effectiveEnabled
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {f.effectiveEnabled ? 'Activo' : 'Desactivado'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Releases + Support Sessions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handlePublishRelease}
            className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-emerald-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Publicar Nova Versão por Canal
              </h3>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <input
                type="text"
                value={relVersion}
                onChange={(e) => setRelVersion(e.target.value)}
                placeholder="Versão (ex: 3.1.0)"
                className="min-h-[40px] px-3 rounded-xl border border-slate-300"
                required
              />
              <select
                value={relChannel}
                onChange={(e) => setRelChannel(e.target.value as any)}
                className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white"
              >
                <option value="STABLE">STABLE</option>
                <option value="PILOT">PILOT</option>
                <option value="BETA">BETA</option>
              </select>
            </div>
            <textarea
              value={relNotes}
              onChange={(e) => setRelNotes(e.target.value)}
              placeholder="Notas da versão..."
              rows={2}
              className="w-full p-3 rounded-xl border border-slate-300 text-xs"
              required
            />
            <button
              type="submit"
              className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold"
            >
              Publicar Versão
            </button>
          </form>

          <form
            onSubmit={handleRequestSupport}
            className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-amber-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Solicitar Sessão de Suporte ({selectedTenantId})
              </h3>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <select
                value={supScope}
                onChange={(e) => setSupScope(e.target.value as any)}
                className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white"
              >
                <option value="READ_DIAGNOSTICS">Diagnóstico (Leitura)</option>
                <option value="SYNC_REPAIR">Reparação de Sincronização</option>
                <option value="BACKUP_RECOVERY">Recuperação de Backup</option>
              </select>
              <input
                type="number"
                min={5}
                max={240}
                value={supDuration}
                onChange={(e) => setSupDuration(Number(e.target.value) || 30)}
                className="min-h-[40px] px-3 rounded-xl border border-slate-300"
              />
            </div>
            <input
              type="text"
              value={supReason}
              onChange={(e) => setSupReason(e.target.value)}
              placeholder="Motivo técnico do pedido (ex.: verificar divergência de stock)"
              className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 text-xs"
              required
            />
            <button
              type="submit"
              className="min-h-[40px] px-4 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-500"
            >
              Enviar Pedido à Proprietária
            </button>

            {overview?.supportSessions?.length > 0 && (
              <div className="pt-2 space-y-1.5 text-xs">
                {overview.supportSessions.slice(0, 4).map((s: any) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-1.5"
                  >
                    <span>
                      <strong>{s.tenantId}</strong> · {s.status} · {s.reason}
                    </span>
                    <span className="text-slate-500">
                      {formatDateTimeMZ(s.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </form>
        </div>

        {/* Global Technical Errors Monitor */}
        {overview?.recentErrors?.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Erros Técnicos & Monitorização Global ({overview.recentErrors.length})
              </h3>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {overview.recentErrors.slice(0, 10).map((err: any) => (
                <div key={err.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="font-semibold text-red-700">[{err.severity}]</span>{' '}
                    <span className="font-mono text-slate-700">{err.source}</span>
                    {err.tenantId ? ` (${err.tenantId})` : ''} —{' '}
                    <span className="text-slate-600">{err.message}</span>
                  </div>
                  <span className="text-slate-400 shrink-0 tabular-nums">
                    {formatDateTimeMZ(err.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
