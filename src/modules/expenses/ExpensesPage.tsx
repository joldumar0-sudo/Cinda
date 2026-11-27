import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Plus, Receipt, Search} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {createExpense} from '../../services/expense.service';
import {ExpenseCategory, PaymentMethod} from '../../types/enums';
import type {User} from '../../types/models';
import {formatMT, mtToCents} from '../../utils/currency';
import {formatDateMZ, toIsoDateOnly} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface ExpensesPageProps {
  user: User;
}

export function ExpensesPage({user}: ExpensesPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);
  const expenses = useLiveQuery(
    async () => {
      const all = await db.expenses.orderBy('createdAt').reverse().toArray();
      return all.filter((e) => belongsToTenant(e, tenantId));
    },
    [tenantId]
  );

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');

  const [modalOpen, setModalOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>(ExpenseCategory.TRANSPORTE);
  const [amountStr, setAmountStr] = useState('');
  const [date, setDate] = useState(() => toIsoDateOnly(new Date()));
  const [paymentMethod, setPaymentMethod] = useState<
    Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>
  >(PaymentMethod.DINHEIRO);
  const [deductFromOpenCash, setDeductFromOpenCash] = useState(true);
  const [receiptRef, setReceiptRef] = useState('');

  const filtered = useMemo(() => {
    if (!expenses) return [];
    const term = search.trim().toLowerCase();
    return expenses.filter((e) => {
      if (catFilter !== 'ALL' && e.category !== catFilter) return false;
      if (!term) return true;
      return (
        e.description.toLowerCase().includes(term) ||
        e.category.toLowerCase().includes(term)
      );
    });
  }, [expenses, search, catFilter]);

  const totalFilteredCents = useMemo(
    () => filtered.reduce((acc, e) => acc + e.amountCents, 0),
    [filtered]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createExpense(user, {
        description,
        category,
        amountCents: mtToCents(amountStr),
        date,
        paymentMethod,
        deductFromOpenCash,
        receiptRef,
      });
      showToast('Despesa registada com sucesso.', 'success');
      setModalOpen(false);
      setDescription('');
      setAmountStr('');
      setReceiptRef('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar despesa.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-1 flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar despesa..."
              className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
          >
            <option value="ALL">Todas as categorias</option>
            {Object.values(ExpenseCategory).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Registar Despesa</span>
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-slate-600">
          <Receipt className="h-4 w-4 text-slate-400" />
          <span>Total das despesas filtradas ({filtered.length})</span>
        </div>
        <span className="text-lg font-bold font-mono-num text-red-600">
          {formatMT(totalFilteredCents)}
        </span>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Sem despesas registadas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Data</th>
                  <th className="py-3 px-4 font-semibold">Categoria</th>
                  <th className="py-3 px-4 font-semibold">Descrição</th>
                  <th className="py-3 px-4 font-semibold">Pagamento</th>
                  <th className="py-3 px-4 font-semibold text-right">Valor</th>
                  <th className="py-3 px-4 font-semibold">Registado por</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((exp) => (
                  <tr key={exp.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 tabular-nums text-slate-600">
                      {formatDateMZ(exp.date)}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-800">
                      {exp.category}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {exp.description}
                      {exp.receiptRef ? ` (Ref: ${exp.receiptRef})` : ''}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {exp.paymentMethod}
                      {exp.cashSessionId ? ' · Caixa' : ''}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-num font-semibold text-red-600">
                      {formatMT(exp.amountCents)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{exp.userName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Registar Nova Despesa"
        size="md"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Categoria *
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                {Object.values(ExpenseCategory).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Data *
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

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Descrição *
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ex.: Pagamento de chapa / Compra de energia Credelec"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Valor (MT) *
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base font-bold font-mono-num"
                required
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
              </select>
            </div>
          </div>

          {paymentMethod === PaymentMethod.DINHEIRO && (
            <label className="flex items-center gap-2.5 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={deductFromOpenCash}
                onChange={(e) => setDeductFromOpenCash(e.target.checked)}
                className="h-4 w-4 accent-emerald-700"
              />
              <span>Descontar do caixa diário aberto</span>
            </label>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Comprovativo / Referência (Opcional)
            </label>
            <input
              type="text"
              value={receiptRef}
              onChange={(e) => setReceiptRef(e.target.value)}
              placeholder="Ex.: Fatura nº 442"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Guardar Despesa
          </button>
        </form>
      </Modal>
    </div>
  );
}
