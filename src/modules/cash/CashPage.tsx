import React, {useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {ArrowDownCircle, ArrowUpCircle, Lock, Unlock} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {
  addCashMovement,
  closeCashSession,
  computeCashSessionSummary,
  openCashSession,
} from '../../services/cash.service';
import {CashMovementType, CashSessionStatus, UserRole} from '../../types/enums';
import type {User} from '../../types/models';
import {formatMT, mtToCents} from '../../utils/currency';
import {formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface CashPageProps {
  user: User;
}

export function CashPage({user}: CashPageProps) {
  const {showToast} = useToast();
  const isOwner = user.role === UserRole.PROPRIETARIA;
  const tenantId = resolveTenantId(user);

  const openSession = useLiveQuery(
    async () => {
      const openList = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .toArray();
      return openList.find((s) => belongsToTenant(s, tenantId));
    },
    [tenantId]
  );
  const openSummary = useLiveQuery(
    () =>
      openSession
        ? computeCashSessionSummary(openSession.id, tenantId)
        : Promise.resolve(null),
    [openSession?.id, tenantId]
  );
  const closedSessions = useLiveQuery(
    async () => {
      const all = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.FECHADO)
        .reverse()
        .sortBy('closedAt');
      return all.filter((s) => belongsToTenant(s, tenantId));
    },
    [tenantId]
  );

  // Open Cash Modal
  const [openModal, setOpenModal] = useState(false);
  const [openingFloatStr, setOpeningFloatStr] = useState('0');
  const [openingNotes, setOpeningNotes] = useState('');

  // Movement Modal
  const [moveModal, setMoveModal] = useState(false);
  const [moveType, setMoveType] = useState<
    | CashMovementType.REFORCO
    | CashMovementType.ENTRADA_EXTRAORDINARIA
    | CashMovementType.RETIRADA
    | CashMovementType.AJUSTE
  >(CashMovementType.REFORCO);
  const [moveDirection, setMoveDirection] = useState<'IN' | 'OUT'>('IN');
  const [moveAmountStr, setMoveAmountStr] = useState('');
  const [moveDesc, setMoveDesc] = useState('');

  // Close Cash Modal
  const [closeModal, setCloseModal] = useState(false);
  const [countedStr, setCountedStr] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  const handleOpenCash = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await openCashSession(user, {
        openingFloatCents: mtToCents(openingFloatStr || '0'),
        openingNotes,
      });
      showToast('Caixa aberto com sucesso!', 'success');
      setOpenModal(false);
      setOpeningFloatStr('0');
      setOpeningNotes('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao abrir caixa.', 'error');
    }
  };

  const handleAddMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openSession) return;
    try {
      await addCashMovement(user, {
        cashSessionId: openSession.id,
        type: moveType,
        direction: moveType === CashMovementType.AJUSTE ? moveDirection : undefined,
        category: moveType,
        description: moveDesc,
        amountCents: mtToCents(moveAmountStr),
      });
      showToast('Movimento de caixa registado.', 'success');
      setMoveModal(false);
      setMoveAmountStr('');
      setMoveDesc('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar movimento.', 'error');
    }
  };

  const handleCloseCash = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openSession) return;
    try {
      await closeCashSession(user, {
        cashSessionId: openSession.id,
        countedClosingCents: mtToCents(countedStr),
        closingNotes,
      });
      showToast('Caixa fechado e registado no histórico.', 'success');
      setCloseModal(false);
      setCountedStr('');
      setClosingNotes('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao fechar caixa.', 'error');
    }
  };

  const countedPreviewCents = mtToCents(countedStr || '0');
  const expectedPreviewCents = openSummary?.expectedClosingCents ?? 0;
  const diffPreviewCents = countedPreviewCents - expectedPreviewCents;

  return (
    <div className="space-y-6">
      {/* Current Session Card */}
      {!openSession ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Nenhum Caixa Aberto
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              Registe o fundo inicial em dinheiro para iniciar as operações do dia.
            </p>
          </div>
          {(isOwner || user.permissions.canOpenCash) && (
            <button
              type="button"
              onClick={() => setOpenModal(true)}
              className="min-h-[46px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 shrink-0"
            >
              <Unlock className="h-4 w-4" />
              <span>Abrir Caixa</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <p className="text-xs font-semibold text-emerald-700">
                  Caixa Aberto · {formatDateTimeMZ(openSession.openedAt)}
                </p>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  Aberto por {openSession.openedByUserName}
                </h2>
              </div>
              <div className="flex flex-wrap gap-2">
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => setMoveModal(true)}
                    className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Reforço / Retirada
                  </button>
                )}
                {(isOwner || user.permissions.canOpenCash) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCountedStr(
                        ((openSummary?.expectedClosingCents || 0) / 100).toFixed(2)
                      );
                      setCloseModal(true);
                    }}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 flex items-center gap-2"
                  >
                    <Lock className="h-4 w-4" />
                    <span>Fechar Caixa</span>
                  </button>
                )}
              </div>
            </div>

            {openSummary && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-4">
                <div>
                  <p className="text-xs text-slate-500">Fundo Inicial</p>
                  <p className="text-lg font-bold text-slate-900 font-mono-num">
                    {formatMT(openSummary.openingFloatCents)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Entradas em Dinheiro</p>
                  <p className="text-lg font-bold text-emerald-700 font-mono-num">
                    +{formatMT(openSummary.totalInCents)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Saídas / Despesas</p>
                  <p className="text-lg font-bold text-red-600 font-mono-num">
                    -{formatMT(openSummary.totalOutCents)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Saldo Esperado</p>
                  <p className="text-xl font-bold text-slate-900 font-mono-num">
                    {formatMT(openSummary.expectedClosingCents)}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Current Session Movements */}
          {openSummary && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  Movimentos do Caixa Actual
                </h3>
              </div>
              {openSummary.movements.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">
                  Sem movimentos registados nesta sessão ainda.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {openSummary.movements.map((m) => (
                    <div
                      key={m.id}
                      className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {m.direction === 'IN' ? (
                          <ArrowUpCircle className="h-4 w-4 text-emerald-700 shrink-0" />
                        ) : (
                          <ArrowDownCircle className="h-4 w-4 text-red-600 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">
                            {m.description}
                          </p>
                          <p className="text-xs text-slate-500">
                            {m.category} · {formatDateTimeMZ(m.createdAt)} · {m.userName}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`font-mono-num font-semibold shrink-0 ${
                          m.direction === 'IN' ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {m.direction === 'IN' ? '+' : '-'}
                        {formatMT(m.amountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Closed Cash History */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Histórico de Fechos de Caixa
          </h3>
        </div>
        {!closedSessions || closedSessions.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 text-center">
            Ainda não existem fechos de caixa concluídos.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Abertura</th>
                  <th className="py-3 px-4 font-semibold">Fecho</th>
                  <th className="py-3 px-4 font-semibold">Responsável</th>
                  <th className="py-3 px-4 font-semibold text-right">Fundo Inicial</th>
                  <th className="py-3 px-4 font-semibold text-right">Esperado</th>
                  <th className="py-3 px-4 font-semibold text-right">Contado</th>
                  <th className="py-3 px-4 font-semibold text-right">Diferença</th>
                  <th className="py-3 px-4 font-semibold">Observação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {closedSessions.map((cs) => (
                  <tr key={cs.id}>
                    <td className="py-2.5 px-4 tabular-nums">
                      {formatDateTimeMZ(cs.openedAt)}
                    </td>
                    <td className="py-2.5 px-4 tabular-nums">
                      {cs.closedAt ? formatDateTimeMZ(cs.closedAt) : '—'}
                    </td>
                    <td className="py-2.5 px-4">{cs.closedByUserName || cs.openedByUserName}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num">
                      {formatMT(cs.openingFloatCents)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num">
                      {formatMT(cs.expectedClosingCents || 0)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-semibold">
                      {formatMT(cs.countedClosingCents || 0)}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono-num font-semibold ${
                        (cs.differenceCents || 0) === 0
                          ? 'text-emerald-700'
                          : 'text-red-600'
                      }`}
                    >
                      {formatMT(cs.differenceCents || 0)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {cs.closingNotes || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Open Cash Modal */}
      <Modal
        open={openModal}
        onClose={() => setOpenModal(false)}
        title="Abrir Caixa Diário"
        size="sm"
      >
        <form onSubmit={handleOpenCash} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Fundo Inicial em Dinheiro (MT)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={openingFloatStr}
              onChange={(e) => setOpeningFloatStr(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-base font-mono-num"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Observação (Opcional)
            </label>
            <input
              type="text"
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
              placeholder="Ex.: Troco em notas de 20 e 50 MT"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Confirmar Abertura de Caixa
          </button>
        </form>
      </Modal>

      {/* Cash Movement Modal */}
      <Modal
        open={moveModal}
        onClose={() => setMoveModal(false)}
        title="Registar Movimento de Caixa"
        size="sm"
      >
        <form onSubmit={handleAddMovement} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Tipo de Movimento
            </label>
            <select
              value={moveType}
              onChange={(e) => setMoveType(e.target.value as typeof moveType)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
            >
              <option value={CashMovementType.REFORCO}>Reforço de Caixa (+)</option>
              <option value={CashMovementType.ENTRADA_EXTRAORDINARIA}>
                Entrada Extraordinária (+)
              </option>
              <option value={CashMovementType.RETIRADA}>Retirada / Sangria (-)</option>
              <option value={CashMovementType.AJUSTE}>Ajuste Autorizado</option>
            </select>
          </div>

          {moveType === CashMovementType.AJUSTE && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMoveDirection('IN')}
                className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                  moveDirection === 'IN'
                    ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                Entrada (+)
              </button>
              <button
                type="button"
                onClick={() => setMoveDirection('OUT')}
                className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                  moveDirection === 'OUT'
                    ? 'border-red-600 bg-red-50 text-red-700'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                Saída (-)
              </button>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Valor (MT) *
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={moveAmountStr}
              onChange={(e) => setMoveAmountStr(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Descrição *
            </label>
            <input
              type="text"
              value={moveDesc}
              onChange={(e) => setMoveDesc(e.target.value)}
              placeholder="Ex.: Depósito bancário / Reforço para trocos"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              required
            />
          </div>

          <button
            type="submit"
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Registar Movimento
          </button>
        </form>
      </Modal>

      {/* Close Cash Modal */}
      <Modal
        open={closeModal}
        onClose={() => setCloseModal(false)}
        title="Fecho de Caixa"
        subtitle="Confirme o dinheiro físico contado na gaveta"
        size="md"
      >
        {openSummary && (
          <form onSubmit={handleCloseCash} className="space-y-4">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-600">Fundo Inicial:</span>
                <span className="font-mono-num">{formatMT(openSummary.openingFloatCents)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Vendas em Dinheiro:</span>
                <span className="font-mono-num">{formatMT(openSummary.cashSalesCents)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Outras Entradas / Fiado em Dinheiro:</span>
                <span className="font-mono-num">
                  {formatMT(
                    openSummary.extraEntriesCents +
                      openSummary.reinforcementsCents +
                      openSummary.debtPaymentsCashCents
                  )}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Despesas / Retiradas em Dinheiro:</span>
                <span className="font-mono-num text-red-600">
                  -{formatMT(openSummary.totalOutCents)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 font-bold text-base">
                <span>Saldo Esperado:</span>
                <span className="font-mono-num">
                  {formatMT(openSummary.expectedClosingCents)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Saldo Contado na Gaveta (MT) *
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={countedStr}
                onChange={(e) => setCountedStr(e.target.value)}
                className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 text-base font-bold font-mono-num"
                required
              />
            </div>

            <div
              className={`rounded-xl px-4 py-3 flex justify-between items-center text-sm font-semibold border ${
                diffPreviewCents === 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span>Diferença (Contado - Esperado):</span>
              <span className="font-mono-num text-base">
                {formatMT(diffPreviewCents)}
              </span>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Observação {diffPreviewCents !== 0 ? '(Obrigatória por haver diferença) *' : '(Opcional)'}
              </label>
              <input
                type="text"
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                placeholder="Justifique qualquer sobra ou falta no caixa"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
                required={diffPreviewCents !== 0}
              />
            </div>

            <button
              type="submit"
              className="w-full min-h-[48px] rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
            >
              Concluir Fecho de Caixa
            </button>
          </form>
        )}
      </Modal>
    </div>
  );
}
