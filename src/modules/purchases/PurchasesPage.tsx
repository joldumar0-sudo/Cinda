import React, {useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Banknote, Plus, ShoppingBag, Trash2} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {createPurchase, payPurchaseBalance} from '../../services/purchase.service';
import {PaymentMethod, PurchaseStatus} from '../../types/enums';
import type {Purchase, User} from '../../types/models';
import {calcLineCents, centsToMt, formatMT, mtToCents} from '../../utils/currency';
import {formatDateMZ, toIsoDateOnly} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface PurchasesPageProps {
  user: User;
}

interface PurchaseDraftLine {
  productId: string;
  productName: string;
  quantity: number;
  unitCostMt: string;
}

export function PurchasesPage({user}: PurchasesPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);

  const purchases = useLiveQuery(
    async () => {
      const all = await db.purchases.orderBy('createdAt').reverse().toArray();
      return all.filter((p) => belongsToTenant(p, tenantId));
    },
    [tenantId]
  );
  const suppliers = useLiveQuery(
    () =>
      db.suppliers
        .filter((s) => s.active && belongsToTenant(s, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const products = useLiveQuery(
    () =>
      db.products
        .filter((p) => p.active && belongsToTenant(p, tenantId))
        .sortBy('name'),
    [tenantId]
  );

  // New Purchase Modal
  const [newOpen, setNewOpen] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [date, setDate] = useState(() => toIsoDateOnly(new Date()));
  const [lines, setLines] = useState<PurchaseDraftLine[]>([]);
  const [selectedProdId, setSelectedProdId] = useState('');
  const [discountStr, setDiscountStr] = useState('');
  const [paidStr, setPaidStr] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<
    Exclude<PaymentMethod, PaymentMethod.MISTO>
  >(PaymentMethod.DINHEIRO);
  const [deductFromCash, setDeductFromCash] = useState(false);
  const [notes, setNotes] = useState('');

  // Pay Balance Modal
  const [payingPurchase, setPayingPurchase] = useState<Purchase | null>(null);
  const [payAmountStr, setPayAmountStr] = useState('');
  const [payMethod, setPayMethod] = useState<
    Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>
  >(PaymentMethod.DINHEIRO);
  const [payDeductCash, setPayDeductCash] = useState(false);

  const openNewPurchase = () => {
    setSupplierId(suppliers?.[0]?.id || '');
    setDate(toIsoDateOnly(new Date()));
    setLines([]);
    setSelectedProdId(products?.[0]?.id || '');
    setDiscountStr('');
    setPaidStr('');
    setPaymentMethod(PaymentMethod.DINHEIRO);
    setDeductFromCash(false);
    setNotes('');
    setNewOpen(true);
  };

  const addLine = () => {
    const prod = products?.find((p) => p.id === selectedProdId);
    if (!prod) return;
    if (lines.some((l) => l.productId === prod.id)) {
      showToast('Este produto já está na lista da compra.', 'info');
      return;
    }
    setLines((prev) => [
      ...prev,
      {
        productId: prod.id,
        productName: prod.name,
        quantity: 1,
        unitCostMt: centsToMt(prod.costPriceCents).toFixed(2),
      },
    ]);
  };

  const subtotalCents = lines.reduce(
    (acc, l) => acc + calcLineCents(mtToCents(l.unitCostMt), l.quantity),
    0
  );
  const discountCents = Math.min(subtotalCents, Math.max(0, mtToCents(discountStr)));
  const totalCents = Math.max(0, subtotalCents - discountCents);

  const handleCreatePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplierId) {
      showToast('Seleccione um fornecedor.', 'error');
      return;
    }
    if (lines.length === 0) {
      showToast('Adicione pelo menos um produto à compra.', 'error');
      return;
    }

    try {
      const paidCents =
        paymentMethod === PaymentMethod.CREDITO
          ? mtToCents(paidStr || '0')
          : paidStr.trim()
            ? mtToCents(paidStr)
            : totalCents;

      await createPurchase(user, {
        supplierId,
        date,
        items: lines.map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          unitCostCents: mtToCents(l.unitCostMt),
        })),
        discountCents,
        paidCents,
        paymentMethod,
        deductFromOpenCash: deductFromCash,
        notes,
      });
      showToast('Compra registada e stock actualizado!', 'success');
      setNewOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar compra.', 'error');
    }
  };

  const handlePayBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingPurchase) return;
    try {
      await payPurchaseBalance(user, {
        purchaseId: payingPurchase.id,
        amountCents: mtToCents(payAmountStr),
        method: payMethod,
        deductFromOpenCash: payDeductCash,
      });
      showToast('Pagamento ao fornecedor registado.', 'success');
      setPayingPurchase(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao pagar compra.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Compras e Recepção de Mercadoria
          </h2>
          <p className="text-xs text-slate-500">
            Cada compra actualiza o stock, o custo de aquisição e a conta do fornecedor atomicamente
          </p>
        </div>
        <button
          type="button"
          onClick={openNewPurchase}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
        >
          <ShoppingBag className="h-4 w-4" />
          <span>Nova Compra / Entrada</span>
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {!purchases || purchases.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Ainda não existem compras registadas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Nº Compra</th>
                  <th className="py-3 px-4 font-semibold">Data</th>
                  <th className="py-3 px-4 font-semibold">Fornecedor</th>
                  <th className="py-3 px-4 font-semibold text-right">Total</th>
                  <th className="py-3 px-4 font-semibold text-right">Pago</th>
                  <th className="py-3 px-4 font-semibold text-right">Por Pagar</th>
                  <th className="py-3 px-4 font-semibold">Estado</th>
                  <th className="py-3 px-4 font-semibold text-right">Acção</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchases.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono-num font-medium text-slate-900">
                      {p.purchaseNumber}
                    </td>
                    <td className="py-3 px-4 tabular-nums text-slate-600">
                      {formatDateMZ(p.date)}
                    </td>
                    <td className="py-3 px-4 text-slate-800">{p.supplierName}</td>
                    <td className="py-3 px-4 text-right font-mono-num font-semibold">
                      {formatMT(p.totalCents)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-num text-emerald-700">
                      {formatMT(p.paidCents)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-num font-semibold text-amber-700">
                      {formatMT(p.balancePayableCents)}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      {p.status === PurchaseStatus.PAGA
                        ? 'Paga'
                        : p.status === PurchaseStatus.PARCIALMENTE_PAGA
                          ? 'Parcial'
                          : 'Pendente'}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {p.balancePayableCents > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPayingPurchase(p);
                            setPayAmountStr(
                              centsToMt(p.balancePayableCents).toFixed(2)
                            );
                            setPayMethod(PaymentMethod.DINHEIRO);
                            setPayDeductCash(false);
                          }}
                          className="min-h-[36px] px-3 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 inline-flex items-center gap-1"
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          <span>Pagar</span>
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

      {/* New Purchase Modal */}
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="Nova Compra de Mercadoria"
        size="xl"
      >
        <form onSubmit={handleCreatePurchase} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Fornecedor *
              </label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                required
              >
                <option value="">Seleccione o fornecedor...</option>
                {(suppliers || []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Data da Compra *
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
                required
              />
            </div>
          </div>

          {/* Add Product Line */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-3">
            <div className="flex gap-2">
              <select
                value={selectedProdId}
                onChange={(e) => setSelectedProdId(e.target.value)}
                className="flex-1 min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                {(products || []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (Stock actual: {p.quantity} {p.unit})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={addLine}
                className="min-h-[44px] px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 flex items-center gap-1.5 shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Adicionar</span>
              </button>
            </div>

            {lines.length > 0 && (
              <div className="space-y-2">
                {lines.map((line, idx) => (
                  <div
                    key={line.productId}
                    className="grid grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-xl border border-slate-200"
                  >
                    <div className="col-span-12 sm:col-span-4 text-sm font-medium text-slate-900 truncate">
                      {line.productName}
                    </div>
                    <div className="col-span-4 sm:col-span-3">
                      <label className="block text-[10px] text-slate-500">Qtd</label>
                      <input
                        type="number"
                        step="any"
                        min="0.01"
                        value={line.quantity}
                        onChange={(e) => {
                          const q = Number.parseFloat(e.target.value) || 0;
                          setLines((prev) =>
                            prev.map((l, i) => (i === idx ? {...l, quantity: q} : l))
                          );
                        }}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 text-sm font-mono-num"
                      />
                    </div>
                    <div className="col-span-5 sm:col-span-3">
                      <label className="block text-[10px] text-slate-500">
                        Custo Unit. (MT)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={line.unitCostMt}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLines((prev) =>
                            prev.map((l, i) => (i === idx ? {...l, unitCostMt: v} : l))
                          );
                        }}
                        className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 text-sm font-mono-num"
                      />
                    </div>
                    <div className="col-span-3 sm:col-span-2 flex items-center justify-end gap-2">
                      <span className="text-xs font-mono-num font-semibold">
                        {formatMT(calcLineCents(mtToCents(line.unitCostMt), line.quantity))}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setLines((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Desconto (MT)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={discountStr}
                onChange={(e) => setDiscountStr(e.target.value)}
                placeholder="0,00"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Método de Pagamento
              </label>
              <select
                value={paymentMethod}
                onChange={(e) =>
                  setPaymentMethod(e.target.value as typeof paymentMethod)
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value={PaymentMethod.DINHEIRO}>Dinheiro</option>
                <option value={PaymentMethod.MPESA}>M-Pesa</option>
                <option value={PaymentMethod.EMOLA}>e-Mola</option>
                <option value={PaymentMethod.CARTAO}>Cartão</option>
                <option value={PaymentMethod.CREDITO}>A Crédito / Prazo</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Valor Pago Agora (MT)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={paidStr}
                onChange={(e) => setPaidStr(e.target.value)}
                placeholder={
                  paymentMethod === PaymentMethod.CREDITO
                    ? '0,00'
                    : `${(totalCents / 100).toFixed(2)}`
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
          </div>

          {paymentMethod === PaymentMethod.DINHEIRO && (
            <label className="flex items-center gap-2.5 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={deductFromCash}
                onChange={(e) => setDeductFromCash(e.target.checked)}
                className="h-4 w-4 accent-emerald-700"
              />
              <span>Descontar saída em dinheiro do caixa diário aberto</span>
            </label>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Notas / Referência da Factura
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-200">
            <div>
              <p className="text-xs text-slate-500">Total da Compra</p>
              <p className="text-xl font-bold text-emerald-800 font-mono-num">
                {formatMT(totalCents)}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setNewOpen(false)}
                className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
              >
                Confirmar Compra
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Pay Purchase Balance Modal */}
      <Modal
        open={!!payingPurchase}
        onClose={() => setPayingPurchase(null)}
        title={`Pagar Fornecedor — ${payingPurchase?.purchaseNumber || ''}`}
        subtitle={
          payingPurchase
            ? `${payingPurchase.supplierName} · Em dívida: ${formatMT(payingPurchase.balancePayableCents)}`
            : ''
        }
        size="sm"
      >
        <form onSubmit={handlePayBalance} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Valor a Pagar (MT) *
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={payAmountStr}
              onChange={(e) => setPayAmountStr(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base font-bold font-mono-num"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Método de Pagamento
            </label>
            <select
              value={payMethod}
              onChange={(e) =>
                setPayMethod(e.target.value as typeof payMethod)
              }
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={PaymentMethod.DINHEIRO}>Dinheiro</option>
              <option value={PaymentMethod.MPESA}>M-Pesa</option>
              <option value={PaymentMethod.EMOLA}>e-Mola</option>
              <option value={PaymentMethod.CARTAO}>Cartão</option>
            </select>
          </div>
          {payMethod === PaymentMethod.DINHEIRO && (
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={payDeductCash}
                onChange={(e) => setPayDeductCash(e.target.checked)}
                className="h-4 w-4 accent-emerald-700"
              />
              <span>Descontar do caixa aberto</span>
            </label>
          )}
          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Confirmar Pagamento
          </button>
        </form>
      </Modal>
    </div>
  );
}
