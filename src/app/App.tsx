import React, {useCallback, useEffect, useState} from 'react';
import {AppShell} from '../components/layout/AppShell';
import {TenantBrandLogo} from '../components/ui/TenantBrandLogo';
import {ToastProvider} from '../components/ui/ToastProvider';
import {useInactivityLock} from '../hooks/useInactivityLock';
import {
  useActiveTenantId,
  useActiveTenantProfile,
  useTenantSettings,
} from '../hooks/useTenant';
import {AuditLogsPage} from '../modules/audit/AuditLogsPage';
import {DeveloperConsolePage} from '../modules/admin/DeveloperConsolePage';
import {FirstRunSetup} from '../modules/authentication/FirstRunSetup';
import {PinLoginScreen} from '../modules/authentication/PinLoginScreen';
import {BackupPage} from '../modules/backup/BackupPage';
import {CashPage} from '../modules/cash/CashPage';
import {CreditPage} from '../modules/credit/CreditPage';
import {CustomersPage} from '../modules/customers/CustomersPage';
import {DashboardPage} from '../modules/dashboard/DashboardPage';
import {ExpensesPage} from '../modules/expenses/ExpensesPage';
import {InventoryPage} from '../modules/inventory/InventoryPage';
import {ProductsPage} from '../modules/products/ProductsPage';
import {PurchasesPage} from '../modules/purchases/PurchasesPage';
import {ReportsPage} from '../modules/reports/ReportsPage';
import {PosPage} from '../modules/sales/PosPage';
import {SettingsPage} from '../modules/settings/SettingsPage';
import {SuppliersPage} from '../modules/suppliers/SuppliersPage';
import {logAudit} from '../services/audit.service';
import {hasAnyUsers} from '../services/authentication.service';
import {runScheduledBackupCheck} from '../services/backup.service';
import {syncLicenseFromServer} from '../services/license.service';
import {getLocalDeviceConfig, runIncrementalSync} from '../services/sync.service';
import {ensureTenantSetup} from '../services/tenant.service';
import {UserRole} from '../types/enums';
import type {User} from '../types/models';
import {applyTenantTheme} from '../utils/theme';
import {canAccessRoute, type AppRoute} from './routes';

function MerceariaAppInner() {
  const activeTenantId = useActiveTenantId();
  const tenantProfile = useActiveTenantProfile();
  const settings = useTenantSettings();

  const [booting, setBooting] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [lastUserId, setLastUserId] = useState<string | null>(null);
  const [activeRoute, setActiveRoute] = useState<AppRoute>('dashboard');
  const [developerConsoleOpen, setDeveloperConsoleOpen] = useState(false);

  useEffect(() => {
    applyTenantTheme(tenantProfile);
  }, [tenantProfile]);

  useEffect(() => {
    let active = true;
    setBooting(true);
    setCurrentUser(null);
    setLastUserId(null);

    async function init() {
      await ensureTenantSetup(activeTenantId);
      const usersExist = await hasAnyUsers(activeTenantId);
      if (!active) return;
      setNeedsSetup(!usersExist);
      setBooting(false);
    }
    init();

    return () => {
      active = false;
    };
  }, [activeTenantId]);

  // Scheduled multi-tier backups (5m incremental, 21:00 daily, weekly Sunday)
  useEffect(() => {
    if (!currentUser || !settings?.autoBackupEnabled) return;
    const timer = window.setInterval(() => {
      runScheduledBackupCheck(activeTenantId, currentUser).catch(() => {});
    }, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [currentUser, settings?.autoBackupEnabled, activeTenantId]);

  // Automatic incremental sync on connectivity restoration & periodic background interval
  useEffect(() => {
    if (!currentUser) return;
    const attemptSync = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      await syncLicenseFromServer(activeTenantId).catch(() => {});
      const dev = await getLocalDeviceConfig(activeTenantId);
      if (dev && dev.deviceToken && dev.status === 'ACTIVE') {
        await runIncrementalSync(activeTenantId).catch(() => {});
      }
    };
    attemptSync();
    const onOnline = () => {
      attemptSync();
    };
    window.addEventListener('online', onOnline);
    const syncTimer = window.setInterval(attemptSync, 90 * 1000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.clearInterval(syncTimer);
    };
  }, [currentUser, activeTenantId]);

  const handleLock = useCallback(() => {
    if (!currentUser) return;
    setLastUserId(currentUser.id);
    logAudit({
      tenantId: activeTenantId,
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'BLOQUEIO_ECRAN',
      entity: 'User',
      entityId: currentUser.id,
      description: 'Ecrã bloqueado.',
    }).catch(() => {});
    setCurrentUser(null);
  }, [currentUser, activeTenantId]);

  const handleSwitchUser = useCallback(() => {
    setLastUserId(null);
    setCurrentUser(null);
  }, []);

  useInactivityLock(
    Boolean(currentUser),
    settings?.autoLockMinutes ?? 15,
    handleLock
  );

  const handleLoginSuccess = (loggedUser: User) => {
    setCurrentUser(loggedUser);
    setNeedsSetup(false);
    setActiveRoute(
      loggedUser.role === UserRole.PROPRIETARIA ? 'dashboard' : 'sales'
    );
  };

  const handleNavigate = (route: AppRoute) => {
    if (!currentUser) return;
    if (!canAccessRoute(currentUser, route)) {
      setActiveRoute('sales');
      return;
    }
    setActiveRoute(route);
  };

  if (booting || !settings) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center space-y-2.5">
          <TenantBrandLogo
            name={tenantProfile?.commercialName || 'MERCEARIA POS'}
            logoDataUrl={tenantProfile?.logoDataUrl}
            primaryColor={tenantProfile?.primaryColor}
            size="lg"
            className="mx-auto"
          />
          <p className="text-sm font-medium text-slate-600">
            A carregar {tenantProfile?.commercialName || 'MERCEARIA POS'}...
          </p>
        </div>
      </div>
    );
  }

  if (needsSetup) {
    return <FirstRunSetup tenantId={activeTenantId} onComplete={handleLoginSuccess} />;
  }

  if (!currentUser) {
    return (
      <PinLoginScreen
        settings={settings}
        tenant={tenantProfile}
        preselectedUserId={lastUserId}
        onLoginSuccess={handleLoginSuccess}
      />
    );
  }

  const effectiveRoute = canAccessRoute(currentUser, activeRoute)
    ? activeRoute
    : 'sales';

  if (developerConsoleOpen) {
    return <DeveloperConsolePage onClose={() => setDeveloperConsoleOpen(false)} />;
  }

  return (
    <AppShell
      user={currentUser}
      settings={settings}
      tenant={tenantProfile}
      activeRoute={effectiveRoute}
      onNavigate={handleNavigate}
      onLock={handleLock}
      onSwitchUser={handleSwitchUser}
    >
      {effectiveRoute === 'dashboard' && (
        <DashboardPage
          settings={settings}
          tenant={tenantProfile}
          onNavigate={handleNavigate}
        />
      )}
      {effectiveRoute === 'sales' && (
        <PosPage
          user={currentUser}
          settings={settings}
          tenant={tenantProfile}
          onGoToCash={() => handleNavigate('cash')}
        />
      )}
      {effectiveRoute === 'products' && (
        <ProductsPage user={currentUser} settings={settings} />
      )}
      {effectiveRoute === 'inventory' && (
        <InventoryPage user={currentUser} settings={settings} />
      )}
      {effectiveRoute === 'cash' && <CashPage user={currentUser} />}
      {effectiveRoute === 'customers' && (
        <CustomersPage user={currentUser} settings={settings} />
      )}
      {effectiveRoute === 'credit' && <CreditPage user={currentUser} />}
      {effectiveRoute === 'suppliers' && <SuppliersPage user={currentUser} />}
      {effectiveRoute === 'purchases' && <PurchasesPage user={currentUser} />}
      {effectiveRoute === 'expenses' && <ExpensesPage user={currentUser} />}
      {effectiveRoute === 'reports' && (
        <ReportsPage user={currentUser} settings={settings} tenant={tenantProfile} />
      )}
      {effectiveRoute === 'backup' && (
        <BackupPage
          user={currentUser}
          settings={settings}
          onAfterRestore={() => {
            setCurrentUser(null);
            setLastUserId(null);
          }}
        />
      )}
      {effectiveRoute === 'audit' && <AuditLogsPage />}
      {effectiveRoute === 'settings' && (
        <SettingsPage
          user={currentUser}
          settings={settings}
          tenant={tenantProfile}
          onOpenDeveloperConsole={() => setDeveloperConsoleOpen(true)}
        />
      )}
    </AppShell>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <MerceariaAppInner />
    </ToastProvider>
  );
}
