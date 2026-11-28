import {db} from '../database/db';
import {PaymentMethod, SaleStatus, UserRole} from '../types/enums';
import type {User} from '../types/models';
import {daysUntil, toIsoDateOnly} from '../utils/dates';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';

export interface DateRange {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export interface FullReportData {
  salesSummary: {
    totalSalesCents: number;
    salesCount: number;
    averageTicketCents: number;
    voidedCount: number;
    voidedCents: number;
    discountsCents: number;
    creditSalesCents: number;
    cashCents: number;
    mpesaCents: number;
    emolaCents: number;
    cardCents: number;
  };
  profitSummary: {
    revenueCents: number;
    historicalCostCents: number;
    grossProfitCents: number;
    expensesCents: number;
    estimatedNetResultCents: number;
    marginPercent: number;
  };
  cashSummary: {
    totalInCents: number;
    totalOutCents: number;
    expensesInPeriodCents: number;
    sessionsCount: number;
    totalDifferencesCents: number;
  };
  productRanking: {
    topSelling: Array<{productId: string; name: string; quantity: number; revenueCents: number}>;
    leastSelling: Array<{productId: string; name: string; quantity: number; revenueCents: number}>;
    unsold: Array<{productId: string; name: string; stock: number}>;
    totalStockCostCents: number;
    totalStockPotentialSaleCents: number;
  };
  sellerPerformance: Array<{
    userId: string;
    userName: string;
    salesCount: number;
    totalSoldCents: number;
    averageTicketCents: number;
    creditSoldCents: number;
  }>;
  dailySeries: Array<{
    date: string;
    totalCents: number;
    costCents: number;
    profitCents: number;
    count: number;
  }>;
}

export async function generateFinancialReport(
  actor: User,
  range: DateRange
): Promise<FullReportData> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canViewReports) {
    throw new Error('Sem permissão para consultar relatórios financeiros.');
  }

  const tenantId = resolveTenantId(actor);
  const startIso = `${range.startDate}T00:00:00.000Z`;
  const endDateObj = new Date(`${range.endDate}T23:59:59.999Z`);
  // Adjust local date filtering carefully by comparing YYYY-MM-DD in local time
  const inRangeLocal = (isoTimestamp: string): boolean => {
    const localDay = toIsoDateOnly(new Date(isoTimestamp));
    return localDay >= range.startDate && localDay <= range.endDate;
  };

  const [allSales, allSaleItems, allPayments, allExpenses, allCashSessions, allCashMovements, allProducts] =
    await Promise.all([
      db.sales.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.saleItems.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.payments.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.expenses.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.cashSessions.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.cashMovements.filter((r) => belongsToTenant(r, tenantId)).toArray(),
      db.products.filter((r) => belongsToTenant(r, tenantId)).toArray(),
    ]);

  const periodSales = allSales.filter((s) => inRangeLocal(s.createdAt));
  const completedSales = periodSales.filter((s) => s.status === SaleStatus.CONCLUIDA);
  const voidedSales = periodSales.filter((s) => s.status === SaleStatus.ANULADA);

  const completedSaleIds = new Set(completedSales.map((s) => s.id));
  const periodSalePayments = allPayments.filter(
    (p) => p.saleId && completedSaleIds.has(p.saleId)
  );

  let cashCents = 0;
  let mpesaCents = 0;
  let emolaCents = 0;
  let cardCents = 0;
  for (const p of periodSalePayments) {
    if (p.method === PaymentMethod.DINHEIRO) cashCents += p.amountCents;
    else if (p.method === PaymentMethod.MPESA) mpesaCents += p.amountCents;
    else if (p.method === PaymentMethod.EMOLA) emolaCents += p.amountCents;
    else if (p.method === PaymentMethod.CARTAO) cardCents += p.amountCents;
  }

  const totalSalesCents = completedSales.reduce((acc, s) => acc + s.totalCents, 0);
  const historicalCostCents = completedSales.reduce((acc, s) => acc + s.totalCostCents, 0);
  const discountsCents = completedSales.reduce((acc, s) => acc + s.discountCents, 0);
  const creditSalesCents = completedSales.reduce((acc, s) => acc + s.debtCents, 0);
  const salesCount = completedSales.length;
  const averageTicketCents = salesCount > 0 ? Math.round(totalSalesCents / salesCount) : 0;

  const periodExpenses = allExpenses.filter(
    (e) => e.date >= range.startDate && e.date <= range.endDate
  );
  const expensesCents = periodExpenses.reduce((acc, e) => acc + e.amountCents, 0);
  const grossProfitCents = totalSalesCents - historicalCostCents;
  const estimatedNetResultCents = grossProfitCents - expensesCents;
  const marginPercent =
    totalSalesCents > 0 ? Number(((grossProfitCents / totalSalesCents) * 100).toFixed(1)) : 0;

  const periodCashMovements = allCashMovements.filter((m) => inRangeLocal(m.createdAt));
  const totalInCents = periodCashMovements
    .filter((m) => m.direction === 'IN')
    .reduce((acc, m) => acc + m.amountCents, 0);
  const totalOutCents = periodCashMovements
    .filter((m) => m.direction === 'OUT')
    .reduce((acc, m) => acc + m.amountCents, 0);

  const periodClosedSessions = allCashSessions.filter(
    (cs) => cs.closedAt && inRangeLocal(cs.closedAt)
  );
  const totalDifferencesCents = periodClosedSessions.reduce(
    (acc, cs) => acc + (cs.differenceCents || 0),
    0
  );

  // Product ranking from completed sales in period
  const productAgg = new Map<
    string,
    {productId: string; name: string; quantity: number; revenueCents: number}
  >();
  for (const item of allSaleItems) {
    if (!completedSaleIds.has(item.saleId)) continue;
    const prev = productAgg.get(item.productId) || {
      productId: item.productId,
      name: item.productName,
      quantity: 0,
      revenueCents: 0,
    };
    prev.quantity = Number((prev.quantity + item.quantity).toFixed(3));
    prev.revenueCents += item.subtotalCents;
    productAgg.set(item.productId, prev);
  }

  const soldList = Array.from(productAgg.values());
  const topSelling = [...soldList].sort((a, b) => b.quantity - a.quantity).slice(0, 10);
  const leastSelling = [...soldList].sort((a, b) => a.quantity - b.quantity).slice(0, 10);

  const activeProducts = allProducts.filter((p) => p.active);
  const unsold = activeProducts
    .filter((p) => !productAgg.has(p.id))
    .map((p) => ({productId: p.id, name: p.name, stock: p.quantity}));

  const totalStockCostCents = activeProducts.reduce(
    (acc, p) => acc + Math.round(Math.max(0, p.quantity) * p.costPriceCents),
    0
  );
  const totalStockPotentialSaleCents = activeProducts.reduce(
    (acc, p) => acc + Math.round(Math.max(0, p.quantity) * p.salePriceCents),
    0
  );

  // Seller performance
  const sellerMap = new Map<
    string,
    {userId: string; userName: string; salesCount: number; totalSoldCents: number; creditSoldCents: number}
  >();
  for (const sale of completedSales) {
    const prev = sellerMap.get(sale.userId) || {
      userId: sale.userId,
      userName: sale.userName,
      salesCount: 0,
      totalSoldCents: 0,
      creditSoldCents: 0,
    };
    prev.salesCount += 1;
    prev.totalSoldCents += sale.totalCents;
    prev.creditSoldCents += sale.debtCents;
    sellerMap.set(sale.userId, prev);
  }
  const sellerPerformance = Array.from(sellerMap.values()).map((s) => ({
    ...s,
    averageTicketCents: s.salesCount > 0 ? Math.round(s.totalSoldCents / s.salesCount) : 0,
  }));

  // Daily series
  const dailyMap = new Map<
    string,
    {date: string; totalCents: number; costCents: number; profitCents: number; count: number}
  >();
  for (const s of completedSales) {
    const day = toIsoDateOnly(new Date(s.createdAt));
    const entry = dailyMap.get(day) || {
      date: day,
      totalCents: 0,
      costCents: 0,
      profitCents: 0,
      count: 0,
    };
    entry.totalCents += s.totalCents;
    entry.costCents += s.totalCostCents;
    entry.profitCents += s.totalCents - s.totalCostCents;
    entry.count += 1;
    dailyMap.set(day, entry);
  }
  const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  void startIso;
  void endDateObj;
  void daysUntil;

  return {
    salesSummary: {
      totalSalesCents,
      salesCount,
      averageTicketCents,
      voidedCount: voidedSales.length,
      voidedCents: voidedSales.reduce((acc, s) => acc + s.totalCents, 0),
      discountsCents,
      creditSalesCents,
      cashCents,
      mpesaCents,
      emolaCents,
      cardCents,
    },
    profitSummary: {
      revenueCents: totalSalesCents,
      historicalCostCents,
      grossProfitCents,
      expensesCents,
      estimatedNetResultCents,
      marginPercent,
    },
    cashSummary: {
      totalInCents,
      totalOutCents,
      expensesInPeriodCents: expensesCents,
      sessionsCount: periodClosedSessions.length,
      totalDifferencesCents,
    },
    productRanking: {
      topSelling,
      leastSelling,
      unsold,
      totalStockCostCents,
      totalStockPotentialSaleCents,
    },
    sellerPerformance,
    dailySeries,
  };
}
