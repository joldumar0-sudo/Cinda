import React, {useEffect, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {
  ArrowRightLeft,
  Building2,
  KeyRound,
  Palette,
  Plus,
  Save,
  Shield,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {ConfirmDialog} from '../../components/ui/ConfirmDialog';
import {Modal} from '../../components/ui/Modal';
import {PWAInstallButton} from '../../components/ui/PWAInstallButton';
import {TenantBrandLogo} from '../../components/ui/TenantBrandLogo';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {installDemoData, removeDemoData} from '../../database/seed';
import {logAudit} from '../../services/audit.service';
import {
  createUserAccount,
  DEFAULT_SELLER_PERMISSIONS,
  ROLE_LABELS,
  ROLE_PERMISSION_PRESETS,
  updateUserPermissionsAndStatus,
  updateUserPin,
} from '../../services/authentication.service';
import {
  createLocalTenant,
  getTenantSettings,
  listTenants,
  switchActiveTenant,
  updateTenantBranding,
} from '../../services/tenant.service';
import {SyncStatus, UserRole} from '../../types/enums';
import type {StoreSettings, TenantProfile, User, UserPermissions} from '../../types/models';
import {centsToMt, mtToCents} from '../../utils/currency';
import {generateUUID} from '../../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';
import {BRAND_COLOR_PRESETS} from '../../utils/theme';
import {pinSchema} from '../../utils/validation';
import {PlatformManagementPanels} from './PlatformManagementPanels';

interface SettingsPageProps {
  user: User;
  settings: StoreSettings;
  tenant?: TenantProfile;
  onOpenDeveloperConsole?: () => void;
}

export function SettingsPage({
  user,
  settings,
  tenant,
  onOpenDeveloperConsole,
}: SettingsPageProps) {
  const {showToast} = useToast();
  const tenantId = tenant?.id || resolveTenantId(user);

  const users = useLiveQuery(
    () => db.users.filter((u) => belongsToTenant(u, tenantId)).toArray(),
    [tenantId]
  );
  const categories = useLiveQuery(
    () =>
      db.categories
        .filter((c) => belongsToTenant(c, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const tenants = useLiveQuery(() => listTenants(), []);

  // Branding & Company Identity Form
  const [commercialName, setCommercialName] = useState(
    tenant?.commercialName || settings.storeName
  );
  const [legalName, setLegalName] = useState(
    tenant?.legalName || settings.storeName
  );
  const [ownerName, setOwnerName] = useState(tenant?.ownerName || user.name);
  const [address, setAddress] = useState(tenant?.address || settings.address);
  const [phone, setPhone] = useState(tenant?.phone || settings.phone);
  const [email, setEmail] = useState(tenant?.email || '');
  const [nuit, setNuit] = useState(tenant?.nuit || settings.nuit);
  const [logoDataUrl, setLogoDataUrl] = useState(
    tenant?.logoDataUrl || settings.logoDataUrl || ''
  );
  const [primaryColor, setPrimaryColor] = useState(
    tenant?.primaryColor || '#047857'
  );
  const [secondaryColor, setSecondaryColor] = useState(
    tenant?.secondaryColor || '#0f172a'
  );
  const [theme, setTheme] = useState<'light' | 'dark'>(
    tenant?.theme || 'light'
  );
  const [receiptHeader, setReceiptHeader] = useState(
    tenant?.receiptHeaderMessage || ''
  );
  const [receiptFooter, setReceiptFooter] = useState(
    tenant?.receiptFooterMessage || settings.receiptFooterMessage
  );
  const [printConfig, setPrintConfig] = useState<'58mm' | '80mm' | 'A4'>(
    tenant?.printConfig || (settings.printerWidth === '58mm' ? '58mm' : '80mm')
  );

  // Operational Rules Form
  const [allowNegativeStock, setAllowNegativeStock] = useState(
    settings.allowNegativeStock
  );
  const [requireOpenCash, setRequireOpenCash] = useState(
    settings.requireOpenCashForSale
  );
  const [creditLimitStr, setCreditLimitStr] = useState(
    settings.defaultCreditLimitCents !== null
      ? centsToMt(settings.defaultCreditLimitCents).toFixed(2)
      : ''
  );
  const [expiryAlertDays, setExpiryAlertDays] = useState<7 | 15 | 30 | 60>(
    settings.expiryAlertDays
  );
  const [autoLockMinutes, setAutoLockMinutes] = useState(settings.autoLockMinutes);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(
    settings.autoBackupEnabled
  );

  useEffect(() => {
    setCommercialName(tenant?.commercialName || settings.storeName);
    setLegalName(tenant?.legalName || settings.storeName);
    setOwnerName(tenant?.ownerName || user.name);
    setAddress(tenant?.address || settings.address);
    setPhone(tenant?.phone || settings.phone);
    setEmail(tenant?.email || '');
    setNuit(tenant?.nuit || settings.nuit);
    setLogoDataUrl(tenant?.logoDataUrl || settings.logoDataUrl || '');
    setPrimaryColor(tenant?.primaryColor || '#047857');
    setSecondaryColor(tenant?.secondaryColor || '#0f172a');
    setTheme(tenant?.theme || 'light');
    setReceiptHeader(tenant?.receiptHeaderMessage || '');
    setReceiptFooter(
      tenant?.receiptFooterMessage || settings.receiptFooterMessage
    );
    setPrintConfig(
      tenant?.printConfig || (settings.printerWidth === '58mm' ? '58mm' : '80mm')
    );
    setAllowNegativeStock(settings.allowNegativeStock);
    setRequireOpenCash(settings.requireOpenCashForSale);
    setCreditLimitStr(
      settings.defaultCreditLimitCents !== null
        ? centsToMt(settings.defaultCreditLimitCents).toFixed(2)
        : ''
    );
    setExpiryAlertDays(settings.expiryAlertDays);
    setAutoLockMinutes(settings.autoLockMinutes);
    setAutoBackupEnabled(settings.autoBackupEnabled);
  }, [tenant, settings, user.name]);

  // Category creation
  const [newCategoryName, setNewCategoryName] = useState('');

  // User management modals
  const [newUserOpen, setNewUserOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>(UserRole.VENDEDOR);
  const [newUserPin, setNewUserPin] = useState('');
  const [newSellerPerms, setNewSellerPerms] = useState<UserPermissions>({
    ...DEFAULT_SELLER_PERMISSIONS,
  });

  const [pinTargetUser, setPinTargetUser] = useState<User | null>(null);
  const [resetPinValue, setResetPinValue] = useState('');

  const [confirmRemoveDemo, setConfirmRemoveDemo] = useState(false);

  // New Local Tenant Modal
  const [newTenantOpen, setNewTenantOpen] = useState(false);
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantLegalName, setNewTenantLegalName] = useState('');
  const [newTenantOwnerName, setNewTenantOwnerName] = useState('');
  const [newTenantOwnerPin, setNewTenantOwnerPin] = useState('');
  const [newTenantNuit, setNewTenantNuit] = useState('');
  const [newTenantPhone, setNewTenantPhone] = useState('');
  const [newTenantAddress, setNewTenantAddress] = useState('');
  const [newTenantColor, setNewTenantColor] = useState(BRAND_COLOR_PRESETS[0].primary);
  const [creatingTenant, setCreatingTenant] = useState(false);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 500 * 1024) {
      showToast('O logotipo deve ter no máximo 500 KB.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setLogoDataUrl(String(reader.result || ''));
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateTenantBranding(user, tenantId, {
        commercialName: commercialName.trim() || 'Minha Mercearia',
        legalName: legalName.trim() || commercialName.trim() || 'Minha Mercearia',
        ownerName: ownerName.trim(),
        nuit: nuit.trim(),
        address: address.trim(),
        phone: phone.trim(),
        email: email.trim(),
        logoDataUrl: logoDataUrl || undefined,
        primaryColor,
        secondaryColor,
        theme,
        receiptHeaderMessage: receiptHeader.trim(),
        receiptFooterMessage: receiptFooter.trim(),
        printConfig,
      });
      showToast('Identidade visual e dados da empresa actualizados.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar identidade.', 'error');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const now = new Date().toISOString();
      const targetSettings = (await getTenantSettings(tenantId)) || settings;
      await db.settings.update(targetSettings.id, {
        allowNegativeStock,
        requireOpenCashForSale: requireOpenCash,
        defaultCreditLimitCents: creditLimitStr.trim()
          ? mtToCents(creditLimitStr)
          : null,
        expiryAlertDays,
        autoLockMinutes,
        autoBackupEnabled,
        printerWidth: printConfig === '58mm' ? '58mm' : '80mm',
        updatedAt: now,
      });

      await logAudit({
        tenantId,
        userId: user.id,
        userName: user.name,
        action: 'ALTERAR_CONFIGURACAO',
        entity: 'Settings',
        entityId: targetSettings.id,
        description: 'Regras operacionais da mercearia actualizadas.',
      });

      showToast('Regras operacionais guardadas com sucesso.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar.', 'error');
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategoryName.trim();
    if (!clean) return;
    const duplicate = (categories || []).some(
      (c) => c.name.toLowerCase() === clean.toLowerCase()
    );
    if (duplicate) {
      showToast('Já existe uma categoria com esse nome nesta mercearia.', 'error');
      return;
    }
    const now = new Date().toISOString();
    await db.categories.add({
      id: generateUUID(),
      tenantId,
      name: clean,
      active: true,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    });
    setNewCategoryName('');
    showToast('Categoria adicionada.', 'success');
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPin = pinSchema.safeParse(newUserPin);
    if (!parsedPin.success) {
      showToast(parsedPin.error.issues[0]?.message || 'PIN inválido.', 'error');
      return;
    }
    try {
      await createUserAccount(user, {
        name: newUserName,
        role: newUserRole,
        pin: parsedPin.data,
        permissions:
          newUserRole !== UserRole.PROPRIETARIA ? newSellerPerms : undefined,
      });
      showToast('Utilizador criado com sucesso.', 'success');
      setNewUserOpen(false);
      setNewUserName('');
      setNewUserPin('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar utilizador.', 'error');
    }
  };

  const handleUpdatePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTargetUser) return;
    const parsedPin = pinSchema.safeParse(resetPinValue);
    if (!parsedPin.success) {
      showToast(parsedPin.error.issues[0]?.message || 'PIN inválido.', 'error');
      return;
    }
    try {
      await updateUserPin(user, pinTargetUser.id, parsedPin.data);
      showToast(`PIN actualizado para ${pinTargetUser.name}.`, 'success');
      setPinTargetUser(null);
      setResetPinValue('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao alterar PIN.', 'error');
    }
  };

  const handleInstallDemo = async () => {
    await installDemoData(user.id, user.name, tenantId);
    showToast('Produtos de DEMONSTRAÇÃO instalados.', 'success');
  };

  const handleRemoveDemo = async () => {
    const count = await removeDemoData(tenantId);
    setConfirmRemoveDemo(false);
    showToast(
      `Dados de demonstração removidos (${count} produtos apagados; itens com vendas foram desactivados).`,
      'info'
    );
  };

  const handleSwitchTenant = async (targetId: string) => {
    if (targetId === tenantId) return;
    try {
      const switched = await switchActiveTenant(targetId);
      showToast(`A alternar para ${switched.commercialName}...`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao trocar empresa.', 'error');
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingTenant(true);
    try {
      const res = await createLocalTenant({
        commercialName: newTenantName,
        legalName: newTenantLegalName || undefined,
        ownerName: newTenantOwnerName,
        ownerPin: newTenantOwnerPin,
        nuit: newTenantNuit,
        phone: newTenantPhone,
        address: newTenantAddress,
        primaryColor: newTenantColor,
      });
      setNewTenantOpen(false);
      setNewTenantName('');
      setNewTenantLegalName('');
      setNewTenantOwnerName('');
      setNewTenantOwnerPin('');
      setNewTenantNuit('');
      setNewTenantPhone('');
      setNewTenantAddress('');
      showToast(
        `Mercearia ${res.tenant.commercialName} (${res.tenant.code}) criada com sucesso.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar mercearia.', 'error');
    } finally {
      setCreatingTenant(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Brand & Company Identity */}
      <form
        onSubmit={handleSaveBranding}
        className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-3">
            <TenantBrandLogo
              name={commercialName || 'Mercearia'}
              logoDataUrl={logoDataUrl || undefined}
              primaryColor={primaryColor}
              size="md"
            />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Identidade Visual e Dados da Empresa
              </h2>
              <p className="text-xs text-slate-500">
                Código da empresa: <span className="font-mono font-semibold">{tenant?.code || tenantId}</span>
              </p>
            </div>
          </div>
          <PWAInstallButton compact />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome Comercial *
            </label>
            <input
              type="text"
              value={commercialName}
              onChange={(e) => setCommercialName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Razão Social / Nome Legal
            </label>
            <input
              type="text"
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Responsável / Proprietária
            </label>
            <input
              type="text"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              NUIT
            </label>
            <input
              type="text"
              value={nuit}
              onChange={(e) => setNuit(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Telefone
            </label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Email (para notificações e cópias)
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="mercearia@exemplo.co.mz"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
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
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Logotipo (máx. 500 KB)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="file"
                accept="image/*"
                onChange={handleLogoUpload}
                className="block w-full text-xs text-slate-600 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-700"
              />
              {logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setLogoDataUrl('')}
                  className="text-xs text-red-600 hover:underline shrink-0"
                >
                  Remover
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Visual Theme & Colors */}
        <div className="pt-3 border-t border-slate-200 space-y-3">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-slate-600" />
            <span className="text-xs font-semibold text-slate-800">
              Cores e Tema da Barra Lateral
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {BRAND_COLOR_PRESETS.map((preset) => {
              const active =
                primaryColor.toLowerCase() === preset.primary.toLowerCase();
              return (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    setPrimaryColor(preset.primary);
                    setSecondaryColor(preset.secondary);
                  }}
                  className={`min-h-[38px] px-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
                    active
                      ? 'border-slate-900 bg-slate-100 text-slate-900 font-semibold'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full"
                    style={{backgroundColor: preset.primary}}
                  />
                  <span>{preset.name}</span>
                </button>
              );
            })}
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 border border-slate-200 rounded-xl px-3 min-h-[38px] cursor-pointer">
              <span>Personalizada:</span>
              <input
                type="color"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                className="h-5 w-7 border-0 bg-transparent cursor-pointer"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tema do Menu
              </label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="light">Claro (Padrão)</option>
                <option value="dark">Escuro (Menu e Ecrã PIN)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Formato Padrão de Impressão
              </label>
              <select
                value={printConfig}
                onChange={(e) =>
                  setPrintConfig(e.target.value as '58mm' | '80mm' | 'A4')
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="80mm">80 mm (Térmica padrão)</option>
                <option value="58mm">58 mm (Mini térmica)</option>
                <option value="A4">A4 (Impressora normal)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Cabeçalho do Recibo (opcional)
              </label>
              <input
                type="text"
                value={receiptHeader}
                onChange={(e) => setReceiptHeader(e.target.value)}
                placeholder="Ex.: Produtos frescos todos os dias"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Rodapé do Recibo
            </label>
            <input
              type="text"
              value={receiptFooter}
              onChange={(e) => setReceiptFooter(e.target.value)}
              className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            style={{backgroundColor: primaryColor}}
            className="min-h-[44px] px-5 rounded-xl text-white text-sm font-semibold hover:opacity-95 flex items-center gap-2"
          >
            <Save className="h-4 w-4" />
            <span>Guardar Identidade da Empresa</span>
          </button>
        </div>
      </form>

      {/* Operational Rules */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
      >
        <h2 className="text-base font-semibold text-slate-900 border-b border-slate-200 pb-3">
          Regras Operacionais do POS
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Limite de Crédito Padrão (MT)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={creditLimitStr}
              onChange={(e) => setCreditLimitStr(e.target.value)}
              placeholder="Sem limite"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Alerta de Validade
            </label>
            <select
              value={expiryAlertDays}
              onChange={(e) =>
                setExpiryAlertDays(Number(e.target.value) as 7 | 15 | 30 | 60)
              }
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={7}>7 dias antes</option>
              <option value={15}>15 dias antes</option>
              <option value={30}>30 dias antes</option>
              <option value={60}>60 dias antes</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Bloqueio Automático
            </label>
            <select
              value={autoLockMinutes}
              onChange={(e) => setAutoLockMinutes(Number(e.target.value))}
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={5}>5 minutos</option>
              <option value={10}>10 minutos</option>
              <option value={15}>15 minutos</option>
              <option value={30}>30 minutos</option>
              <option value={0}>Desactivado</option>
            </select>
          </div>
        </div>

        <div className="space-y-2.5 pt-1">
          <label className="flex items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={requireOpenCash}
              onChange={(e) => setRequireOpenCash(e.target.checked)}
              className="h-4 w-4 accent-emerald-700"
            />
            <span>Exigir caixa aberto para registar vendas (recomendado)</span>
          </label>
          <label className="flex items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={allowNegativeStock}
              onChange={(e) => setAllowNegativeStock(e.target.checked)}
              className="h-4 w-4 accent-emerald-700"
            />
            <span>Permitir venda com stock negativo (venda sem stock disponível)</span>
          </label>
          <label className="flex items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={autoBackupEnabled}
              onChange={(e) => setAutoBackupEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-700"
            />
            <span>Activar cópia de segurança automática local a cada 30 minutos</span>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="min-h-[44px] px-5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 flex items-center gap-2"
          >
            <Save className="h-4 w-4" />
            <span>Guardar Regras Operacionais</span>
          </button>
        </div>
      </form>

      {/* Local Multi-Tenant Companies */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Building2 className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Empresas Locais (Multiempresa)
              </h2>
              <p className="text-xs text-slate-500">
                Cada mercearia mantém produtos, vendas, clientes, utilizadores e cópias de segurança totalmente isolados.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNewTenantOpen(true)}
            style={{backgroundColor: primaryColor}}
            className="min-h-[42px] px-4 rounded-xl text-white text-xs font-semibold hover:opacity-95 flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Nova Mercearia</span>
          </button>
        </div>

        <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
          {(tenants || []).map((t) => {
            const isCurrent = t.id === tenantId;
            return (
              <div
                key={t.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <TenantBrandLogo
                    name={t.commercialName}
                    logoDataUrl={t.logoDataUrl}
                    primaryColor={t.primaryColor}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {t.commercialName}{' '}
                      <span className="font-mono text-xs text-slate-500 font-normal">
                        ({t.code})
                      </span>
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {[
                        t.nuit ? `NUIT ${t.nuit}` : '',
                        t.address,
                        t.phone,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Sem dados fiscais'}
                    </p>
                  </div>
                </div>
                {isCurrent ? (
                  <span className="text-xs font-semibold text-emerald-700 shrink-0">
                    Empresa Activa
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSwitchTenant(t.id)}
                    className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    <span>Alternar para Esta Empresa</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Users & Permissions */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Utilizadores e Permissões ({tenant?.code || tenantId})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setNewUserOpen(true)}
            style={{backgroundColor: primaryColor}}
            className="min-h-[44px] px-4 rounded-xl text-white text-sm font-semibold hover:opacity-95 flex items-center gap-2"
          >
            <UserPlus className="h-4 w-4" />
            <span>Novo Utilizador</span>
          </button>
        </div>

        <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
          {(users || []).map((u) => (
            <div
              key={u.id}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {u.name} ·{' '}
                  <span className="text-emerald-700">
                    {ROLE_LABELS[u.role] || u.role}
                  </span>
                </p>
                <p className="text-xs text-slate-500">
                  Estado: {u.active ? 'Activo' : 'Inactivo'}
                  {u.role !== UserRole.PROPRIETARIA &&
                    ` · Caixa: ${u.permissions.canOpenCash ? 'Sim' : 'Não'} · Stock: ${u.permissions.canManageStock ? 'Sim' : 'Não'} · Relatórios: ${u.permissions.canViewReports ? 'Sim' : 'Não'}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPinTargetUser(u)}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Alterar PIN</span>
                </button>
                {u.id !== user.id && (
                  <button
                    type="button"
                    onClick={() =>
                      updateUserPermissionsAndStatus(user, u.id, {active: !u.active})
                    }
                    className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {u.active ? 'Desactivar' : 'Activar'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Categories & Demo Data */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Categorias de Produtos
          </h3>
          <form onSubmit={handleAddCategory} className="flex gap-2">
            <input
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="Nova categoria..."
              className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 flex items-center gap-1.5"
            >
              <Plus className="h-4 w-4" />
              <span>Adicionar</span>
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {(categories || []).map((c) => (
              <span
                key={c.id}
                className="text-xs text-slate-700 bg-slate-100 px-3 py-1.5 rounded-lg"
              >
                {c.name}
              </span>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Dados de Demonstração
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Os dados de demonstração permitem testar vendas, stock e fiado com produtos fictícios marcados como <span className="font-mono">[DEMO]</span> sem afectar as configurações reais desta mercearia.
          </p>
          <div className="flex flex-wrap gap-2.5 pt-1">
            {!settings.demoInstalled ? (
              <button
                type="button"
                onClick={handleInstallDemo}
                className="min-h-[42px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
              >
                Instalar Dados de Demonstração
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmRemoveDemo(true)}
                className="min-h-[42px] px-4 rounded-xl border border-red-300 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100 flex items-center gap-1.5"
              >
                <Trash2 className="h-4 w-4" />
                <span>Remover Dados de Demonstração</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Platform Sync, Devices, Licensing, Updates & Support Sessions */}
      <PlatformManagementPanels
        user={user}
        tenant={tenant}
        tenantId={tenantId}
        onOpenDeveloperConsole={() => onOpenDeveloperConsole?.()}
      />

      {/* Create Local Tenant Modal */}
      <Modal
        open={newTenantOpen}
        onClose={() => setNewTenantOpen(false)}
        title="Registar Nova Mercearia"
        subtitle="Cria uma nova empresa isolada neste dispositivo"
        size="md"
      >
        <form onSubmit={handleCreateTenant} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nome Comercial *
              </label>
              <input
                type="text"
                value={newTenantName}
                onChange={(e) => setNewTenantName(e.target.value)}
                placeholder="Ex.: Mercearia Bairro Central"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
                required
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Razão Social (opcional)
              </label>
              <input
                type="text"
                value={newTenantLegalName}
                onChange={(e) => setNewTenantLegalName(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nome da Proprietária *
              </label>
              <input
                type="text"
                value={newTenantOwnerName}
                onChange={(e) => setNewTenantOwnerName(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                PIN Inicial da Proprietária (4-8 dígitos) *
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={newTenantOwnerPin}
                onChange={(e) => setNewTenantOwnerPin(e.target.value.replace(/\D/g, ''))}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                NUIT (opcional)
              </label>
              <input
                type="text"
                value={newTenantNuit}
                onChange={(e) => setNewTenantNuit(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Telefone (opcional)
              </label>
              <input
                type="text"
                value={newTenantPhone}
                onChange={(e) => setNewTenantPhone(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Endereço
              </label>
              <input
                type="text"
                value={newTenantAddress}
                onChange={(e) => setNewTenantAddress(e.target.value)}
                placeholder="Maputo, Moçambique"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Cor da Marca
            </label>
            <div className="flex flex-wrap gap-2">
              {BRAND_COLOR_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => setNewTenantColor(p.primary)}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs flex items-center gap-1.5 ${
                    newTenantColor === p.primary
                      ? 'border-slate-900 bg-slate-100 font-semibold'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{backgroundColor: p.primary}}
                  />
                  <span>{p.name}</span>
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={creatingTenant}
            style={{backgroundColor: newTenantColor}}
            className="w-full min-h-[46px] rounded-xl text-white text-sm font-semibold hover:opacity-95 disabled:opacity-60"
          >
            {creatingTenant ? 'A criar empresa...' : 'Criar Nova Mercearia'}
          </button>
        </form>
      </Modal>

      {/* Create User Modal */}
      <Modal
        open={newUserOpen}
        onClose={() => setNewUserOpen(false)}
        title="Novo Utilizador"
        size="md"
      >
        <form onSubmit={handleCreateUser} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome *
            </label>
            <input
              type="text"
              value={newUserName}
              onChange={(e) => setNewUserName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Função
              </label>
              <select
                value={newUserRole}
                onChange={(e) => {
                  const nextRole = e.target.value as UserRole;
                  setNewUserRole(nextRole);
                  setNewSellerPerms({...ROLE_PERMISSION_PRESETS[nextRole]});
                }}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value={UserRole.VENDEDOR}>Vendedor(a)</option>
                <option value={UserRole.CAIXA}>Caixa</option>
                <option value={UserRole.ARMAZEM}>Armazém</option>
                <option value={UserRole.SUPERVISOR}>Supervisor(a)</option>
                <option value={UserRole.GESTOR}>Gestor(a)</option>
                <option value={UserRole.PROPRIETARIA}>Proprietária</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                PIN (4 a 8 dígitos) *
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={newUserPin}
                onChange={(e) => setNewUserPin(e.target.value.replace(/\D/g, ''))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base font-mono-num"
                required
              />
            </div>
          </div>

          {newUserRole !== UserRole.PROPRIETARIA && (
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2 text-xs">
              <p className="font-semibold text-slate-800">
                Permissões ({ROLE_LABELS[newUserRole]})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newSellerPerms.canSell}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canSell: e.target.checked}))
                    }
                  />
                  <span>Efectuar vendas no POS</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newSellerPerms.canApplyDiscount}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canApplyDiscount: e.target.checked}))
                    }
                  />
                  <span>Aplicar descontos sem PIN</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={newSellerPerms.canOpenCash}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canOpenCash: e.target.checked}))
                    }
                  />
                  <span>Abrir / fechar caixa</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canManageProducts)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canManageProducts: e.target.checked}))
                    }
                  />
                  <span>Gerir produtos e preços</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canManageStock)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canManageStock: e.target.checked}))
                    }
                  />
                  <span>Ajustar e controlar stock</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canManageCustomersCredit)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({
                        ...p,
                        canManageCustomersCredit: e.target.checked,
                        canCreateCustomerOnSale: e.target.checked,
                      }))
                    }
                  />
                  <span>Gerir clientes e fiado</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canManageSuppliersPurchases)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({
                        ...p,
                        canManageSuppliersPurchases: e.target.checked,
                      }))
                    }
                  />
                  <span>Fornecedores e compras</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canManageExpenses)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canManageExpenses: e.target.checked}))
                    }
                  />
                  <span>Registar despesas</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(newSellerPerms.canViewReports)}
                    onChange={(e) =>
                      setNewSellerPerms((p) => ({...p, canViewReports: e.target.checked}))
                    }
                  />
                  <span>Consultar relatórios</span>
                </label>
              </div>
            </div>
          )}

          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Criar Utilizador
          </button>
        </form>
      </Modal>

      {/* Change PIN Modal */}
      <Modal
        open={!!pinTargetUser}
        onClose={() => setPinTargetUser(null)}
        title={`Alterar PIN — ${pinTargetUser?.name || ''}`}
        size="sm"
      >
        <form onSubmit={handleUpdatePin} className="space-y-4">
          <input
            type="password"
            inputMode="numeric"
            maxLength={8}
            value={resetPinValue}
            onChange={(e) => setResetPinValue(e.target.value.replace(/\D/g, ''))}
            placeholder="Novo PIN (4 a 8 dígitos)"
            className="w-full min-h-[46px] px-4 rounded-xl border border-slate-300 text-center text-lg font-mono-num"
            required
          />
          <button
            type="submit"
            className="w-full min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Guardar Novo PIN
          </button>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmRemoveDemo}
        onClose={() => setConfirmRemoveDemo(false)}
        onConfirm={handleRemoveDemo}
        title="Remover Dados de Demonstração"
        description="Os produtos de demonstração sem vendas serão apagados. Produtos de demonstração que já tenham vendas registadas serão apenas desactivados para preservar a integridade dos relatórios."
        confirmLabel="Remover Demonstração"
        danger
      />
    </div>
  );
}
