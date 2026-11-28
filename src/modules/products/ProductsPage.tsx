import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {
  FileUp,
  History,
  PackagePlus,
  Pencil,
  Power,
  Search,
  Star,
} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {
  createProduct,
  importProductsFromCsv,
  toggleProductActive,
  updateProduct,
} from '../../services/stock.service';
import {ProductUnit, UserRole} from '../../types/enums';
import type {Product, StoreSettings, User} from '../../types/models';
import {centsToMt, formatMT, mtToCents} from '../../utils/currency';
import {parseCsvText, downloadCsv} from '../../utils/csv';
import {daysUntil, formatDateMZ, formatDateTimeMZ} from '../../utils/dates';
import {generateInternalProductCode} from '../../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface ProductsPageProps {
  user: User;
  settings: StoreSettings;
}

export function ProductsPage({user, settings}: ProductsPageProps) {
  const {showToast} = useToast();
  const isOwner = user.role === UserRole.PROPRIETARIA || Boolean(user.permissions.canManageProducts);
  const tenantId = resolveTenantId(user);

  const products = useLiveQuery(
    () =>
      db.products
        .filter((p) => belongsToTenant(p, tenantId))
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
  const suppliers = useLiveQuery(
    () =>
      db.suppliers
        .filter((s) => s.active && belongsToTenant(s, tenantId))
        .sortBy('name'),
    [tenantId]
  );

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'LOW' | 'OUT' | 'EXPIRY' | 'INACTIVE'>('ALL');

  // Create / Edit Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [internalCode, setInternalCode] = useState('');
  const [barcode, setBarcode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [unit, setUnit] = useState<ProductUnit>(ProductUnit.UNIDADE);
  const [costMt, setCostMt] = useState('');
  const [saleMt, setSaleMt] = useState('');
  const [quantity, setQuantity] = useState('0');
  const [minStock, setMinStock] = useState('5');
  const [maxStock, setMaxStock] = useState('');
  const [location, setLocation] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [favorite, setFavorite] = useState(false);

  // History Modal
  const [historyProduct, setHistoryProduct] = useState<Product | null>(null);
  const productHistory = useLiveQuery(
    async () => {
      if (!historyProduct) return [] as import('../../types/models').StockMovement[];
      const rows = await db.stockMovements
        .where('productId')
        .equals(historyProduct.id)
        .reverse()
        .sortBy('createdAt');
      return rows.filter((m) => belongsToTenant(m, tenantId));
    },
    [historyProduct?.id, tenantId]
  );

  // CSV Import Modal
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('');

  const filtered = useMemo(() => {
    if (!products) return [];
    const term = search.trim().toLowerCase();
    return products.filter((p) => {
      if (stockFilter === 'INACTIVE') {
        if (p.active) return false;
      } else {
        if (!p.active) return false;
      }
      if (categoryFilter !== 'ALL' && p.categoryId !== categoryFilter) return false;
      if (stockFilter === 'LOW' && !(p.quantity > 0 && p.quantity <= p.minStock)) {
        return false;
      }
      if (stockFilter === 'OUT' && p.quantity > 0) return false;
      if (stockFilter === 'EXPIRY') {
        const d = daysUntil(p.expiryDate);
        if (d === null || d > settings.expiryAlertDays) return false;
      }
      if (!term) return true;
      return (
        p.name.toLowerCase().includes(term) ||
        p.internalCode.toLowerCase().includes(term) ||
        p.barcode.toLowerCase().includes(term)
      );
    });
  }, [products, search, categoryFilter, stockFilter, settings.expiryAlertDays]);

  const openCreateModal = () => {
    setEditing(null);
    setName('');
    setInternalCode(generateInternalProductCode((products?.length || 0) + 1));
    setBarcode('');
    setCategoryId(categories?.[0]?.id || '');
    setDescription('');
    setUnit(ProductUnit.UNIDADE);
    setCostMt('');
    setSaleMt('');
    setQuantity('0');
    setMinStock('5');
    setMaxStock('');
    setLocation('');
    setSupplierId('');
    setExpiryDate('');
    setFavorite(false);
    setFormOpen(true);
  };

  const openEditModal = (p: Product) => {
    setEditing(p);
    setName(p.name);
    setInternalCode(p.internalCode);
    setBarcode(p.barcode);
    setCategoryId(p.categoryId);
    setDescription(p.description);
    setUnit(p.unit);
    setCostMt(centsToMt(p.costPriceCents).toFixed(2));
    setSaleMt(centsToMt(p.salePriceCents).toFixed(2));
    setQuantity(String(p.quantity));
    setMinStock(String(p.minStock));
    setMaxStock(p.maxStock ? String(p.maxStock) : '');
    setLocation(p.location);
    setSupplierId(p.supplierId || '');
    setExpiryDate(p.expiryDate || '');
    setFavorite(p.favorite);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const costCents = mtToCents(costMt || '0');
      const saleCents = mtToCents(saleMt);
      if (saleCents <= 0) {
        showToast('Informe um preço de venda válido.', 'error');
        return;
      }
      const parsedMin = Number.parseFloat(minStock.replace(',', '.')) || 0;
      const parsedMax = maxStock.trim()
        ? Number.parseFloat(maxStock.replace(',', '.'))
        : null;

      if (editing) {
        await updateProduct(user, editing.id, {
          name,
          internalCode,
          barcode,
          categoryId,
          description,
          unit,
          costPriceCents: costCents,
          salePriceCents: saleCents,
          minStock: parsedMin,
          maxStock: parsedMax,
          location,
          supplierId: supplierId || null,
          expiryDate: expiryDate || null,
          favorite,
        });
        showToast('Produto actualizado com sucesso.', 'success');
      } else {
        const parsedQty = Number.parseFloat(quantity.replace(',', '.')) || 0;
        await createProduct(user, {
          name,
          internalCode,
          barcode,
          categoryId,
          description,
          unit,
          costPriceCents: costCents,
          salePriceCents: saleCents,
          quantity: parsedQty,
          minStock: parsedMin,
          maxStock: parsedMax,
          location,
          supplierId: supplierId || null,
          expiryDate: expiryDate || null,
          favorite,
        });
        showToast('Produto criado com sucesso.', 'success');
      }
      setFormOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar produto.', 'error');
    }
  };

  const handleToggleActive = async (p: Product) => {
    try {
      await toggleProductActive(user, p.id, !p.active);
      showToast(
        p.active ? `Produto "${p.name}" desactivado.` : `Produto "${p.name}" reactivado.`,
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao alterar estado.', 'error');
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
    };
    reader.readAsText(file, 'UTF-8');
  };

  const handleImportCsv = async () => {
    const rows = parseCsvText(csvText);
    if (rows.length === 0) {
      showToast('O CSV está vazio ou sem cabeçalho válido.', 'error');
      return;
    }
    try {
      const res = await importProductsFromCsv(user, rows);
      showToast(
        `Importação concluída: ${res.imported} produtos adicionados (${res.skipped} ignorados).`,
        'success'
      );
      setCsvText('');
      setCsvOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao importar CSV.', 'error');
    }
  };

  const downloadCsvTemplate = () => {
    downloadCsv(
      'modelo_produtos_mercearia.csv',
      [
        'nome',
        'codigo',
        'codigo_barras',
        'categoria',
        'unidade',
        'preco_compra',
        'preco_venda',
        'quantidade',
        'stock_minimo',
        'validade',
      ],
      [
        [
          'Feijão Nhemba 1 kg',
          'PRD-0101',
          '6001001000999',
          'Cereais e Grãos',
          'Kg',
          '80.00',
          '105.00',
          '25',
          '5',
          '',
        ],
      ]
    );
  };

  return (
    <div className="space-y-4">
      {/* Header & Filters */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar produto, código interno ou código de barras..."
              className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          {isOwner && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCsvOpen(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2"
              >
                <FileUp className="h-4 w-4" />
                <span>Importar CSV</span>
              </button>
              <button
                type="button"
                onClick={openCreateModal}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center gap-2"
              >
                <PackagePlus className="h-4 w-4" />
                <span>Novo Produto</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700"
          >
            <option value="ALL">Todas as categorias</option>
            {(categories || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="inline-flex p-1 rounded-xl bg-slate-100 flex-wrap gap-1">
            {[
              {id: 'ALL', label: 'Activos'},
              {id: 'LOW', label: 'Stock Baixo'},
              {id: 'OUT', label: 'Esgotados'},
              {id: 'EXPIRY', label: 'Validade'},
              ...(isOwner ? [{id: 'INACTIVE', label: 'Inactivos'}] : []),
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() =>
                  setStockFilter(
                    tab.id as 'ALL' | 'LOW' | 'OUT' | 'EXPIRY' | 'INACTIVE'
                  )
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  stockFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Product Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum produto corresponde aos filtros seleccionados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Produto</th>
                  <th className="py-3 px-4 font-semibold">Categoria</th>
                  {isOwner && (
                    <th className="py-3 px-4 font-semibold text-right">Compra</th>
                  )}
                  <th className="py-3 px-4 font-semibold text-right">Venda</th>
                  <th className="py-3 px-4 font-semibold text-right">Stock</th>
                  <th className="py-3 px-4 font-semibold">Validade</th>
                  {isOwner && (
                    <th className="py-3 px-4 font-semibold text-right">Acções</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((p) => {
                  const expDays = daysUntil(p.expiryDate);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          {p.favorite && (
                            <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400 shrink-0" />
                          )}
                          <span>{p.name}</span>
                        </div>
                        <div className="text-xs text-slate-500 font-mono-num">
                          {p.internalCode}
                          {p.barcode ? ` · ${p.barcode}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">{p.categoryName}</td>
                      {isOwner && (
                        <td className="py-3 px-4 text-right font-mono-num text-slate-600">
                          {formatMT(p.costPriceCents)}
                        </td>
                      )}
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900">
                        {formatMT(p.salePriceCents)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num">
                        <span
                          className={`font-semibold ${
                            p.quantity <= 0
                              ? 'text-red-600'
                              : p.quantity <= p.minStock
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {p.quantity} {p.unit}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs tabular-nums">
                        {p.expiryDate ? (
                          <span
                            className={
                              expDays !== null && expDays < 0
                                ? 'text-red-600 font-semibold'
                                : expDays !== null && expDays <= settings.expiryAlertDays
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-slate-600'
                            }
                          >
                            {formatDateMZ(p.expiryDate)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      {isOwner && (
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            onClick={() => setHistoryProduct(p)}
                            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100"
                            title="Histórico de movimentos"
                          >
                            <History className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(p)}
                            className="p-2 rounded-lg text-emerald-700 hover:bg-emerald-50"
                            title="Editar produto"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleActive(p)}
                            className={`p-2 rounded-lg ${
                              p.active
                                ? 'text-amber-700 hover:bg-amber-50'
                                : 'text-emerald-700 hover:bg-emerald-50'
                            }`}
                            title={p.active ? 'Desactivar produto' : 'Reactivar produto'}
                          >
                            <Power className="h-4 w-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Editar: ${editing.name}` : 'Novo Produto'}
        size="lg"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nome do Produto *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Código Interno *
              </label>
              <input
                type="text"
                value={internalCode}
                onChange={(e) => setInternalCode(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Código de Barras
              </label>
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Categoria *
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                required
              >
                {(categories || []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Unidade *
              </label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as ProductUnit)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                {Object.values(ProductUnit).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preço de Compra (MT)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={costMt}
                onChange={(e) => setCostMt(e.target.value)}
                placeholder="0,00"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preço de Venda (MT) *
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={saleMt}
                onChange={(e) => setSaleMt(e.target.value)}
                placeholder="0,00"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
                required
              />
            </div>

            {!editing && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Stock Inicial
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Stock Mínimo (Alerta)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={minStock}
                onChange={(e) => setMinStock(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Stock Máximo (Opcional)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={maxStock}
                onChange={(e) => setMaxStock(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Data de Validade (Opcional)
              </label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Fornecedor Principal
              </label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="">Nenhum seleccionado</option>
                {(suppliers || []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Localização / Prateleira
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Ex.: Corredor A, Prateleira 2"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={favorite}
                  onChange={(e) => setFavorite(e.target.checked)}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>Marcar como produto favorito (acesso rápido nas vendas)</span>
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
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
              Guardar Produto
            </button>
          </div>
        </form>
      </Modal>

      {/* Product Movement History Modal */}
      <Modal
        open={!!historyProduct}
        onClose={() => setHistoryProduct(null)}
        title={`Histórico de Stock — ${historyProduct?.name || ''}`}
        size="lg"
      >
        {!productHistory || productHistory.length === 0 ? (
          <p className="text-sm text-slate-500">Sem movimentos registados.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Data</th>
                  <th className="py-2.5 px-3">Tipo</th>
                  <th className="py-2.5 px-3 text-right">Variação</th>
                  <th className="py-2.5 px-3 text-right">Saldo</th>
                  <th className="py-2.5 px-3">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {productHistory.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 px-3 tabular-nums">{formatDateTimeMZ(m.createdAt)}</td>
                    <td className="py-2 px-3 font-medium">{m.type}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono-num font-semibold ${
                        m.quantityDelta >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                    </td>
                    <td className="py-2 px-3 text-right font-mono-num">{m.newStock}</td>
                    <td className="py-2 px-3 text-slate-600">{m.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* CSV Import Modal */}
      <Modal
        open={csvOpen}
        onClose={() => setCsvOpen(false)}
        title="Importar Produtos por CSV"
        subtitle="Importe vários produtos de uma só vez offline"
        size="md"
      >
        <div className="space-y-4">
          <button
            type="button"
            onClick={downloadCsvTemplate}
            className="text-xs font-semibold text-emerald-700 hover:underline"
          >
            Descarregar ficheiro CSV modelo
          </button>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Seleccionar ficheiro .csv
            </label>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleCsvFileUpload}
              className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-emerald-50 file:text-emerald-800 file:font-semibold"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Ou cole o conteúdo CSV abaixo
            </label>
            <textarea
              rows={6}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="nome;codigo;categoria;unidade;preco_compra;preco_venda;quantidade;stock_minimo"
              className="w-full p-3 rounded-xl border border-slate-300 text-xs font-mono-num"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCsvOpen(false)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleImportCsv}
              className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
            >
              Importar Agora
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
