import React, {useEffect, useState} from 'react';
import {Download, Printer} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {TenantBrandLogo} from '../../components/ui/TenantBrandLogo';
import {
  generateFinancialReport,
  type FullReportData,
} from '../../services/reports.service';
import type {StoreSettings, TenantProfile, User} from '../../types/models';
import {centsToMt, formatMT} from '../../utils/currency';
import {downloadCsv} from '../../utils/csv';
import {formatDateMZ, toIsoDateOnly} from '../../utils/dates';

interface ReportsPageProps {
  user: User;
  settings: StoreSettings;
  tenant?: TenantProfile;
}

type PresetPeriod = 'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH' | 'CUSTOM';

export function ReportsPage({user, settings, tenant}: ReportsPageProps) {
  const today = toIsoDateOnly(new Date());
  const [preset, setPreset] = useState<PresetPeriod>('MONTH');
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return toIsoDateOnly(d);
  });
  const [endDate, setEndDate] = useState(today);
  const [activeTab, setActiveTab] = useState<
    'sales' | 'profit' | 'cash' | 'products' | 'sellers'
  >('sales');
  const [report, setReport] = useState<FullReportData | null>(null);

  const applyPreset = (p: PresetPeriod) => {
    setPreset(p);
    const now = new Date();
    if (p === 'TODAY') {
      const t = toIsoDateOnly(now);
      setStartDate(t);
      setEndDate(t);
    } else if (p === 'YESTERDAY') {
      const y = new Date(now);
      y.setDate(now.getDate() - 1);
      const yStr = toIsoDateOnly(y);
      setStartDate(yStr);
      setEndDate(yStr);
    } else if (p === 'WEEK') {
      const w = new Date(now);
      w.setDate(now.getDate() - 6);
      setStartDate(toIsoDateOnly(w));
      setEndDate(toIsoDateOnly(now));
    } else if (p === 'MONTH') {
      const m = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(toIsoDateOnly(m));
      setEndDate(toIsoDateOnly(now));
    }
  };

  useEffect(() => {
    let mounted = true;
    generateFinancialReport(user, {startDate, endDate}).then((data) => {
      if (mounted) setReport(data);
    });
    return () => {
      mounted = false;
    };
  }, [user, startDate, endDate]);

  const handleExportCsv = () => {
    if (!report) return;
    downloadCsv(
      `relatorio_${startDate}_a_${endDate}.csv`,
      ['Indicador', 'Valor'],
      [
        ['Período', `${formatDateMZ(startDate)} a ${formatDateMZ(endDate)}`],
        ['Total de Vendas (MT)', centsToMt(report.salesSummary.totalSalesCents).toFixed(2)],
        ['Número de Vendas', report.salesSummary.salesCount],
        ['Ticket Médio (MT)', centsToMt(report.salesSummary.averageTicketCents).toFixed(2)],
        ['Descontos (MT)', centsToMt(report.salesSummary.discountsCents).toFixed(2)],
        ['Vendas a Crédito (MT)', centsToMt(report.salesSummary.creditSalesCents).toFixed(2)],
        ['Custo Histórico dos Produtos Vendidos (MT)', centsToMt(report.profitSummary.historicalCostCents).toFixed(2)],
        ['Lucro Bruto (MT)', centsToMt(report.profitSummary.grossProfitCents).toFixed(2)],
        ['Despesas no Período (MT)', centsToMt(report.profitSummary.expensesCents).toFixed(2)],
        ['Resultado Estimado Líquido (MT)', centsToMt(report.profitSummary.estimatedNetResultCents).toFixed(2)],
        ['Valor do Stock a Custo (MT)', centsToMt(report.productRanking.totalStockCostCents).toFixed(2)],
        ['Valor Potencial do Stock a Venda (MT)', centsToMt(report.productRanking.totalStockPotentialSaleCents).toFixed(2)],
      ]
    );
  };

  return (
    <div className="space-y-5 a4-report">
      {/* Period & Export Controls */}
      <div className="no-print bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex p-1 bg-slate-100 rounded-xl flex-wrap gap-1">
            {[
              {id: 'TODAY', label: 'Hoje'},
              {id: 'YESTERDAY', label: 'Ontem'},
              {id: 'WEEK', label: 'Esta Semana'},
              {id: 'MONTH', label: 'Este Mês'},
              {id: 'CUSTOM', label: 'Personalizado'},
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id as PresetPeriod)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  preset === p.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
            >
              <Download className="h-4 w-4" />
              <span>Exportar CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 flex items-center gap-1.5"
            >
              <Printer className="h-4 w-4" />
              <span>Imprimir / PDF</span>
            </button>
          </div>
        </div>

        {preset === 'CUSTOM' && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600">De:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600">Até:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs"
              />
            </div>
          </div>
        )}
      </div>

      {/* Print & Branded Report Header */}
      <div className="bg-white rounded-2xl border border-slate-200 px-5 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <TenantBrandLogo
            name={tenant?.commercialName || settings.storeName}
            logoDataUrl={tenant?.logoDataUrl || settings.logoDataUrl}
            primaryColor={tenant?.primaryColor}
            size="md"
          />
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 truncate">
              {tenant?.commercialName || settings.storeName} — Relatório Financeiro
            </h2>
            <p className="text-xs text-slate-600 truncate">
              {[
                tenant?.legalName && tenant.legalName !== tenant.commercialName
                  ? tenant.legalName
                  : '',
                tenant?.nuit || settings.nuit ? `NUIT ${tenant?.nuit || settings.nuit}` : '',
                tenant?.address || settings.address,
                tenant?.phone || settings.phone,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <p className="text-xs text-slate-600 shrink-0 tabular-nums">
          {formatDateMZ(startDate)} a {formatDateMZ(endDate)}
        </p>
      </div>

      {/* Sub-Report Tabs */}
      <div className="no-print inline-flex p-1 bg-slate-200/70 rounded-xl flex-wrap gap-1">
        {[
          {id: 'sales', label: 'Vendas'},
          {id: 'profit', label: 'Lucro Bruto e Despesas'},
          {id: 'cash', label: 'Caixa'},
          {id: 'products', label: 'Produtos e Stock'},
          {id: 'sellers', label: 'Vendedores'},
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id as typeof activeTab)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold ${
              activeTab === t.id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {report && activeTab === 'sales' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Total de Vendas</p>
              <p className="mt-1 text-xl font-bold font-mono-num text-emerald-800">
                {formatMT(report.salesSummary.totalSalesCents)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Número de Vendas</p>
              <p className="mt-1 text-xl font-bold font-mono-num">
                {report.salesSummary.salesCount}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Média por Venda</p>
              <p className="mt-1 text-xl font-bold font-mono-num">
                {formatMT(report.salesSummary.averageTicketCents)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Vendas a Crédito / Anuladas</p>
              <p className="mt-1 text-sm font-bold font-mono-num text-slate-900">
                {formatMT(report.salesSummary.creditSalesCents)} fiado
              </p>
              <p className="text-xs text-red-600 mt-0.5 font-mono-num">
                {report.salesSummary.voidedCount} anuladas ({formatMT(report.salesSummary.voidedCents)})
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5">
            <h3 className="text-sm font-semibold text-slate-900 mb-3">
              Evolução Diária de Vendas vs Lucro Bruto (MT)
            </h3>
            {report.dailySeries.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Sem vendas concluídas neste período.
              </p>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={report.dailySeries.map((d) => ({
                      data: formatDateMZ(d.date).slice(0, 5),
                      Vendas: centsToMt(d.totalCents),
                      LucroBruto: centsToMt(d.profitCents),
                    }))}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis dataKey="data" tick={{fontSize: 11}} />
                    <YAxis tick={{fontSize: 11}} />
                    <Tooltip />
                    <Bar dataKey="Vendas" fill="#15803D" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="LucroBruto" fill="#0EA5E9" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      )}

      {report && activeTab === 'profit' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Apuramento de Lucro Bruto (Baseado no Custo Histórico da Venda)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              O custo de aquisição utilizado corresponde ao custo registado no momento de cada venda, preservando a exactidão histórica.
            </p>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl text-sm">
            <div className="p-4 flex justify-between">
              <span className="text-slate-600">Valor Total das Vendas</span>
              <span className="font-mono-num font-semibold">
                {formatMT(report.profitSummary.revenueCents)}
              </span>
            </div>
            <div className="p-4 flex justify-between">
              <span className="text-slate-600">(-) Custo Histórico dos Produtos Vendidos</span>
              <span className="font-mono-num text-slate-700">
                {formatMT(report.profitSummary.historicalCostCents)}
              </span>
            </div>
            <div className="p-4 flex justify-between bg-emerald-50/70 font-bold">
              <span className="text-emerald-950">
                Lucro Bruto ({report.profitSummary.marginPercent}%)
              </span>
              <span className="font-mono-num text-emerald-800">
                {formatMT(report.profitSummary.grossProfitCents)}
              </span>
            </div>
            <div className="p-4 flex justify-between">
              <span className="text-slate-600">(-) Despesas Operacionais do Período</span>
              <span className="font-mono-num text-red-600">
                {formatMT(report.profitSummary.expensesCents)}
              </span>
            </div>
            <div className="p-4 flex justify-between bg-slate-50 font-bold">
              <span className="text-slate-900">
                Resultado Líquido Estimado (Lucro Bruto - Despesas)
              </span>
              <span
                className={`font-mono-num ${
                  report.profitSummary.estimatedNetResultCents >= 0
                    ? 'text-emerald-800'
                    : 'text-red-600'
                }`}
              >
                {formatMT(report.profitSummary.estimatedNetResultCents)}
              </span>
            </div>
          </div>
        </div>
      )}

      {report && activeTab === 'cash' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Entradas em Caixa</p>
            <p className="mt-1 text-xl font-bold font-mono-num text-emerald-700">
              {formatMT(report.cashSummary.totalInCents)}
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Saídas de Caixa</p>
            <p className="mt-1 text-xl font-bold font-mono-num text-red-600">
              {formatMT(report.cashSummary.totalOutCents)}
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Fechos Realizados</p>
            <p className="mt-1 text-xl font-bold font-mono-num">
              {report.cashSummary.sessionsCount}
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Diferenças Acumuladas</p>
            <p
              className={`mt-1 text-xl font-bold font-mono-num ${
                report.cashSummary.totalDifferencesCents === 0
                  ? 'text-emerald-700'
                  : 'text-red-600'
              }`}
            >
              {formatMT(report.cashSummary.totalDifferencesCents)}
            </p>
          </div>
        </div>
      )}

      {report && activeTab === 'products' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">Valor Total do Stock a Custo</p>
              <p className="mt-1 text-2xl font-bold font-mono-num text-slate-900">
                {formatMT(report.productRanking.totalStockCostCents)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <p className="text-xs text-slate-500">
                Valor Potencial do Stock a Preço de Venda
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-num text-emerald-800">
                {formatMT(report.productRanking.totalStockPotentialSaleCents)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <h4 className="text-sm font-semibold text-slate-900 mb-3">
                Mais Vendidos no Período
              </h4>
              {report.productRanking.topSelling.length === 0 ? (
                <p className="text-xs text-slate-500">Sem vendas no período.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {report.productRanking.topSelling.map((p) => (
                    <div key={p.productId} className="py-2 flex justify-between">
                      <span className="font-medium text-slate-800">{p.name}</span>
                      <span className="font-mono-num">
                        {p.quantity} unid. · {formatMT(p.revenueCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <h4 className="text-sm font-semibold text-slate-900 mb-3">
                Produtos Sem Venda no Período ({report.productRanking.unsold.length})
              </h4>
              {report.productRanking.unsold.length === 0 ? (
                <p className="text-xs text-slate-500">Todos os produtos tiveram saída.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs max-h-64 overflow-y-auto">
                  {report.productRanking.unsold.map((p) => (
                    <div key={p.productId} className="py-2 flex justify-between">
                      <span className="text-slate-700">{p.name}</span>
                      <span className="font-mono-num text-slate-500">
                        Stock: {p.stock}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {report && activeTab === 'sellers' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          {report.sellerPerformance.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Sem vendas neste período.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Vendedor(a)</th>
                    <th className="py-3 px-4 font-semibold text-right">Nº Vendas</th>
                    <th className="py-3 px-4 font-semibold text-right">Total Vendido</th>
                    <th className="py-3 px-4 font-semibold text-right">Ticket Médio</th>
                    <th className="py-3 px-4 font-semibold text-right">Vendas a Fiado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.sellerPerformance.map((sp) => (
                    <tr key={sp.userId}>
                      <td className="py-3 px-4 font-medium text-slate-900">
                        {sp.userName}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num">
                        {sp.salesCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-emerald-800">
                        {formatMT(sp.totalSoldCents)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num">
                        {formatMT(sp.averageTicketCents)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-amber-700">
                        {formatMT(sp.creditSoldCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
