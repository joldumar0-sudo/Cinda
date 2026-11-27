import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Eye, Pencil, Power, Search, UserPlus} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {
  createCustomer,
  toggleCustomerActive,
  updateCustomer,
} from '../../services/credit.service';
import type {Customer, StoreSettings, User} from '../../types/models';
import {centsToMt, formatMT, mtToCents} from '../../utils/currency';
import {formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface CustomersPageProps {
  user: User;
  settings: StoreSettings;
}

export function CustomersPage({user, settings}: CustomersPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);
  const customers = useLiveQuery(
    () => db.customers.filter((c) => belongsToTenant(c, tenantId)).sortBy('name'),
    [tenantId]
  );
  const [search, setSearch] = useState('');

  // Form Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [creditLimitStr, setCreditLimitStr] = useState('');

  // Customer Detail Modal
  const [detailCustomer, setDetailCustomer] = useState<Customer | null>(null);
  const detailData = useLiveQuery(async () => {
    if (!detailCustomer) return null;
    const [sales, credits, payments] = await Promise.all([
      db.sales.where('customerId').equals(detailCustomer.id).reverse().sortBy('createdAt'),
      db.creditTransactions
        .where('customerId')
        .equals(detailCustomer.id)
        .reverse()
        .sortBy('createdAt'),
      db.creditPayments
        .where('customerId')
        .equals(detailCustomer.id)
        .reverse()
        .sortBy('createdAt'),
    ]);
    return {
      sales: sales.filter((r) => belongsToTenant(r, tenantId)),
      credits: credits.filter((r) => belongsToTenant(r, tenantId)),
      payments: payments.filter((r) => belongsToTenant(r, tenantId)),
    };
  }, [detailCustomer?.id, tenantId]);

  const filtered = useMemo(() => {
    if (!customers) return [];
    const term = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (!term) return true;
      return (
        c.name.toLowerCase().includes(term) || c.phone.toLowerCase().includes(term)
      );
    });
  }, [customers, search]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setAddress('');
    setNotes('');
    setCreditLimitStr(
      settings.defaultCreditLimitCents
        ? centsToMt(settings.defaultCreditLimitCents).toFixed(2)
        : ''
    );
    setFormOpen(true);
  };

  const openEdit = (c: Customer) => {
    setEditing(c);
    setName(c.name);
    setPhone(c.phone);
    setAddress(c.address);
    setNotes(c.notes);
    setCreditLimitStr(
      c.creditLimitCents !== null ? centsToMt(c.creditLimitCents).toFixed(2) : ''
    );
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const creditLimitCents = creditLimitStr.trim()
        ? mtToCents(creditLimitStr)
        : null;
      if (editing) {
        await updateCustomer(user, editing.id, {
          name,
          phone,
          address,
          notes,
          creditLimitCents,
        });
        showToast('Cliente actualizado.', 'success');
      } else {
        await createCustomer(user, {
          name,
          phone,
          address,
          notes,
          creditLimitCents,
        });
        showToast('Cliente registado.', 'success');
      }
      setFormOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar cliente.', 'error');
    }
  };

  const handleToggleActive = async (c: Customer) => {
    try {
      await toggleCustomerActive(user, c.id, !c.active);
      showToast(
        c.active ? `Cliente "${c.name}" desactivado.` : `Cliente "${c.name}" reactivado.`,
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao alterar estado.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Pesquisar cliente por nome ou telefone..."
            className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-300 text-sm"
          />
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
        >
          <UserPlus className="h-4 w-4" />
          <span>Novo Cliente</span>
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum cliente registado ainda.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Nome</th>
                  <th className="py-3 px-4 font-semibold">Telefone</th>
                  <th className="py-3 px-4 font-semibold text-right">Limite Crédito</th>
                  <th className="py-3 px-4 font-semibold text-right">Dívida Actual</th>
                  <th className="py-3 px-4 font-semibold">Estado</th>
                  <th className="py-3 px-4 font-semibold text-right">Acções</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-medium text-slate-900">{c.name}</td>
                    <td className="py-3 px-4 text-slate-600">{c.phone || '—'}</td>
                    <td className="py-3 px-4 text-right font-mono-num text-slate-600">
                      {c.creditLimitCents !== null ? formatMT(c.creditLimitCents) : 'Sem limite'}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono-num font-semibold ${
                        c.currentDebtCents > 0 ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatMT(c.currentDebtCents)}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {c.active ? 'Activo' : 'Inactivo'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={() => setDetailCustomer(c)}
                        className="p-2 rounded-lg text-slate-600 hover:bg-slate-100"
                        title="Ficha do cliente"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(c)}
                        className="p-2 rounded-lg text-emerald-700 hover:bg-emerald-50"
                        title="Editar"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleActive(c)}
                        className="p-2 rounded-lg text-amber-700 hover:bg-amber-50"
                        title={c.active ? 'Desactivar' : 'Activar'}
                      >
                        <Power className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Editar Cliente: ${editing.name}` : 'Novo Cliente'}
        size="md"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome Completo *
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Telefone (Opcional)
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="84 000 0000"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Limite de Crédito (MT)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={creditLimitStr}
                onChange={(e) => setCreditLimitStr(e.target.value)}
                placeholder="Vazio = sem limite"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Endereço (Opcional)
            </label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Observações
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
            >
              Guardar Cliente
            </button>
          </div>
        </form>
      </Modal>

      {/* Customer Detail Sheet */}
      <Modal
        open={!!detailCustomer}
        onClose={() => setDetailCustomer(null)}
        title={`Ficha do Cliente — ${detailCustomer?.name || ''}`}
        subtitle={`Saldo devedor actual: ${formatMT(detailCustomer?.currentDebtCents || 0)}`}
        size="lg"
      >
        {detailData && (
          <div className="space-y-5 text-xs">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 mb-2">
                Histórico de Compras ({detailData.sales.length})
              </h4>
              {detailData.sales.length === 0 ? (
                <p className="text-slate-500">Nenhuma compra associada.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {detailData.sales.map((s) => (
                    <div key={s.id} className="p-3 flex justify-between">
                      <span>
                        <strong>{s.saleNumber}</strong> · {formatDateTimeMZ(s.createdAt)}
                      </span>
                      <span className="font-mono-num font-semibold">
                        {formatMT(s.totalCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="text-sm font-semibold text-slate-900 mb-2">
                Pagamentos de Dívida Efectuados ({detailData.payments.length})
              </h4>
              {detailData.payments.length === 0 ? (
                <p className="text-slate-500">Sem pagamentos registados.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {detailData.payments.map((p) => (
                    <div key={p.id} className="p-3 flex justify-between">
                      <span>
                        {formatDateTimeMZ(p.createdAt)} · {p.method}
                      </span>
                      <span className="font-mono-num font-semibold text-emerald-700">
                        {formatMT(p.amountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
