import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Banknote, Clock, Search, Users} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {payCreditTransaction} from '../../services/credit.service';
import {CreditStatus, PaymentMethod} from '../../types/enums';
import type {CreditTransaction, User} from '../../types/models';
import {centsToMt, formatMT, mtToCents} from '../../utils/currency';
import {daysUntil, formatDateMZ, formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface CreditPageProps {
  user: User;
}

export function CreditPage({user}: CreditPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);
  const [tab, setTab] = useState<'debts' | 'overdue' | 'debtors' | 'payments'>('debts');
  const [search, setSearch] = useState('');

  // Payment modal
  const [payingTx, setPayingTx] = useState<CreditTransaction | null>(null);
  const [payAmountStr, setPayAmountStr] = useState('');
  const [payMethod, setPayMethod] = useState<
    Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>
  >(PaymentMethod.DINHEIRO);
  const [payNotes, setPayNotes] = useState('');

  const creditTxs = useLiveQuery(
    async () => {
      const all = await db.creditTransactions.orderBy('createdAt').reverse().toArray();
      return all.filter((tx) => belongsToTenant(tx, tenantId));
    },
    [tenantId]
  );
  const customers = useLiveQuery(
    () => db.customers.filter((c) => belongsToTenant(c, tenantId)).sortBy('name'),
    [tenantId]
  );
  const creditPayments = useLiveQuery(
    async () => {
      const all = await db.creditPayments.orderBy('createdAt').reverse().toArray();
      return all.filter((p) => belongsToTenant(p, tenantId)).slice(0, 100);
    },
    [tenantId]
  );

  const debtors = useMemo(
    () => (customers || []).filter((c) => c.currentDebtCents > 0),
    [customers]
  );

  const totalReceivableCents = useMemo(
    () => debtors.reduce((acc, c) => acc + c.currentDebtCents, 0),
    [debtors]
  );

  const overdueTxs = useMemo(() => {
    return (creditTxs || []).filter((tx) => {
      if (tx.balanceCents <= 0 || !tx.dueDate) return false;
      const d = daysUntil(tx.dueDate);
      return d !== null && d < 0;
    });
  }, [creditTxs]);

  const displayedTxs = useMemo(() => {
    const base = tab === 'overdue' ? overdueTxs : creditTxs || [];
    const term = search.trim().toLowerCase();
    if (!term) return base;
    return base.filter(
      (tx) =>
        tx.customerName.toLowerCase().includes(term) ||
        tx.saleNumber.toLowerCase().includes(term)
    );
  }, [tab, overdueTxs, creditTxs, search]);

  const openPayModal = (tx: CreditTransaction) => {
    setPayingTx(tx);
    setPayAmountStr(centsToMt(tx.balanceCents).toFixed(2));
    setPayMethod(PaymentMethod.DINHEIRO);
    setPayNotes('');
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingTx) return;
    try {
      await payCreditTransaction(user, {
        creditTransactionId: payingTx.id,
        amountCents: mtToCents(payAmountStr),
        method: payMethod,
        notes: payNotes,
      });
      showToast('Pagamento de fiado registado com sucesso.', 'success');
      setPayingTx(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar pagamento.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">Total a Receber</p>
          <p className="mt-1 text-2xl font-bold text-emerald-800 font-mono-num">
            {formatMT(totalReceivableCents)}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">Clientes Devedores</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono-num">
            {debtors.length}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-xs font-medium text-slate-500">Dívidas Vencidas</p>
          <p className="mt-1 text-2xl font-bold text-red-600 font-mono-num">
            {overdueTxs.length}
          </p>
        </div>
      </div>

      {/* Filter Bar & Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex p-1 bg-slate-100 rounded-xl flex-wrap gap-1">
          {[
            {id: 'debts', label: 'Todas as Dívidas'},
            {id: 'overdue', label: `Vencidas (${overdueTxs.length})`},
            {id: 'debtors', label: `Devedores (${debtors.length})`},
            {id: 'payments', label: 'Histórico Pagamentos'},
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {(tab === 'debts' || tab === 'overdue') && (
          <div className="relative w-full md:w-72">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cliente ou nº da venda..."
              className="w-full min-h-[40px] pl-10 pr-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>
        )}
      </div>

      {/* Content */}
      {(tab === 'debts' || tab === 'overdue') && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          {displayedTxs.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Sem dívidas nesta vista.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Cliente</th>
                    <th className="py-3 px-4 font-semibold">Venda</th>
                    <th className="py-3 px-4 font-semibold">Data</th>
                    <th className="py-3 px-4 font-semibold">Prazo</th>
                    <th className="py-3 px-4 font-semibold text-right">Inicial</th>
                    <th className="py-3 px-4 font-semibold text-right">Pago</th>
                    <th className="py-3 px-4 font-semibold text-right">Saldo</th>
                    <th className="py-3 px-4 font-semibold">Estado</th>
                    <th className="py-3 px-4 font-semibold text-right">Acção</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedTxs.map((tx) => {
                    const overdue =
                      tx.balanceCents > 0 &&
                      tx.dueDate &&
                      (daysUntil(tx.dueDate) ?? 0) < 0;
                    return (
                      <tr key={tx.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-medium text-slate-900">
                          {tx.customerName}
                        </td>
                        <td className="py-3 px-4 font-mono-num text-xs text-slate-600">
                          {tx.saleNumber}
                        </td>
                        <td className="py-3 px-4 text-xs tabular-nums text-slate-600">
                          {formatDateMZ(tx.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-xs tabular-nums">
                          {tx.dueDate ? (
                            <span
                              className={
                                overdue ? 'text-red-600 font-semibold' : 'text-slate-600'
                              }
                            >
                              {formatDateMZ(tx.dueDate)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-slate-600">
                          {formatMT(tx.initialAmountCents)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-emerald-700">
                          {formatMT(tx.paidAmountCents)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900">
                          {formatMT(tx.balanceCents)}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          {tx.status === CreditStatus.PAGO ? (
                            <span className="text-emerald-700">Pago</span>
                          ) : tx.status === CreditStatus.PARCIAL ? (
                            <span className="text-amber-700">Parcial</span>
                          ) : (
                            <span className="text-red-600">Pendente</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {tx.balanceCents > 0 && (
                            <button
                              type="button"
                              onClick={() => openPayModal(tx)}
                              className="min-h-[36px] px-3 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 inline-flex items-center gap-1.5"
                            >
                              <Banknote className="h-3.5 w-3.5" />
                              <span>Receber</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'debtors' && (
        <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100">
          {debtors.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
              <Users className="h-6 w-6 text-slate-400" />
              <span>Nenhum cliente com dívida pendente.</span>
            </div>
          ) : (
            debtors.map((d) => (
              <div
                key={d.id}
                className="p-4 flex items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-semibold text-slate-900">{d.name}</p>
                  <p className="text-xs text-slate-500">
                    {d.phone || 'Sem telefone'} {d.address ? `· ${d.address}` : ''}
                  </p>
                </div>
                <span className="text-base font-bold font-mono-num text-amber-700">
                  {formatMT(d.currentDebtCents)}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'payments' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          {!creditPayments || creditPayments.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
              <Clock className="h-6 w-6 text-slate-400" />
              <span>Ainda não existem pagamentos de fiado registados.</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Data / Hora</th>
                    <th className="py-3 px-4 font-semibold">Cliente</th>
                    <th className="py-3 px-4 font-semibold">Método</th>
                    <th className="py-3 px-4 font-semibold text-right">Valor Pago</th>
                    <th className="py-3 px-4 font-semibold">Recebido por</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {creditPayments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 px-4 tabular-nums">
                        {formatDateTimeMZ(p.createdAt)}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {p.customerName}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{p.method}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-emerald-700">
                        {formatMT(p.amountCents)}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{p.userName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Receive Payment Modal */}
      <Modal
        open={!!payingTx}
        onClose={() => setPayingTx(null)}
        title={`Receber Pagamento — ${payingTx?.customerName || ''}`}
        subtitle={
          payingTx
            ? `Venda ${payingTx.saleNumber} · Saldo em dívida: ${formatMT(payingTx.balanceCents)}`
            : ''
        }
        size="sm"
      >
        <form onSubmit={handlePaySubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Valor a Pagar (MT) *
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={payAmountStr}
              onChange={(e) => setPayAmountStr(e.target.value)}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 text-base font-bold font-mono-num"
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
                setPayMethod(
                  e.target.value as Exclude<
                    PaymentMethod,
                    PaymentMethod.MISTO | PaymentMethod.CREDITO
                  >
                )
              }
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={PaymentMethod.DINHEIRO}>Dinheiro</option>
              <option value={PaymentMethod.MPESA}>M-Pesa</option>
              <option value={PaymentMethod.EMOLA}>e-Mola</option>
              <option value={PaymentMethod.CARTAO}>Cartão</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Observação (Opcional)
            </label>
            <input
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Confirmar Recebimento
          </button>
        </form>
      </Modal>
    </div>
  );
}
