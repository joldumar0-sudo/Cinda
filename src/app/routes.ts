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
  if (route === 'sales' || route === 'products') return true;
  if (route === 'cash' && user.permissions.canOpenCash) return true;
  return false;
}
