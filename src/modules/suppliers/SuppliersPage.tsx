import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Eye, Pencil, Power, Search, Truck} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {
  createSupplier,
  toggleSupplierActive,
  updateSupplier,
} from '../../services/purchase.service';
import type {Supplier, User} from '../../types/models';
import {formatMT} from '../../utils/currency';
import {formatDateMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface SuppliersPageProps {
  user: User;
}

export function SuppliersPage({user}: SuppliersPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);
  const suppliers = useLiveQuery(
    () => db.suppliers.filter((s) => belongsToTenant(s, tenantId)).sortBy('name'),
    [tenantId]
  );
  const [search, setSearch] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [nuit, setNuit] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [notes, setNotes] = useState('');

  const [detailSupplier, setDetailSupplier] = useState<Supplier | null>(null);
  const supplierPurchases = useLiveQuery(
    async () => {
      if (!detailSupplier) return [] as import('../../types/models').Purchase[];
      const rows = await db.purchases
        .where('supplierId')
        .equals(detailSupplier.id)
        .reverse()
        .sortBy('createdAt');
      return rows.filter((p) => belongsToTenant(p, tenantId));
    },
    [detailSupplier?.id, tenantId]
  );

  const filtered = useMemo(() => {
    if (!suppliers) return [];
    const t = search.trim().toLowerCase();
    if (!t) return suppliers;
    return suppliers.filter(
      (s) =>
        s.name.toLowerCase().includes(t) ||
        s.nuit.toLowerCase().includes(t) ||
        s.phone.toLowerCase().includes(t)
    );
  }, [suppliers, search]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setAddress('');
    setNuit('');
    setContactPerson('');
    setNotes('');
    setFormOpen(true);
  };

  const openEdit = (s: Supplier) => {
    setEditing(s);
    setName(s.name);
    setPhone(s.phone);
    setAddress(s.address);
    setNuit(s.nuit);
    setContactPerson(s.contactPerson);
    setNotes(s.notes);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editing) {
        await updateSupplier(user, editing.id, {
          name,
          phone,
          address,
          nuit,
          contactPerson,
          notes,
        });
        showToast('Fornecedor actualizado.', 'success');
      } else {
        await createSupplier(user, {
          name,
          phone,
          address,
          nuit,
          contactPerson,
          notes,
        });
        showToast('Fornecedor registado.', 'success');
      }
      setFormOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar fornecedor.', 'error');
    }
  };

  const handleToggle = async (s: Supplier) => {
    try {
      await toggleSupplierActive(user, s.id, !s.active);
      showToast(
        s.active ? 'Fornecedor desactivado.' : 'Fornecedor reactivado.',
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
            placeholder="Pesquisar fornecedor por nome, telefone ou NUIT..."
            className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-300 text-sm"
          />
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
        >
          <Truck className="h-4 w-4" />
          <span>Novo Fornecedor</span>
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Sem fornecedores registados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Fornecedor</th>
                  <th className="py-3 px-4 font-semibold">Telefone / Contacto</th>
                  <th className="py-3 px-4 font-semibold">NUIT</th>
                  <th className="py-3 px-4 font-semibold text-right">Saldo a Pagar</th>
                  <th className="py-3 px-4 font-semibold">Estado</th>
                  <th className="py-3 px-4 font-semibold text-right">Acções</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-medium text-slate-900">{s.name}</td>
                    <td className="py-3 px-4 text-slate-600 text-xs">
                      {s.phone || '—'} {s.contactPerson ? `· ${s.contactPerson}` : ''}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-xs text-slate-600">
                      {s.nuit || '—'}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono-num font-semibold ${
                        s.balancePayableCents > 0 ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatMT(s.balancePayableCents)}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {s.active ? 'Activo' : 'Inactivo'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={() => setDetailSupplier(s)}
                        className="p-2 rounded-lg text-slate-600 hover:bg-slate-100"
                        title="Histórico de compras"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(s)}
                        className="p-2 rounded-lg text-emerald-700 hover:bg-emerald-50"
                        title="Editar"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggle(s)}
                        className="p-2 rounded-lg text-amber-700 hover:bg-amber-50"
                        title={s.active ? 'Desactivar' : 'Activar'}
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

      {/* Create/Edit Supplier Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Editar: ${editing.name}` : 'Novo Fornecedor'}
        size="md"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome / Empresa *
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
                Telefone
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                NUIT
              </label>
              <input
                type="text"
                value={nuit}
                onChange={(e) => setNuit(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Pessoa de Contacto
              </label>
              <input
                type="text"
                value={contactPerson}
                onChange={(e) => setContactPerson(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Endereço
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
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
              Guardar Fornecedor
            </button>
          </div>
        </form>
      </Modal>

      {/* Supplier Purchase History Modal */}
      <Modal
        open={!!detailSupplier}
        onClose={() => setDetailSupplier(null)}
        title={`Compras — ${detailSupplier?.name || ''}`}
        subtitle={`Saldo a pagar: ${formatMT(detailSupplier?.balancePayableCents || 0)}`}
        size="lg"
      >
        {!supplierPurchases || supplierPurchases.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma compra registada para este fornecedor.</p>
        ) : (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl text-xs">
            {supplierPurchases.map((p) => (
              <div key={p.id} className="p-3 flex items-center justify-between">
                <div>
                  <p className="font-semibold text-slate-900">
                    {p.purchaseNumber} · {formatDateMZ(p.date)}
                  </p>
                  <p className="text-slate-500">Estado: {p.status}</p>
                </div>
                <div className="text-right font-mono-num">
                  <p className="font-semibold text-slate-900">{formatMT(p.totalCents)}</p>
                  {p.balancePayableCents > 0 && (
                    <p className="text-amber-700">
                      Falta: {formatMT(p.balancePayableCents)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
