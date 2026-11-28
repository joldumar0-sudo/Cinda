import React, {useState} from 'react';
import {
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardList,
  CreditCard,
  DatabaseBackup,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShoppingBag,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import {APP_ROUTES, canAccessRoute, type AppRoute} from '../../app/routes';
import {useOnlineStatus} from '../../hooks/useOnlineStatus';
import {ROLE_LABELS} from '../../services/authentication.service';
import {UserRole} from '../../types/enums';
import type {StoreSettings, TenantProfile, User} from '../../types/models';
import {PWAInstallButton} from '../ui/PWAInstallButton';
import {TenantBrandLogo} from '../ui/TenantBrandLogo';

interface AppShellProps {
  user: User;
  settings: StoreSettings;
  tenant?: TenantProfile;
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onLock: () => void;
  onSwitchUser: () => void;
  children: React.ReactNode;
}

const ROUTE_ICONS: Record<AppRoute, React.ComponentType<{className?: string}>> = {
  dashboard: LayoutDashboard,
  sales: ShoppingCart,
  cash: Wallet,
  products: Package,
  inventory: Boxes,
  customers: Users,
  credit: CreditCard,
  suppliers: Truck,
  purchases: ShoppingBag,
  expenses: Receipt,
  reports: BarChart3,
  backup: DatabaseBackup,
  audit: ClipboardList,
  settings: Settings,
};

export function AppShell({
  user,
  settings,
  tenant,
  activeRoute,
  onNavigate,
  onLock,
  onSwitchUser,
  children,
}: AppShellProps) {
  const isOnline = useOnlineStatus();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const visibleRoutes = APP_ROUTES.filter((r) => canAccessRoute(user, r.id));
  const currentMeta = APP_ROUTES.find((r) => r.id === activeRoute);

  const displayName = tenant?.commercialName || settings.storeName;
  const logoDataUrl = tenant?.logoDataUrl || settings.logoDataUrl;
  const primaryColor = tenant?.primaryColor || '#047857';
  const tenantCode = tenant?.code || settings.tenantId || 'MERC_0001';
  const isDarkSidebar = tenant?.theme === 'dark';

  // Mobile bottom tabs: up to 4 primary actions + More button if owner
  const hasMoreMenu = visibleRoutes.length > 4 || user.role === UserRole.PROPRIETARIA;
  const mobilePrimaryRoutes: AppRoute[] =
    user.role === UserRole.PROPRIETARIA
      ? ['dashboard', 'sales', 'cash', 'products']
      : visibleRoutes.slice(0, 4).map((r) => r.id);

  const handleSelectRoute = (route: AppRoute) => {
    onNavigate(route);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar (256px) */}
      <aside
        className={`no-print hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r z-30 ${
          isDarkSidebar
            ? 'bg-slate-900 border-slate-800 text-slate-100'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        <div
          className={`flex items-center gap-3 px-5 h-16 border-b shrink-0 ${
            isDarkSidebar ? 'border-slate-800' : 'border-slate-200'
          }`}
        >
          <TenantBrandLogo
            name={displayName}
            logoDataUrl={logoDataUrl}
            primaryColor={primaryColor}
            size="md"
          />
          <div className="min-w-0">
            <p
              className={`text-sm font-bold truncate ${
                isDarkSidebar ? 'text-white' : 'text-slate-900'
              }`}
            >
              {displayName}
            </p>
            <p
              className={`text-xs truncate ${
                isDarkSidebar ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              {user.name} · {tenantCode}
            </p>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Menu principal">
          {visibleRoutes.map((route) => {
            const Icon = ROUTE_ICONS[route.id] || BookOpen;
            const active = activeRoute === route.id;
            return (
              <button
                key={route.id}
                type="button"
                onClick={() => handleSelectRoute(route.id)}
                style={
                  active
                    ? isDarkSidebar
                      ? {backgroundColor: primaryColor, color: '#ffffff'}
                      : {backgroundColor: 'var(--brand-tint)', color: primaryColor}
                    : undefined
                }
                className={`w-full min-h-[42px] flex items-center gap-3 px-3 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'font-semibold'
                    : isDarkSidebar
                      ? 'text-slate-300 hover:bg-slate-800 hover:text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active
                      ? isDarkSidebar
                        ? 'text-white'
                        : ''
                      : isDarkSidebar
                        ? 'text-slate-400'
                        : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{route.label}</span>
              </button>
            );
          })}
        </nav>

        <div
          className={`p-3 border-t space-y-2 shrink-0 ${
            isDarkSidebar ? 'border-slate-800' : 'border-slate-200'
          }`}
        >
          <PWAInstallButton />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onLock}
              className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium transition-colors ${
                isDarkSidebar
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="Bloquear ecrã"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Bloquear</span>
            </button>
            <button
              type="button"
              onClick={onSwitchUser}
              className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium transition-colors ${
                isDarkSidebar
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="Trocar utilizador"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Trocar</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main viewport */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-20 h-14 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <TenantBrandLogo
              name={displayName}
              logoDataUrl={logoDataUrl}
              primaryColor={primaryColor}
              size="sm"
              className="lg:hidden"
            />
            <h1 className="text-base lg:text-lg font-semibold text-slate-900 truncate">
              {currentMeta?.label || 'Mercearia POS'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {!isOnline && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Modo Offline</span>
              </div>
            )}

            <div className="hidden sm:block text-xs text-slate-500">
              {user.name} · {ROLE_LABELS[user.role] || user.role}
            </div>

            {activeRoute !== 'sales' && (
              <button
                type="button"
                onClick={() => handleSelectRoute('sales')}
                style={{backgroundColor: primaryColor}}
                className="min-h-[38px] px-3.5 rounded-xl text-white text-xs font-semibold hover:opacity-95 transition-opacity whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                <span>Nova Venda</span>
              </button>
            )}

            <button
              type="button"
              onClick={onLock}
              className="lg:hidden min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50"
              aria-label="Bloquear ecrã"
            >
              <Lock className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 p-4 lg:p-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation */}
      <nav
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
        aria-label="Navegação rápida"
      >
        <div
          className={`grid h-16 items-center ${
            hasMoreMenu ? 'grid-cols-5' : 'grid-cols-4'
          }`}
        >
          {mobilePrimaryRoutes.map((routeId) => {
            const meta = APP_ROUTES.find((r) => r.id === routeId)!;
            const Icon = ROUTE_ICONS[routeId];
            const active = activeRoute === routeId;
            return (
              <button
                key={routeId}
                type="button"
                onClick={() => handleSelectRoute(routeId)}
                style={active ? {color: primaryColor} : undefined}
                className={`flex flex-col items-center justify-center h-full min-h-[44px] px-1 ${
                  active ? 'font-semibold' : 'text-slate-500'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="text-[11px] mt-1 truncate max-w-full">
                  {meta.id === 'sales' ? 'Vender' : meta.label}
                </span>
              </button>
            );
          })}

          {hasMoreMenu ? (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              style={mobileMenuOpen ? {color: primaryColor} : undefined}
              className={`flex flex-col items-center justify-center h-full min-h-[44px] px-1 ${
                mobileMenuOpen ? 'font-semibold' : 'text-slate-500'
              }`}
            >
              <Menu className="h-5 w-5" />
              <span className="text-[11px] mt-1">Mais</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSwitchUser}
              className="flex flex-col items-center justify-center h-full min-h-[44px] px-1 text-slate-500"
            >
              <LogOut className="h-5 w-5" />
              <span className="text-[11px] mt-1">Trocar</span>
            </button>
          )}
        </div>
      </nav>

      {/* Mobile More Drawer */}
      {mobileMenuOpen && (
        <div className="no-print lg:hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end">
          <div className="w-full max-h-[85vh] bg-white rounded-t-2xl border-t border-slate-200 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <div className="flex items-center gap-3 min-w-0">
                <TenantBrandLogo
                  name={displayName}
                  logoDataUrl={logoDataUrl}
                  primaryColor={primaryColor}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">{displayName}</p>
                  <p className="text-xs text-slate-500 truncate">
                    {user.name} · {tenantCode}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                aria-label="Fechar menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 grid grid-cols-2 gap-2.5">
              {visibleRoutes.map((route) => {
                const Icon = ROUTE_ICONS[route.id];
                const active = activeRoute === route.id;
                return (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => handleSelectRoute(route.id)}
                    style={
                      active
                        ? {
                            borderColor: primaryColor,
                            backgroundColor: 'var(--brand-tint)',
                            color: primaryColor,
                          }
                        : undefined
                    }
                    className={`min-h-[48px] flex items-center gap-2.5 px-3.5 rounded-xl border text-sm font-medium ${
                      active ? 'font-semibold' : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{route.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <PWAInstallButton />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onLock();
                  }}
                  className="min-h-[44px] rounded-xl border border-slate-200 text-sm font-medium text-slate-700 flex items-center justify-center gap-2"
                >
                  <Lock className="h-4 w-4" />
                  Bloquear
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onSwitchUser();
                  }}
                  className="min-h-[44px] rounded-xl border border-slate-200 text-sm font-medium text-slate-700 flex items-center justify-center gap-2"
                >
                  <LogOut className="h-4 w-4" />
                  Trocar Utilizador
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
