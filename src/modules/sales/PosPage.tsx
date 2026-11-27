import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  CreditCard,
  History,
  Minus,
  Plus,
  Search,
  ShoppingCart,
  Star,
  Trash2,
  UserPlus,
  Wallet,
} from 'lucide-react';
import {ConfirmDialog} from '../../components/ui/ConfirmDialog';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {authorizeOwnerActionByPin} from '../../services/authentication.service';
import {createCustomer} from '../../services/credit.service';
import {
  createSale,
  voidSale,
  type CompletedSaleResult,
  type PaymentSplitInput,
} from '../../services/sales.service';
import {
  CashSessionStatus,
  PaymentMethod,
  SaleStatus,
  UserRole,
} from '../../types/enums';
import type {
  Customer,
  Payment,
  Product,
  Sale,
  SaleItem,
  StoreSettings,
  TenantProfile,
  User,
} from '../../types/models';
import {calcLineCents, formatMT, mtToCents} from '../../utils/currency';
import {formatDateTimeMZ} from '../../utils/dates';
import {generateUUID} from '../../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';
import {BarcodeScannerModal} from './BarcodeScannerModal';
import {ReceiptModal} from './ReceiptModal';

interface PosPageProps {
  user: User;
  settings: StoreSettings;
  tenant?: TenantProfile;
  onGoToCash: () => void;
}

interface CartItem {
  product: Product;
  quantity: number;
}

export function PosPage({user, settings, tenant, onGoToCash}: PosPageProps) {
  const {showToast} = useToast();
  const tenantId = tenant?.id || resolveTenantId(user);

  const products = useLiveQuery(
    () =>
      db.products
        .filter((p) => p.active && belongsToTenant(p, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const categories = useLiveQuery(
    () =>
      db.categories
        .filter((c) => c.active && belongsToTenant(c, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const customers = useLiveQuery(
    () =>
      db.customers
        .filter((c) => c.active && belongsToTenant(c, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const openCash = useLiveQuery(
    async () => {
      const openList = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .toArray();
      return openList.find((c) => belongsToTenant(c, tenantId));
    },
    [tenantId]
  );
  const recentSales = useLiveQuery(async () => {
    const all = await db.sales.orderBy('createdAt').reverse().toArray();
    const scoped = all.filter((s) => belongsToTenant(s, tenantId)).slice(0, 80);
    if (user.role === UserRole.PROPRIETARIA) return scoped;
    if (!user.permissions.canViewOwnSales) return [];
    return scoped.filter((s) => s.userId === user.id);
  }, [user.id, user.role, tenantId]);

  // POS UI State
  const [activeView, setActiveView] = useState<'pos' | 'history'>('pos');
  const [mobileShowCart, setMobileShowCart] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Cart State
  const [cart, setCart] = useState<CartItem[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateUUID());
  const [discountMtStr, setDiscountMtStr] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [discountAuthPin, setDiscountAuthPin] = useState('');
  const [discountAuthOwnerName, setDiscountAuthOwnerName] = useState<string | null>(null);
  const [ownerPinModalOpen, setOwnerPinModalOpen] = useState(false);
  const [pendingDiscountMtStr, setPendingDiscountMtStr] = useState('');
  const [pendingDiscountReason, setPendingDiscountReason] = useState('');
  const [ownerPinInput, setOwnerPinInput] = useState('');

  // Payment State
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    PaymentMethod.DINHEIRO
  );
  const [tenderedCashStr, setTenderedCashStr] = useState('');
  const [tenderedDigitalStr, setTenderedDigitalStr] = useState('');
  const [mixedCashStr, setMixedCashStr] = useState('');
  const [mixedMpesaStr, setMixedMpesaStr] = useState('');
  const [mixedEmolaStr, setMixedEmolaStr] = useState('');
  const [mixedCardStr, setMixedCardStr] = useState('');

  // Credit / Customer State
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [creditInitialPaidStr, setCreditInitialPaidStr] = useState('');
  const [creditInitialMethod, setCreditInitialMethod] = useState<
    Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>
  >(PaymentMethod.DINHEIRO);
  const [creditDueDate, setCreditDueDate] = useState('');
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickCustomerName, setQuickCustomerName] = useState('');
  const [quickCustomerPhone, setQuickCustomerPhone] = useState('');
  const [confirmCreditOpen, setConfirmCreditOpen] = useState(false);

  // Submission & Receipt State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedReceipt, setCompletedReceipt] = useState<{
    sale: Sale;
    items: SaleItem[];
    payments: Payment[];
  } | null>(null);

  // Void sale state (Proprietária only)
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const filteredProducts = useMemo(() => {
    if (!products) return [];
    const term = search.trim().toLowerCase();
    return products.filter((p) => {
      if (onlyFavorites && !p.favorite) return false;
      if (selectedCategory !== 'ALL' && p.categoryId !== selectedCategory) return false;
      if (!term) return true;
      return (
        p.name.toLowerCase().includes(term) ||
        p.internalCode.toLowerCase().includes(term) ||
        p.barcode.toLowerCase().includes(term)
      );
    });
  }, [products, search, selectedCategory, onlyFavorites]);

  const subtotalCents = useMemo(
    () =>
      cart.reduce(
        (acc, item) => acc + calcLineCents(item.product.salePriceCents, item.quantity),
        0
      ),
    [cart]
  );

  const discountCents = useMemo(() => {
    const c = mtToCents(discountMtStr);
    return Math.min(subtotalCents, Math.max(0, c));
  }, [discountMtStr, subtotalCents]);

  const totalCents = Math.max(0, subtotalCents - discountCents);

  const computedChangeCents = useMemo(() => {
    if (paymentMethod === PaymentMethod.DINHEIRO) {
      const t = mtToCents(tenderedCashStr);
      return t > totalCents ? t - totalCents : 0;
    }
    if (paymentMethod === PaymentMethod.MISTO) {
      const nonCash =
        mtToCents(mixedMpesaStr) + mtToCents(mixedEmolaStr) + mtToCents(mixedCardStr);
      const cash = mtToCents(mixedCashStr);
      const totalIn = nonCash + cash;
      if (totalIn > totalCents && nonCash <= totalCents) {
        return totalIn - totalCents;
      }
    }
    return 0;
  }, [
    paymentMethod,
    tenderedCashStr,
    mixedCashStr,
    mixedMpesaStr,
    mixedEmolaStr,
    mixedCardStr,
    totalCents,
  ]);

  const addProductToCart = (product: Product) => {
    const existing = cart.find((c) => c.product.id === product.id);
    const nextQty = (existing?.quantity || 0) + 1;
    if (!settings.allowNegativeStock && nextQty > product.quantity) {
      showToast(
        `Stock insuficiente para "${product.name}" (Disponível: ${product.quantity} ${product.unit}).`,
        'error'
      );
      return;
    }

    setCart((prev) => {
      if (existing) {
        return prev.map((c) =>
          c.product.id === product.id ? {...c, quantity: nextQty} : c
        );
      }
      return [...prev, {product, quantity: 1}];
    });
  };

  const handleBarcodeOrEnter = (codeRaw: string) => {
    if (!products) return;
    const code = codeRaw.trim().toLowerCase();
    if (!code) return;
    const exact = products.find(
      (p) =>
        p.barcode.toLowerCase() === code || p.internalCode.toLowerCase() === code
    );
    if (exact) {
      addProductToCart(exact);
      setSearch('');
      showToast(`Adicionado: ${exact.name}`, 'info');
    } else if (filteredProducts.length === 1) {
      addProductToCart(filteredProducts[0]);
      setSearch('');
    } else {
      setSearch(codeRaw);
      showToast('Código não encontrado exactamente. Verifique os resultados.', 'info');
    }
  };

  const updateCartQty = (productId: string, nextQty: number) => {
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.product.id !== productId));
      return;
    }
    const target = cart.find((c) => c.product.id === productId);
    if (target && !settings.allowNegativeStock && nextQty > target.product.quantity) {
      showToast(
        `Stock máximo disponível: ${target.product.quantity} ${target.product.unit}.`,
        'error'
      );
      return;
    }
    setCart((prev) =>
      prev.map((c) =>
        c.product.id === productId
          ? {...c, quantity: Number(nextQty.toFixed(3))}
          : c
      )
    );
  };

  const clearCart = () => {
    setCart([]);
    setDiscountMtStr('');
    setDiscountReason('');
    setDiscountAuthPin('');
    setDiscountAuthOwnerName(null);
    setTenderedCashStr('');
    setTenderedDigitalStr('');
    setMixedCashStr('');
    setMixedMpesaStr('');
    setMixedEmolaStr('');
    setMixedCardStr('');
    setCreditInitialPaidStr('');
    setCreditDueDate('');
    setSelectedCustomerId('');
    setIdempotencyKey(generateUUID());
  };

  const canSelfApplyDiscount =
    user.role === UserRole.PROPRIETARIA || user.permissions.canApplyDiscount;

  const handleDiscountInputChange = (val: string) => {
    if (!canSelfApplyDiscount) {
      setPendingDiscountMtStr(discountMtStr);
      setPendingDiscountReason(discountReason);
      setOwnerPinModalOpen(true);
      return;
    }
    setDiscountMtStr(val);
    setDiscountAuthPin('');
    setDiscountAuthOwnerName(null);
  };

  const handleClearDiscount = () => {
    setDiscountMtStr('');
    setDiscountReason('');
    setDiscountAuthPin('');
    setDiscountAuthOwnerName(null);
  };

  const handleAuthorizeDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = mtToCents(pendingDiscountMtStr);
    if (amountCents <= 0) {
      showToast('Introduza um valor de desconto superior a zero.', 'error');
      return;
    }
    if (amountCents > subtotalCents) {
      showToast('O desconto não pode ultrapassar o subtotal da venda.', 'error');
      return;
    }
    if (!pendingDiscountReason.trim()) {
      showToast('Indique o motivo do desconto.', 'error');
      return;
    }
    const authRes = await authorizeOwnerActionByPin(ownerPinInput, {
      tenantId,
      actorId: user.id,
      actorName: user.name,
      actionLabel: `Pré-autorização de desconto (${formatMT(amountCents)})`,
    });
    if (!authRes.success || !authRes.owner) {
      showToast(authRes.error || 'PIN da Proprietária incorrecto.', 'error');
      return;
    }
    setDiscountMtStr(pendingDiscountMtStr);
    setDiscountReason(pendingDiscountReason.trim());
    setDiscountAuthPin(ownerPinInput);
    setDiscountAuthOwnerName(authRes.owner.name);
    setOwnerPinInput('');
    setOwnerPinModalOpen(false);
    showToast(`Desconto autorizado por ${authRes.owner.name}.`, 'success');
  };

  const buildPaymentsPayload = (): PaymentSplitInput[] => {
    if (paymentMethod === PaymentMethod.DINHEIRO) {
      const amount = tenderedCashStr.trim() ? mtToCents(tenderedCashStr) : totalCents;
      return [{method: PaymentMethod.DINHEIRO, tenderedCents: amount}];
    }
    if (
      paymentMethod === PaymentMethod.MPESA ||
      paymentMethod === PaymentMethod.EMOLA ||
      paymentMethod === PaymentMethod.CARTAO
    ) {
      const amount = tenderedDigitalStr.trim()
        ? mtToCents(tenderedDigitalStr)
        : totalCents;
      const digitalMethod: Exclude<
        PaymentMethod,
        PaymentMethod.MISTO | PaymentMethod.CREDITO
      > = paymentMethod;
      return [{method: digitalMethod, tenderedCents: amount}];
    }
    if (paymentMethod === PaymentMethod.MISTO) {
      const mixedSplits: PaymentSplitInput[] = [
        {method: PaymentMethod.DINHEIRO, tenderedCents: mtToCents(mixedCashStr)},
        {method: PaymentMethod.MPESA, tenderedCents: mtToCents(mixedMpesaStr)},
        {method: PaymentMethod.EMOLA, tenderedCents: mtToCents(mixedEmolaStr)},
        {method: PaymentMethod.CARTAO, tenderedCents: mtToCents(mixedCardStr)},
      ];
      return mixedSplits.filter((p) => p.tenderedCents > 0);
    }
    // CREDITO
    const initial = mtToCents(creditInitialPaidStr);
    return initial > 0 ? [{method: creditInitialMethod, tenderedCents: initial}] : [];
  };

  const executeSaleSubmission = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const paymentsPayload = buildPaymentsPayload();
      const res: CompletedSaleResult = await createSale(user, {
        idempotencyKey,
        items: cart.map((c) => ({productId: c.product.id, quantity: c.quantity})),
        discountCents,
        discountReason: discountReason.trim() || undefined,
        discountAuthorizationPin: discountAuthPin || undefined,
        paymentMethod,
        payments: paymentsPayload,
        customerId: selectedCustomerId || null,
        creditDueDate: creditDueDate || null,
      });

      setConfirmCreditOpen(false);
      setCompletedReceipt({
        sale: res.sale,
        items: res.items,
        payments: res.payments,
      });
      clearCart();
      setMobileShowCart(false);
      showToast(`Venda ${res.sale.saleNumber} registada com sucesso!`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Erro ao concluir a venda.',
        'error'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckoutClick = () => {
    if (cart.length === 0) {
      showToast('Adicione produtos ao carrinho primeiro.', 'error');
      return;
    }
    if (settings.requireOpenCashForSale && !openCash) {
      showToast('Abra o caixa antes de realizar vendas.', 'error');
      return;
    }
    if (paymentMethod === PaymentMethod.CREDITO) {
      if (!selectedCustomerId) {
        showToast('Seleccione um cliente para registar a venda a fiado.', 'error');
        return;
      }
      setConfirmCreditOpen(true);
      return;
    }
    executeSaleSubmission();
  };

  const handleQuickCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCustomerName.trim()) return;
    try {
      const created = await createCustomer(user, {
        name: quickCustomerName,
        phone: quickCustomerPhone,
        creditLimitCents: settings.defaultCreditLimitCents,
      });
      setSelectedCustomerId(created.id);
      setQuickCustomerName('');
      setQuickCustomerPhone('');
      setQuickCustomerOpen(false);
      showToast(`Cliente ${created.name} criado.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar cliente.', 'error');
    }
  };

  const openSaleReceiptById = async (sale: Sale) => {
    const items = await db.saleItems.where('saleId').equals(sale.id).toArray();
    const payments = await db.payments.where('saleId').equals(sale.id).toArray();
    setCompletedReceipt({sale, items, payments});
  };

  const handleVoidSaleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    try {
      await voidSale(user, voidTarget.id, voidReason);
      showToast(`Venda ${voidTarget.saleNumber} anulada.`, 'info');
      setVoidTarget(null);
      setVoidReason('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao anular venda.', 'error');
    }
  };

  const selectedCustomerObj: Customer | undefined = customers?.find(
    (c) => c.id === selectedCustomerId
  );

  return (
    <div className="space-y-4">
      {/* Cash closed warning */}
      {settings.requireOpenCashForSale && !openCash && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-amber-950">
                Caixa fechado
              </p>
              <p className="text-xs text-amber-800">
                É necessário abrir o caixa diário antes de finalizar vendas.
              </p>
            </div>
          </div>
          {(user.role === UserRole.PROPRIETARIA || user.permissions.canOpenCash) && (
            <button
              type="button"
              onClick={onGoToCash}
              className="min-h-[44px] px-4 rounded-xl bg-amber-700 text-white text-sm font-semibold hover:bg-amber-800 whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
            >
              <Wallet className="h-4 w-4" />
              <span>Abrir Caixa Agora</span>
            </button>
          )}
        </div>
      )}

      {/* Top Mode Switcher + Mobile Cart Toggle */}
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-slate-200/80">
          <button
            type="button"
            onClick={() => setActiveView('pos')}
            className={`min-h-[40px] px-4 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
              activeView === 'pos'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShoppingCart className="h-4 w-4" />
            <span>Caixa / Vender</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('history')}
            className={`min-h-[40px] px-4 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
              activeView === 'history'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="h-4 w-4" />
            <span>Vendas Recentes</span>
          </button>
        </div>

        {activeView === 'pos' && (
          <button
            type="button"
            onClick={() => setMobileShowCart(!mobileShowCart)}
            className="lg:hidden min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold flex items-center gap-2 shrink-0"
          >
            <ShoppingCart className="h-4 w-4" />
            <span>
              {mobileShowCart
                ? 'Ver Produtos'
                : `Carrinho (${cart.reduce((a, b) => a + b.quantity, 0)}) · ${formatMT(totalCents)}`}
            </span>
          </button>
        )}
      </div>

      {activeView === 'pos' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT: Search, Categories & Product Grid */}
          <div
            className={`lg:col-span-7 space-y-4 ${
              mobileShowCart ? 'hidden lg:block' : 'block'
            }`}
          >
            {/* Search & Scanner */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleBarcodeOrEnter(search);
                      }
                    }}
                    placeholder="Pesquisar produto por nome, código ou código de barras..."
                    className="w-full min-h-[46px] pl-10 pr-4 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 flex items-center gap-2 text-sm font-medium shrink-0"
                  title="Ler código de barras"
                >
                  <Barcode className="h-5 w-5" />
                  <span className="hidden sm:inline">Ler Código</span>
                </button>
              </div>

              {/* Category & Favorite Filter Tabs */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setOnlyFavorites(!onlyFavorites)}
                  className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 border transition-colors ${
                    onlyFavorites
                      ? 'border-amber-400 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Star className="h-3.5 w-3.5" />
                  <span>Favoritos</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCategory('ALL')}
                  className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                    selectedCategory === 'ALL'
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Todos
                </button>
                {(categories || []).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                      selectedCategory === cat.id
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Product Grid */}
            {filteredProducts.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
                <p className="text-sm font-medium text-slate-700">
                  Nenhum produto encontrado.
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Ajuste a pesquisa ou registe novos produtos no menu Produtos.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {filteredProducts.map((p) => {
                  const outOfStock = p.quantity <= 0;
                  const lowStock = p.quantity > 0 && p.quantity <= p.minStock;
                  const inCart = cart.find((c) => c.product.id === p.id);

                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      disabled={outOfStock && !settings.allowNegativeStock}
                      className={`text-left p-3.5 rounded-2xl border transition-colors flex flex-col justify-between min-h-[124px] ${
                        outOfStock && !settings.allowNegativeStock
                          ? 'bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed'
                          : inCart
                            ? 'bg-emerald-50/70 border-emerald-600'
                            : 'bg-white border-slate-200 hover:border-emerald-500 active:bg-slate-50'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 line-clamp-2">
                            {p.name}
                          </span>
                          {p.favorite && (
                            <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0 mt-0.5" />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1 truncate">
                          {p.internalCode} · {p.unit}
                        </p>
                      </div>

                      <div className="mt-3 pt-2 border-t border-slate-100 flex items-end justify-between gap-2">
                        <span className="text-sm font-bold text-emerald-800 font-mono-num">
                          {formatMT(p.salePriceCents)}
                        </span>
                        <span
                          className={`text-[11px] font-medium font-mono-num ${
                            outOfStock
                              ? 'text-red-600'
                              : lowStock
                                ? 'text-amber-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {outOfStock ? 'Esgotado' : `${p.quantity} disp.`}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* RIGHT: Cart + Totals + Payment */}
          <div
            className={`lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 space-y-4 ${
              mobileShowCart ? 'block' : 'hidden lg:block'
            }`}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-5 w-5 text-emerald-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Carrinho Actual
                </h2>
              </div>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 flex items-center gap-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Limpar</span>
                </button>
              )}
            </div>

            {/* Cart Items */}
            {cart.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                Toque nos produtos à esquerda para adicionar à venda.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {cart.map((item) => (
                  <div
                    key={item.product.id}
                    className="flex items-center justify-between gap-2 py-2 border-b border-slate-100 last:border-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {item.product.name}
                      </p>
                      <p className="text-xs text-slate-500 font-mono-num">
                        {formatMT(item.product.salePriceCents)} / {item.product.unit}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.product.id, item.quantity - 1)}
                        className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100"
                        aria-label="Diminuir quantidade"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <input
                        type="number"
                        step="any"
                        min="0.01"
                        value={item.quantity}
                        onChange={(e) => {
                          const val = Number.parseFloat(e.target.value);
                          if (!Number.isNaN(val)) updateCartQty(item.product.id, val);
                        }}
                        className="w-14 min-h-[38px] text-center rounded-lg border border-slate-200 text-sm font-semibold font-mono-num"
                      />
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.product.id, item.quantity + 1)}
                        className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-100"
                        aria-label="Aumentar quantidade"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="w-24 text-right font-semibold text-sm text-slate-900 font-mono-num shrink-0">
                      {formatMT(calcLineCents(item.product.salePriceCents, item.quantity))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Totals & Discount */}
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between text-sm text-slate-600">
                <span>Subtotal</span>
                <span className="font-mono-num font-medium text-slate-900">
                  {formatMT(subtotalCents)}
                </span>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-sm text-slate-600">Desconto (MT)</label>
                  {canSelfApplyDiscount ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      value={discountMtStr}
                      onChange={(e) => handleDiscountInputChange(e.target.value)}
                      placeholder="0,00"
                      className="w-32 min-h-[40px] px-3 text-right rounded-xl border border-slate-300 text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  ) : (
                    <div className="flex items-center gap-2">
                      {discountCents > 0 ? (
                        <>
                          <span className="text-sm font-semibold font-mono-num text-emerald-700">
                            -{formatMT(discountCents)}
                          </span>
                          <button
                            type="button"
                            onClick={handleClearDiscount}
                            className="text-xs font-medium text-red-600 hover:underline whitespace-nowrap"
                          >
                            Remover
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={cart.length === 0}
                          onClick={() => {
                            setPendingDiscountMtStr('');
                            setPendingDiscountReason('');
                            setOwnerPinInput('');
                            setOwnerPinModalOpen(true);
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          Autorizar Desconto
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {discountCents > 0 && canSelfApplyDiscount && (
                  <input
                    type="text"
                    value={discountReason}
                    onChange={(e) => setDiscountReason(e.target.value)}
                    placeholder={
                      user.role === UserRole.PROPRIETARIA
                        ? 'Motivo do desconto (opcional)'
                        : 'Motivo do desconto (obrigatório)'
                    }
                    className="w-full min-h-[38px] px-3 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                )}

                {discountCents > 0 && !canSelfApplyDiscount && discountAuthOwnerName && (
                  <p className="text-xs text-slate-500 text-right">
                    Autorizado por {discountAuthOwnerName} · {discountReason}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <span className="text-base font-bold text-slate-900">TOTAL</span>
                <span className="text-2xl font-bold text-emerald-700 font-mono-num">
                  {formatMT(totalCents)}
                </span>
              </div>
            </div>

            {/* Payment Method Selector */}
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <p className="text-xs font-semibold text-slate-700">
                Método de Pagamento
              </p>
              <div className="grid grid-cols-3 gap-2">
                {[
                  {id: PaymentMethod.DINHEIRO, label: 'Dinheiro'},
                  {id: PaymentMethod.MPESA, label: 'M-Pesa'},
                  {id: PaymentMethod.EMOLA, label: 'e-Mola'},
                  {id: PaymentMethod.CARTAO, label: 'Cartão'},
                  {id: PaymentMethod.MISTO, label: 'Misto'},
                  {id: PaymentMethod.CREDITO, label: 'Fiado'},
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPaymentMethod(m.id)}
                    className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold transition-colors ${
                      paymentMethod === m.id
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Dynamic Payment Fields */}
              {paymentMethod === PaymentMethod.DINHEIRO && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Valor entregue pelo cliente (MT)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={tenderedCashStr}
                      onChange={(e) => setTenderedCashStr(e.target.value)}
                      placeholder={`${(totalCents / 100).toFixed(2)} (valor exacto)`}
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base font-semibold font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  {computedChangeCents > 0 && (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between">
                      <span className="text-sm font-semibold text-emerald-900">
                        Troco a devolver
                      </span>
                      <span className="text-xl font-bold text-emerald-700 font-mono-num">
                        {formatMT(computedChangeCents)}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {(paymentMethod === PaymentMethod.MPESA ||
                paymentMethod === PaymentMethod.EMOLA ||
                paymentMethod === PaymentMethod.CARTAO) && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Valor confirmado (MT)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={tenderedDigitalStr}
                    onChange={(e) => setTenderedDigitalStr(e.target.value)}
                    placeholder={`${(totalCents / 100).toFixed(2)}`}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              )}

              {paymentMethod === PaymentMethod.MISTO && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Dinheiro (MT)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={mixedCashStr}
                      onChange={(e) => setMixedCashStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      M-Pesa (MT)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={mixedMpesaStr}
                      onChange={(e) => setMixedMpesaStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      e-Mola (MT)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={mixedEmolaStr}
                      onChange={(e) => setMixedEmolaStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Cartão (MT)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={mixedCardStr}
                      onChange={(e) => setMixedCardStr(e.target.value)}
                      placeholder="0,00"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
                    />
                  </div>
                  {computedChangeCents > 0 && (
                    <div className="col-span-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex justify-between text-sm font-bold text-emerald-800">
                      <span>Troco:</span>
                      <span className="font-mono-num">{formatMT(computedChangeCents)}</span>
                    </div>
                  )}
                </div>
              )}

              {paymentMethod === PaymentMethod.CREDITO && (
                <div className="space-y-3 rounded-xl bg-amber-50/70 border border-amber-200 p-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-semibold text-amber-950">
                        Cliente (Obrigatório para Fiado)
                      </label>
                      {(user.role === UserRole.PROPRIETARIA ||
                        user.permissions.canCreateCustomerOnSale) && (
                        <button
                          type="button"
                          onClick={() => setQuickCustomerOpen(true)}
                          className="text-xs font-semibold text-emerald-700 hover:underline flex items-center gap-1"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>Novo Cliente</span>
                        </button>
                      )}
                    </div>
                    <select
                      value={selectedCustomerId}
                      onChange={(e) => setSelectedCustomerId(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                    >
                      <option value="">Seleccione o cliente...</option>
                      {(customers || []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.phone ? `(${c.phone})` : ''} — Dívida:{' '}
                          {formatMT(c.currentDebtCents)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Pagamento inicial (MT)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={creditInitialPaidStr}
                        onChange={(e) => setCreditInitialPaidStr(e.target.value)}
                        placeholder="0,00"
                        className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Método entrada
                      </label>
                      <select
                        value={creditInitialMethod}
                        onChange={(e) =>
                          setCreditInitialMethod(
                            e.target.value as Exclude<
                              PaymentMethod,
                              PaymentMethod.MISTO | PaymentMethod.CREDITO
                            >
                          )
                        }
                        className="w-full min-h-[42px] px-2.5 rounded-xl border border-slate-300 bg-white text-sm"
                      >
                        <option value={PaymentMethod.DINHEIRO}>Dinheiro</option>
                        <option value={PaymentMethod.MPESA}>M-Pesa</option>
                        <option value={PaymentMethod.EMOLA}>e-Mola</option>
                        <option value={PaymentMethod.CARTAO}>Cartão</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Prazo previsto (opcional)
                    </label>
                    <input
                      type="date"
                      value={creditDueDate}
                      onChange={(e) => setCreditDueDate(e.target.value)}
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                    />
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={isSubmitting || cart.length === 0}
                onClick={handleCheckoutClick}
                className="w-full min-h-[52px] rounded-xl bg-emerald-700 text-white font-bold text-base hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-500 transition-colors flex items-center justify-center gap-2"
              >
                <CheckCircle2 className="h-5 w-5" />
                <span>
                  {isSubmitting
                    ? 'A concluir venda...'
                    : `Concluir Venda · ${formatMT(totalCents)}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* RECENT SALES HISTORY */
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Vendas Registadas
            </h2>
            <span className="text-xs text-slate-500">
              {(recentSales || []).length} registos recentes
            </span>
          </div>
          {!recentSales || recentSales.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Ainda não existem vendas registadas.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Nº Venda</th>
                    <th className="py-3 px-4 font-semibold">Data / Hora</th>
                    <th className="py-3 px-4 font-semibold">Vendedor(a)</th>
                    <th className="py-3 px-4 font-semibold">Pagamento</th>
                    <th className="py-3 px-4 font-semibold text-right">Total</th>
                    <th className="py-3 px-4 font-semibold">Estado</th>
                    <th className="py-3 px-4 font-semibold text-right">Acções</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recentSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono-num font-medium text-slate-900">
                        {s.saleNumber}
                      </td>
                      <td className="py-3 px-4 text-slate-600 tabular-nums">
                        {formatDateTimeMZ(s.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{s.userName}</td>
                      <td className="py-3 px-4 text-slate-600">
                        {s.paymentMethod}
                        {s.customerName ? ` · ${s.customerName}` : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900">
                        {formatMT(s.totalCents)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`text-xs font-semibold ${
                            s.status === SaleStatus.ANULADA
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {s.status === SaleStatus.ANULADA ? 'Anulada' : 'Concluída'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openSaleReceiptById(s)}
                          className="text-xs font-semibold text-emerald-700 hover:underline px-2 py-1"
                        >
                          Recibo
                        </button>
                        {user.role === UserRole.PROPRIETARIA &&
                          s.status === SaleStatus.CONCLUIDA && (
                            <button
                              type="button"
                              onClick={() => setVoidTarget(s)}
                              className="text-xs font-semibold text-red-600 hover:underline px-2 py-1"
                            >
                              Anular
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Barcode Scanner Modal */}
      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onCodeDetected={handleBarcodeOrEnter}
      />

      {/* Receipt Print Modal */}
      <ReceiptModal
        open={!!completedReceipt}
        onClose={() => setCompletedReceipt(null)}
        sale={completedReceipt?.sale ?? null}
        items={completedReceipt?.items ?? []}
        payments={completedReceipt?.payments ?? []}
        settings={settings}
        tenant={tenant}
      />

      {/* Credit Sale Confirmation */}
      <ConfirmDialog
        open={confirmCreditOpen}
        onClose={() => setConfirmCreditOpen(false)}
        onConfirm={executeSaleSubmission}
        loading={isSubmitting}
        title="Confirmar Venda a Fiado (Crédito)"
        description={`Confirmar venda no valor de ${formatMT(totalCents)} para ${
          selectedCustomerObj?.name || 'Cliente'
        }? Entrada inicial: ${formatMT(mtToCents(creditInitialPaidStr))}. Saldo a registar como dívida: ${formatMT(
          Math.max(0, totalCents - mtToCents(creditInitialPaidStr))
        )}.`}
        confirmLabel="Confirmar Fiado"
      />

      {/* Quick Customer Create Modal */}
      <Modal
        open={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        title="Novo Cliente Rápido"
        size="sm"
      >
        <form onSubmit={handleQuickCreateCustomer} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Nome do cliente
            </label>
            <input
              type="text"
              value={quickCustomerName}
              onChange={(e) => setQuickCustomerName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Telefone (opcional)
            </label>
            <input
              type="text"
              value={quickCustomerPhone}
              onChange={(e) => setQuickCustomerPhone(e.target.value)}
              placeholder="Ex.: 84 000 0000"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <button
            type="submit"
            className="w-full min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Guardar Cliente
          </button>
        </form>
      </Modal>

      {/* Owner PIN Modal for Discount Authorization */}
      <Modal
        open={ownerPinModalOpen}
        onClose={() => setOwnerPinModalOpen(false)}
        title="Autorização de Desconto"
        subtitle="Introduza o valor, motivo e PIN da Proprietária"
        size="sm"
      >
        <form onSubmit={handleAuthorizeDiscount} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Valor do desconto (MT)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={pendingDiscountMtStr}
              onChange={(e) => setPendingDiscountMtStr(e.target.value)}
              placeholder="Ex.: 50,00"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              autoFocus
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Motivo do desconto (obrigatório)
            </label>
            <input
              type="text"
              value={pendingDiscountReason}
              onChange={(e) => setPendingDiscountReason(e.target.value)}
              placeholder="Ex.: Cliente habitual / Embalagem danificada"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              PIN da Proprietária
            </label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={ownerPinInput}
              onChange={(e) => setOwnerPinInput(e.target.value.replace(/\D/g, ''))}
              placeholder="••••"
              className="w-full min-h-[46px] px-4 rounded-xl border border-slate-300 text-center text-lg tracking-widest font-mono-num"
              required
            />
          </div>
          <button
            type="submit"
            className="w-full min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Autorizar Desconto
          </button>
        </form>
      </Modal>

      {/* Void Sale Modal (Owner Only) */}
      <Modal
        open={!!voidTarget}
        onClose={() => setVoidTarget(null)}
        title={`Anular Venda ${voidTarget?.saleNumber || ''}`}
        size="sm"
      >
        <form onSubmit={handleVoidSaleConfirm} className="space-y-4">
          <p className="text-sm text-slate-600">
            A anulação devolve os artigos ao stock e estorna a dívida ou movimento de caixa associado.
          </p>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Motivo da anulação (obrigatório)
            </label>
            <input
              type="text"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Ex.: Erro de registo / Devolução imediata"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setVoidTarget(null)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700"
            >
              Confirmar Anulação
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
