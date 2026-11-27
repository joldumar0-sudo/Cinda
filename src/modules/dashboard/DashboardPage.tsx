import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CreditCard,
  PackagePlus,
  Receipt,
  ShoppingCart,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {AppRoute} from '../../app/routes';
import {TenantBrandLogo} from '../../components/ui/TenantBrandLogo';
import {db, DEFAULT_TENANT_ID} from '../../database/db';
import {computeCashSessionSummary} from '../../services/cash.service';
import {getStockAlerts} from '../../services/stock.service';
import {
  CashSessionStatus,
  PaymentMethod,
  SaleStatus,
} from '../../types/enums';
import type {StoreSettings, TenantProfile} from '../../types/models';
import {centsToMt, formatMT} from '../../utils/currency';
import {formatDateMZ, toIsoDateOnly} from '../../utils/dates';
import {belongsToTenant} from '../../utils/tenantScope';

interface DashboardPageProps {
  settings: StoreSettings;
  tenant?: TenantProfile;
  onNavigate: (route: AppRoute) => void;
}

const PIE_COLORS = ['#15803D', '#0EA5E9', '#F59E0B', '#6366F1'];

export function DashboardPage({settings, tenant, onNavigate}: DashboardPageProps) {
  const [chartPeriod, setChartPeriod] = useState<7 | 30>(7);
  const tenantId = tenant?.id || settings.tenantId || DEFAULT_TENANT_ID;
  const primaryColor = tenant?.primaryColor || '#047857';
  const displayName = tenant?.commercialName || settings.storeName;

  const data = useLiveQuery(async () => {
    const today = toIsoDateOnly(new Date());
    const [
      allSales,
      allSaleItems,
      allPayments,
      allExpenses,
      allCustomers,
      allOpenCashSessions,
      alerts,
    ] = await Promise.all([
      db.sales.toArray(),
      db.saleItems.toArray(),
      db.payments.toArray(),
      db.expenses.toArray(),
      db.customers.toArray(),
      db.cashSessions.where('status').equals(CashSessionStatus.ABERTO).toArray(),
      getStockAlerts(settings.expiryAlertDays, tenantId),
    ]);

    const sales = allSales.filter((r) => belongsToTenant(r, tenantId));
    const saleItems = allSaleItems.filter((r) => belongsToTenant(r, tenantId));
    const payments = allPayments.filter((r) => belongsToTenant(r, tenantId));
    const expenses = allExpenses.filter((r) => belongsToTenant(r, tenantId));
    const customers = allCustomers.filter((r) => belongsToTenant(r, tenantId));
    const openCash = allOpenCashSessions.find((c) => belongsToTenant(c, tenantId));

    const completedSales = sales.filter((s) => s.status === SaleStatus.CONCLUIDA);
    const todaySales = completedSales.filter(
      (s) => toIsoDateOnly(new Date(s.createdAt)) === today
    );
    const todaySaleIds = new Set(todaySales.map((s) => s.id));
    const todayPayments = payments.filter(
      (p) => p.saleId && todaySaleIds.has(p.saleId)
    );

    const totalSoldTodayCents = todaySales.reduce((a, s) => a + s.totalCents, 0);
    const salesCountToday = todaySales.length;
    const avgTicketCents =
      salesCountToday > 0 ? Math.round(totalSoldTodayCents / salesCountToday) : 0;

    let cashTodayCents = 0;
    let mpesaTodayCents = 0;
    let emolaTodayCents = 0;
    let cardTodayCents = 0;
    for (const p of todayPayments) {
      if (p.method === PaymentMethod.DINHEIRO) cashTodayCents += p.amountCents;
      else if (p.method === PaymentMethod.MPESA) mpesaTodayCents += p.amountCents;
      else if (p.method === PaymentMethod.EMOLA) emolaTodayCents += p.amountCents;
      else if (p.method === PaymentMethod.CARTAO) cardTodayCents += p.amountCents;
    }

    const creditTodayCents = todaySales.reduce((a, s) => a + s.debtCents, 0);
    const expensesTodayCents = expenses
      .filter((e) => e.date === today)
      .reduce((a, e) => a + e.amountCents, 0);

    const pendingDebtsCents = customers.reduce(
      (a, c) => a + (c.currentDebtCents || 0),
      0
    );

    let expectedCashCents: number | null = null;
    if (openCash) {
      const cashSummary = await computeCashSessionSummary(openCash.id, tenantId);
      expectedCashCents = cashSummary.expectedClosingCents;
    }

    // Build 30-day map for charts
    const dayMap = new Map<string, number>();
    for (let i = 29; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      dayMap.set(toIsoDateOnly(d), 0);
    }
    for (const s of completedSales) {
      const key = toIsoDateOnly(new Date(s.createdAt));
      if (dayMap.has(key)) {
        dayMap.set(key, (dayMap.get(key) || 0) + s.totalCents);
      }
    }
    const allDaysSeries = Array.from(dayMap.entries()).map(([iso, cents]) => ({
      iso,
      label: formatDateMZ(iso).slice(0, 5),
      valor: centsToMt(cents),
    }));

    // Payment breakdown (all completed sales in last 30 days)
    const cutoff30 = new Date();
    cutoff30.setDate(cutoff30.getDate() - 30);
    const cutoffIso = cutoff30.toISOString();
    const recentSaleIds = new Set(
      completedSales.filter((s) => s.createdAt >= cutoffIso).map((s) => s.id)
    );
    const methodTotals = {
      Dinheiro: 0,
      'M-Pesa': 0,
      'e-Mola': 0,
      Cartão: 0,
    };
    for (const p of payments) {
      if (!p.saleId || !recentSaleIds.has(p.saleId)) continue;
      if (p.method === PaymentMethod.DINHEIRO) methodTotals.Dinheiro += p.amountCents;
      else if (p.method === PaymentMethod.MPESA) methodTotals['M-Pesa'] += p.amountCents;
      else if (p.method === PaymentMethod.EMOLA) methodTotals['e-Mola'] += p.amountCents;
      else if (p.method === PaymentMethod.CARTAO) methodTotals.Cartão += p.amountCents;
    }
    const paymentChart = Object.entries(methodTotals)
      .filter(([, cents]) => cents > 0)
      .map(([name, cents]) => ({name, valor: centsToMt(cents)}));

    // Top products
    const prodAgg = new Map<string, {name: string; qty: number; totalCents: number}>();
    for (const item of saleItems) {
      if (!recentSaleIds.has(item.saleId)) continue;
      const cur = prodAgg.get(item.productId) || {
        name: item.productName,
        qty: 0,
        totalCents: 0,
      };
      cur.qty = Number((cur.qty + item.quantity).toFixed(2));
      cur.totalCents += item.subtotalCents;
      prodAgg.set(item.productId, cur);
    }
    const topProducts = Array.from(prodAgg.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 6);

    return {
      totalSoldTodayCents,
      salesCountToday,
      avgTicketCents,
      cashTodayCents,
      mpesaTodayCents,
      emolaTodayCents,
      cardTodayCents,
      creditTodayCents,
      expensesTodayCents,
      expectedCashCents,
      openCash,
      pendingDebtsCents,
      alerts,
      allDaysSeries,
      paymentChart,
      topProducts,
    };
  }, [settings.expiryAlertDays, tenantId]);

  const displayedSeries = useMemo(() => {
    if (!data) return [];
    return chartPeriod === 7
      ? data.allDaysSeries.slice(-7)
      : data.allDaysSeries;
  }, [data, chartPeriod]);

  if (!data) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({length: 4}).map((_, i) => (
          <div
            key={i}
            className="h-28 rounded-2xl bg-white border border-slate-200 animate-pulse"
          />
        ))}
      </div>
    );
  }

  const identityMeta = [
    tenant?.code || tenantId,
    tenant?.nuit || settings.nuit ? `NUIT ${tenant?.nuit || settings.nuit}` : '',
    tenant?.phone || settings.phone,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="space-y-6">
      {/* Compact Store Identity Header */}
      <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <TenantBrandLogo
            name={displayName}
            logoDataUrl={tenant?.logoDataUrl || settings.logoDataUrl}
            primaryColor={primaryColor}
            size="md"
          />
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 truncate">{displayName}</h2>
            <p className="text-xs text-slate-500 truncate">{identityMeta}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="min-h-[36px] px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          Identidade &amp; Empresas
        </button>
      </div>

      {/* Quick Shortcuts */}
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={() => onNavigate('sales')}
          style={{backgroundColor: primaryColor}}
          className="min-h-[44px] px-4 rounded-xl text-white text-sm font-semibold hover:opacity-95 flex items-center gap-2"
        >
          <ShoppingCart className="h-4 w-4" />
          <span>Nova Venda</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('products')}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 flex items-center gap-2"
        >
          <PackagePlus className="h-4 w-4 text-emerald-700" />
          <span>Adicionar Produto</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('purchases')}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 flex items-center gap-2"
        >
          <Boxes className="h-4 w-4 text-emerald-700" />
          <span>Entrada de Stock</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('expenses')}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 flex items-center gap-2"
        >
          <Receipt className="h-4 w-4 text-slate-600" />
          <span>Registar Despesa</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('cash')}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 flex items-center gap-2"
        >
          <Wallet className="h-4 w-4 text-slate-600" />
          <span>{data.openCash ? 'Fechar / Ver Caixa' : 'Abrir Caixa'}</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('credit')}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 flex items-center gap-2"
        >
          <CreditCard className="h-4 w-4 text-slate-600" />
          <span>Consultar Dívidas</span>
        </button>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">Total Vendido Hoje</p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono-num">
            {formatMT(data.totalSoldTodayCents)}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            {data.salesCountToday} vendas · Ticket médio{' '}
            <span className="font-semibold text-slate-700">
              {formatMT(data.avgTicketCents)}
            </span>
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">Saldo de Caixa Esperado</p>
          <p className="mt-1.5 text-2xl font-bold text-emerald-700 font-mono-num">
            {data.expectedCashCents !== null
              ? formatMT(data.expectedCashCents)
              : 'Caixa Fechado'}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            Dinheiro hoje: {formatMT(data.cashTodayCents)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">
            Pagamentos Digitais Hoje
          </p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono-num">
            {formatMT(data.mpesaTodayCents + data.emolaTodayCents + data.cardTodayCents)}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            M-Pesa {formatMT(data.mpesaTodayCents)} · e-Mola{' '}
            {formatMT(data.emolaTodayCents)} · Cartão {formatMT(data.cardTodayCents)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">
            Fiado e Despesas
          </p>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono-num">
            {formatMT(data.pendingDebtsCents)}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            Fiado hoje: {formatMT(data.creditTodayCents)} · Despesas hoje:{' '}
            {formatMT(data.expensesTodayCents)}
          </p>
        </div>
      </div>

      {/* Inventory & Expiry Alerts Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 hover:border-amber-400 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Stock Baixo</span>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-1 text-xl font-bold text-amber-700 font-mono-num">
            {data.alerts.lowStock.length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 hover:border-red-400 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Esgotados</span>
            <ArrowDownRight className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-1 text-xl font-bold text-red-700 font-mono-num">
            {data.alerts.outOfStock.length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 hover:border-amber-400 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">
              Próximos da Validade
            </span>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-1 text-xl font-bold text-slate-900 font-mono-num">
            {data.alerts.expiringSoon.length + data.alerts.expired.length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('credit')}
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 hover:border-emerald-400 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">
              Total a Receber
            </span>
            <ArrowUpRight className="h-4 w-4 text-emerald-700" />
          </div>
          <p className="mt-1 text-xl font-bold text-emerald-800 font-mono-num">
            {formatMT(data.pendingDebtsCents)}
          </p>
        </button>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Vendas dos últimos {chartPeriod} dias (MT)
            </h2>
            <div className="inline-flex p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setChartPeriod(7)}
                className={`px-3 py-1 text-xs font-semibold rounded-md ${
                  chartPeriod === 7
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                7 dias
              </button>
              <button
                type="button"
                onClick={() => setChartPeriod(30)}
                className={`px-3 py-1 text-xs font-semibold rounded-md ${
                  chartPeriod === 30
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                30 dias
              </button>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={displayedSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="label" tick={{fontSize: 11, fill: '#64748B'}} />
                <YAxis tick={{fontSize: 11, fill: '#64748B'}} />
                <Tooltip
                  formatter={(value: unknown) => [`${Number(value).toFixed(2)} MT`, 'Vendas']}
                />
                <Bar dataKey="valor" fill="#15803D" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">
            Vendas por Método (30 dias)
          </h2>
          {data.paymentChart.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
              Sem vendas nos últimos 30 dias.
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.paymentChart}
                    dataKey="valor"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={45}
                    outerRadius={78}
                    paddingAngle={2}
                  >
                    {data.paymentChart.map((_, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={PIE_COLORS[index % PIE_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: unknown) => [`${Number(value).toFixed(2)} MT`, 'Recebido']}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-xs">
            {data.paymentChart.map((item, idx) => (
              <div key={item.name} className="flex items-center justify-between gap-1">
                <span className="text-slate-600 truncate">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-xs mr-1.5"
                    style={{backgroundColor: PIE_COLORS[idx % PIE_COLORS.length]}}
                  />
                  {item.name}
                </span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {item.valor.toFixed(0)} MT
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Top Selling Products */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5">
        <h2 className="text-sm font-semibold text-slate-900 mb-3">
          Produtos Mais Vendidos (30 dias)
        </h2>
        {data.topProducts.length === 0 ? (
          <p className="text-xs text-slate-500">
            Os produtos mais vendidos aparecerão aqui após as primeiras vendas.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {data.topProducts.map((tp, idx) => (
              <div
                key={tp.name}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {idx + 1}. {tp.name}
                  </p>
                  <p className="text-xs text-slate-500 font-mono-num">
                    {tp.qty} unid. vendidas
                  </p>
                </div>
                <span className="text-sm font-bold text-emerald-800 font-mono-num shrink-0 ml-2">
                  {formatMT(tp.totalCents)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
