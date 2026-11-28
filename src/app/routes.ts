import {UserRole} from '../types/enums';
import type {User} from '../types/models';

export type AppRoute =
  | 'dashboard'
  | 'sales'
  | 'products'
  | 'inventory'
  | 'cash'
  | 'customers'
  | 'credit'
  | 'suppliers'
  | 'purchases'
  | 'expenses'
  | 'reports'
  | 'backup'
  | 'settings'
  | 'audit';

export interface RouteMeta {
  id: AppRoute;
  label: string;
  ownerOnly: boolean;
}

export const APP_ROUTES: RouteMeta[] = [
  {id: 'dashboard', label: 'Painel', ownerOnly: true},
  {id: 'sales', label: 'Vendas (POS)', ownerOnly: false},
  {id: 'cash', label: 'Caixa', ownerOnly: false},
  {id: 'products', label: 'Produtos', ownerOnly: false},
  {id: 'inventory', label: 'Stock', ownerOnly: true},
  {id: 'customers', label: 'Clientes', ownerOnly: true},
  {id: 'credit', label: 'Fiado / Dívidas', ownerOnly: true},
  {id: 'suppliers', label: 'Fornecedores', ownerOnly: true},
  {id: 'purchases', label: 'Compras', ownerOnly: true},
  {id: 'expenses', label: 'Despesas', ownerOnly: true},
  {id: 'reports', label: 'Relatórios', ownerOnly: true},
  {id: 'backup', label: 'Backup', ownerOnly: true},
  {id: 'audit', label: 'Auditoria', ownerOnly: true},
  {id: 'settings', label: 'Configurações', ownerOnly: true},
];

export function canAccessRoute(user: User, route: AppRoute): boolean {
  if (user.role === UserRole.PROPRIETARIA) return true;
  const p = user.permissions;

  switch (route) {
    case 'dashboard':
      return user.role === UserRole.GESTOR || user.role === UserRole.SUPERVISOR;
    case 'sales':
      return p.canSell !== false;
    case 'products':
      return (
        p.canManageProducts === true ||
        p.canManageStock === true ||
        user.role === UserRole.VENDEDOR ||
        user.role === UserRole.CAIXA ||
        user.role === UserRole.GESTOR ||
        user.role === UserRole.ARMAZEM ||
        user.role === UserRole.SUPERVISOR
      );
    case 'cash':
      return Boolean(p.canOpenCash);
    case 'inventory':
      return Boolean(p.canManageStock);
    case 'customers':
    case 'credit':
      return Boolean(p.canManageCustomersCredit);
    case 'suppliers':
    case 'purchases':
      return Boolean(p.canManageSuppliersPurchases);
    case 'expenses':
      return Boolean(p.canManageExpenses);
    case 'reports':
      return Boolean(p.canViewReports);
    case 'backup':
    case 'audit':
    case 'settings':
      return false;
    default:
      return false;
  }
}
