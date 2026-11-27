import React, {useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {TenantBrandLogo} from '../../components/ui/TenantBrandLogo';
import {db, DEFAULT_TENANT_ID} from '../../database/db';
import {installDemoData} from '../../database/seed';
import {setupInitialOwner} from '../../services/authentication.service';
import {ensureTenantSetup, getActiveTenantId} from '../../services/tenant.service';
import type {User} from '../../types/models';
import {BRAND_COLOR_PRESETS} from '../../utils/theme';
import {userSetupSchema} from '../../utils/validation';

interface FirstRunSetupProps {
  tenantId?: string;
  onComplete: (owner: User) => void;
}

export function FirstRunSetup({tenantId, onComplete}: FirstRunSetupProps) {
  const effectiveTenantId = tenantId || getActiveTenantId() || DEFAULT_TENANT_ID;
  const [storeName, setStoreName] = useState('Minha Mercearia');
  const [nuit, setNuit] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('Maputo, Moçambique');
  const [selectedPresetIdx, setSelectedPresetIdx] = useState(0);
  const [ownerName, setOwnerName] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [installDemo, setInstallDemo] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedBrand = BRAND_COLOR_PRESETS[selectedPresetIdx] || BRAND_COLOR_PRESETS[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = userSetupSchema.safeParse({
      name: ownerName,
      pin,
      confirmPin,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Verifique os dados inseridos.');
      return;
    }

    setSubmitting(true);
    try {
      const {settings} = await ensureTenantSetup(effectiveTenantId);
      const now = new Date().toISOString();
      const cleanName = storeName.trim() || 'Minha Mercearia';

      await db.settings.update(settings.id, {
        storeName: cleanName,
        nuit: nuit.trim(),
        phone: phone.trim(),
        address: address.trim() || 'Maputo, Moçambique',
        updatedAt: now,
      });

      await db.tenantProfiles.update(effectiveTenantId, {
        commercialName: cleanName,
        legalName: cleanName,
        ownerName: parsed.data.name.trim(),
        nuit: nuit.trim(),
        phone: phone.trim(),
        address: address.trim() || 'Maputo, Moçambique',
        primaryColor: selectedBrand.primary,
        secondaryColor: selectedBrand.secondary,
        updatedAt: now,
      });

      const owner = await setupInitialOwner(
        parsed.data.name,
        parsed.data.pin,
        effectiveTenantId
      );
      if (installDemo) {
        await installDemoData(owner.id, owner.name, effectiveTenantId);
      }
      onComplete(owner);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao configurar conta inicial.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <TenantBrandLogo
            name={storeName || 'MERCEARIA POS'}
            primaryColor={selectedBrand.primary}
            size="lg"
          />
          <div>
            <h1 className="text-xl font-bold text-slate-900">MERCEARIA POS</h1>
            <p className="text-sm text-slate-500">
              Configuração inicial offline-first · {effectiveTenantId}
            </p>
          </div>
        </div>

        <div className="mb-6 rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-sm text-emerald-900 flex gap-3">
          <ShieldCheck className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Crie o PIN da Proprietária</p>
            <p className="text-emerald-800 text-xs mt-1 leading-relaxed">
              O sistema não possui senhas padrão nem portas traseiras. O seu PIN é guardado com encriptação criptográfica local neste dispositivo.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Nome da Mercearia *
              </label>
              <input
                type="text"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                placeholder="Ex.: Mercearia Estrela"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                NUIT (opcional)
              </label>
              <input
                type="text"
                value={nuit}
                onChange={(e) => setNuit(e.target.value)}
                placeholder="Ex.: 400123456"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Telefone (opcional)
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Ex.: 84 000 0000"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Endereço
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Bairro, Cidade"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Cor da Marca
            </label>
            <div className="flex flex-wrap gap-2">
              {BRAND_COLOR_PRESETS.map((preset, idx) => {
                const active = idx === selectedPresetIdx;
                return (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => setSelectedPresetIdx(idx)}
                    className={`min-h-[38px] px-3 rounded-xl border text-xs font-medium flex items-center gap-2 transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-100 text-slate-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 rounded-full shrink-0"
                      style={{backgroundColor: preset.primary}}
                    />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Nome da Proprietária *
            </label>
            <input
              type="text"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              placeholder="Ex.: Rosa Tembe"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                PIN de Acesso (4 a 8 dígitos) *
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base tracking-widest font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Confirmar PIN *
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base tracking-widest font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
            <input
              type="checkbox"
              checked={installDemo}
              onChange={(e) => setInstallDemo(e.target.checked)}
              className="mt-1 h-4 w-4 accent-emerald-700 rounded"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              <strong>Instalar produtos de DEMONSTRAÇÃO</strong> (Arroz, Açúcar, Óleo, Farinha, etc.) marcados como <span className="font-mono">[DEMO]</span> para testar imediatamente. Poderá removê-los em Configurações.
            </span>
          </label>

          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-xl text-white font-semibold text-sm disabled:opacity-60 transition-opacity"
            style={{backgroundColor: selectedBrand.primary}}
          >
            {submitting ? 'A configurar sistema...' : 'Concluir Configuração e Entrar'}
          </button>
        </form>
      </div>
    </div>
  );
}
