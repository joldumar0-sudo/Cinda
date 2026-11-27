import React, {useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {AlertTriangle, ArrowUpDown} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {adjustStock, getStockAlerts} from '../../services/stock.service';
import {StockMovementType} from '../../types/enums';
import type {StoreSettings, User} from '../../types/models';
import {formatDateMZ, formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface InventoryPageProps {
  user: User;
  settings: StoreSettings;
}

export function InventoryPage({user, settings}: InventoryPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);
  const [alertTab, setAlertTab] = useState<'low' | 'out' | 'expiry' | 'stagnant'>('low');
  const [adjustOpen, setAdjustOpen] = useState(false);

  const [productId, setProductId] = useState('');
  const [moveType, setMoveType] = useState<
    | StockMovementType.AJUSTE_POSITIVO
    | StockMovementType.AJUSTE_NEGATIVO
    | StockMovementType.DANIFICADO
    | StockMovementType.EXPIRADO
    | StockMovementType.PERDA
    | StockMovementType.DEVOLUCAO
  >(StockMovementType.AJUSTE_POSITIVO);
  const [qtyStr, setQtyStr] = useState('');
  const [reason, setReason] = useState('');

  const products = useLiveQuery(
    () =>
      db.products
        .filter((p) => p.active && belongsToTenant(p, tenantId))
        .sortBy('name'),
    [tenantId]
  );
  const alerts = useLiveQuery(
    () => getStockAlerts(settings.expiryAlertDays, tenantId),
    [settings.expiryAlertDays, tenantId]
  );
  const movements = useLiveQuery(
    async () => {
      const all = await db.stockMovements.orderBy('createdAt').reverse().toArray();
      return all.filter((m) => belongsToTenant(m, tenantId)).slice(0, 120);
    },
    [tenantId]
  );

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number.parseFloat(qtyStr.replace(',', '.'));
    if (!productId || !Number.isFinite(qty) || qty <= 0) {
      showToast('Seleccione o produto e indique uma quantidade válida.', 'error');
      return;
    }
    try {
      await adjustStock(user, {
        productId,
        type: moveType,
        quantity: qty,
        reason,
      });
      showToast('Movimento de stock registado com sucesso.', 'success');
      setAdjustOpen(false);
      setQtyStr('');
      setReason('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao ajustar stock.', 'error');
    }
  };

  const alertList =
    alertTab === 'low'
      ? alerts?.lowStock || []
      : alertTab === 'out'
        ? alerts?.outOfStock || []
        : alertTab === 'expiry'
          ? [...(alerts?.expired || []), ...(alerts?.expiringSoon || [])]
          : alerts?.stagnant || [];

  return (
    <div className="space-y-6">
      {/* Header action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Controlo de Stock por Movimentos
          </h2>
          <p className="text-xs text-slate-500">
            Prazo de alerta de validade configurado: {settings.expiryAlertDays} dias
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!productId && products?.length) setProductId(products[0].id);
            setAdjustOpen(true);
          }}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
        >
          <ArrowUpDown className="h-4 w-4" />
          <span>Registar Ajuste / Quebra</span>
        </button>
      </div>

      {/* Stock Alerts Panel */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Alertas de Mercadoria</span>
          </div>
          <div className="inline-flex p-1 bg-slate-100 rounded-xl flex-wrap gap-1">
            {[
              {id: 'low', label: `Stock Baixo (${alerts?.lowStock.length || 0})`},
              {id: 'out', label: `Esgotados (${alerts?.outOfStock.length || 0})`},
              {
                id: 'expiry',
                label: `Validade (${(alerts?.expired.length || 0) + (alerts?.expiringSoon.length || 0)})`,
              },
              {id: 'stagnant', label: `Parados (${alerts?.stagnant.length || 0})`},
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() =>
                  setAlertTab(t.id as 'low' | 'out' | 'expiry' | 'stagnant')
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  alertTab === t.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {alertList.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">
            Nenhum alerta nesta categoria neste momento.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {alertList.map((p) => (
              <div
                key={p.id}
                className="rounded-xl border border-slate-200 p-3 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">{p.name}</p>
                  <p className="text-xs text-slate-500">
                    Mín: {p.minStock} {p.unit}
                    {p.expiryDate ? ` · Val: ${formatDateMZ(p.expiryDate)}` : ''}
                  </p>
                </div>
                <span className="text-sm font-bold font-mono-num text-amber-700 shrink-0">
                  {p.quantity} {p.unit}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Movements Ledger */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Registo de Movimentos de Stock
          </h3>
          <span className="text-xs text-slate-500">Últimos 120 movimentos</span>
        </div>
        {!movements || movements.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum movimento de stock registado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Data / Hora</th>
                  <th className="py-3 px-4 font-semibold">Produto</th>
                  <th className="py-3 px-4 font-semibold">Tipo</th>
                  <th className="py-3 px-4 font-semibold text-right">Anterior</th>
                  <th className="py-3 px-4 font-semibold text-right">Variação</th>
                  <th className="py-3 px-4 font-semibold text-right">Posterior</th>
                  <th className="py-3 px-4 font-semibold">Motivo</th>
                  <th className="py-3 px-4 font-semibold">Utilizador</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 tabular-nums text-slate-600">
                      {formatDateTimeMZ(m.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {m.productName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">{m.type}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num text-slate-500">
                      {m.previousStock}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono-num font-semibold ${
                        m.quantityDelta >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-slate-900">
                      {m.newStock}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{m.reason}</td>
                    <td className="py-2.5 px-4 text-slate-600">{m.userName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Adjust Modal */}
      <Modal
        open={adjustOpen}
        onClose={() => setAdjustOpen(false)}
        title="Ajustar Stock"
        subtitle="Todo o ajuste gera um registo auditável de movimento"
        size="md"
      >
        <form onSubmit={handleAdjustSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Produto *
            </label>
            <select
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              required
            >
              {(products || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (Actual: {p.quantity} {p.unit})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Tipo de Movimento *
            </label>
            <select
              value={moveType}
              onChange={(e) => setMoveType(e.target.value as typeof moveType)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={StockMovementType.AJUSTE_POSITIVO}>
                Ajuste Positivo (+)
              </option>
              <option value={StockMovementType.DEVOLUCAO}>
                Devolução de Cliente (+)
              </option>
              <option value={StockMovementType.AJUSTE_NEGATIVO}>
                Ajuste Negativo (-)
              </option>
              <option value={StockMovementType.DANIFICADO}>
                Produto Danificado (-)
              </option>
              <option value={StockMovementType.EXPIRADO}>
                Produto Expirado (-)
              </option>
              <option value={StockMovementType.PERDA}>Perda / Extravio (-)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Quantidade *
            </label>
            <input
              type="number"
              step="any"
              min="0.01"
              value={qtyStr}
              onChange={(e) => setQtyStr(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Motivo / Observação *
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex.: Embalagem rasgada na contagem semanal"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAdjustOpen(false)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
            >
              Confirmar Movimento
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
