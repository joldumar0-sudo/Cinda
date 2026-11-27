import React, {useEffect, useState} from 'react';
import {Delete, Lock, ShieldAlert} from 'lucide-react';
import {TenantBrandLogo} from '../../components/ui/TenantBrandLogo';
import {authenticateWithPin, getActiveUsers} from '../../services/authentication.service';
import {getActiveTenantId} from '../../services/tenant.service';
import {UserRole} from '../../types/enums';
import type {StoreSettings, TenantProfile, User} from '../../types/models';

interface PinLoginScreenProps {
  settings: StoreSettings;
  tenant?: TenantProfile;
  preselectedUserId?: string | null;
  onLoginSuccess: (user: User) => void;
}

export function PinLoginScreen({
  settings,
  tenant,
  preselectedUserId,
  onLoginSuccess,
}: PinLoginScreenProps) {
  const tenantId = tenant?.id || settings.tenantId || getActiveTenantId();
  const displayName = tenant?.commercialName || settings.storeName;
  const logoDataUrl = tenant?.logoDataUrl || settings.logoDataUrl;
  const primaryColor = tenant?.primaryColor || '#047857';
  const isDarkTheme = tenant?.theme === 'dark';

  const [users, setUsers] = useState<User[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    getActiveUsers(tenantId).then((list) => {
      setUsers(list);
      if (preselectedUserId && list.some((u) => u.id === preselectedUserId)) {
        setSelectedUserId(preselectedUserId);
      } else if (list.length > 0) {
        setSelectedUserId(list[0].id);
      } else {
        setSelectedUserId('');
      }
    });
  }, [preselectedUserId, tenantId]);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const t = window.setInterval(() => {
      setLockSeconds((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockSeconds]);

  const handleDigit = (d: string) => {
    if (pin.length >= 8 || lockSeconds > 0) return;
    setError(null);
    setPin((prev) => prev + d);
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setPin('');
    setError(null);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedUserId || pin.length < 4 || lockSeconds > 0) {
      if (pin.length < 4) setError('Introduza pelo menos 4 dígitos do PIN.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await authenticateWithPin(selectedUserId, pin);
      if (res.success && res.user) {
        setPin('');
        onLoginSuccess(res.user);
      } else {
        setPin('');
        setError(res.error || 'Falha na autenticação.');
        if (res.lockedRemainingSeconds) {
          setLockSeconds(res.lockedRemainingSeconds);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const metaParts = [tenant?.code || tenantId];
  if (tenant?.address || settings.address) {
    metaParts.push(tenant?.address || settings.address);
  }
  if (tenant?.phone || settings.phone) {
    metaParts.push(tenant?.phone || settings.phone);
  }

  return (
    <div
      className={`min-h-screen flex items-center justify-center p-4 ${
        isDarkTheme ? 'bg-slate-900' : 'bg-slate-50'
      }`}
    >
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <TenantBrandLogo
            name={displayName}
            logoDataUrl={logoDataUrl}
            primaryColor={primaryColor}
            size="md"
          />
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-900 truncate">
              {displayName}
            </h1>
            <p className="text-xs text-slate-500 truncate">
              {metaParts.filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>

        {/* User Selector */}
        <div className="mb-5">
          <label className="block text-xs font-medium text-slate-600 mb-2">
            Seleccione o utilizador
          </label>
          <div className="grid grid-cols-1 gap-2 max-h-40 overflow-y-auto">
            {users.map((u) => {
              const selected = u.id === selectedUserId;
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    setSelectedUserId(u.id);
                    setPin('');
                    setError(null);
                  }}
                  style={
                    selected
                      ? {
                          borderColor: primaryColor,
                          backgroundColor: 'var(--brand-tint)',
                        }
                      : undefined
                  }
                  className={`min-h-[46px] flex items-center justify-between px-3.5 rounded-xl border text-left transition-colors ${
                    selected
                      ? 'text-slate-950 font-semibold'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-sm font-semibold truncate">{u.name}</span>
                  <span className="text-xs text-slate-500 shrink-0 ml-2">
                    {u.role === UserRole.PROPRIETARIA ? 'Proprietária' : 'Vendedor(a)'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* PIN Display */}
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <div className="min-h-[52px] rounded-xl border border-slate-300 bg-slate-50 px-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-slate-400" />
                <span className="text-xl tracking-[0.35em] font-mono-num text-slate-900">
                  {pin ? '•'.repeat(pin.length) : ''}
                </span>
                {!pin && (
                  <span className="text-sm text-slate-400">Introduza o PIN</span>
                )}
              </div>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                className="sr-only"
                aria-label="PIN numérico"
                autoFocus
              />
            </div>
          </div>

          {error && (
            <div className="mb-4 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                {lockSeconds > 0
                  ? `Conta bloqueada temporariamente. Aguarde ${lockSeconds}s.`
                  : error}
              </span>
            </div>
          )}

          {/* Touch Numeric Keypad */}
          <div className="grid grid-cols-3 gap-2.5 mb-4">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={lockSeconds > 0 || loading}
                onClick={() => handleDigit(digit)}
                className="min-h-[52px] rounded-xl border border-slate-200 bg-white text-lg font-semibold text-slate-900 hover:bg-slate-50 active:bg-slate-100 transition-colors tabular-nums"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={handleClear}
              className="min-h-[52px] rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 hover:bg-slate-100"
            >
              Limpar
            </button>
            <button
              type="button"
              disabled={lockSeconds > 0 || loading}
              onClick={() => handleDigit('0')}
              className="min-h-[52px] rounded-xl border border-slate-200 bg-white text-lg font-semibold text-slate-900 hover:bg-slate-50 active:bg-slate-100 tabular-nums"
            >
              0
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleBackspace}
              className="min-h-[52px] rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 flex items-center justify-center"
              aria-label="Apagar dígito"
            >
              <Delete className="h-5 w-5" />
            </button>
          </div>

          <button
            type="submit"
            disabled={loading || lockSeconds > 0 || pin.length < 4}
            style={
              loading || lockSeconds > 0 || pin.length < 4
                ? undefined
                : {backgroundColor: primaryColor}
            }
            className="w-full min-h-[48px] rounded-xl text-white font-semibold text-sm disabled:bg-slate-300 disabled:text-slate-500 transition-opacity hover:opacity-95"
          >
            {loading ? 'A verificar...' : 'Entrar'}
          </button>
        </form>
      </div>
    </div>
  );
}
