import {db} from '../database/db';
import {
  CashMovementType,
  CashSessionStatus,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {CashMovement, CashSession, User} from '../types/models';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';
import {createLocalBackupSnapshot} from './backup.service';

export async function getOpenCashSession(
  tenantId = resolveTenantId()
): Promise<CashSession | undefined> {
  return db.cashSessions
    .where('status')
    .equals(CashSessionStatus.ABERTO)
    .filter((cs) => belongsToTenant(cs, tenantId))
    .first();
}

export interface CashSessionSummary {
  session: CashSession;
  openingFloatCents: number;
  cashSalesCents: number;
  extraEntriesCents: number;
  reinforcementsCents: number;
  debtPaymentsCashCents: number;
  expensesCashCents: number;
  withdrawalsCents: number;
  purchasePaymentsCashCents: number;
  totalInCents: number;
  totalOutCents: number;
  expectedClosingCents: number;
  movements: CashMovement[];
}

export async function computeCashSessionSummary(
  sessionId: string,
  expectedTenantId?: string
): Promise<CashSessionSummary> {
  const session = await db.cashSessions.get(sessionId);
  if (!session) throw new Error('Sessão de caixa não encontrada.');
  if (expectedTenantId && !belongsToTenant(session, expectedTenantId)) {
    throw new Error('Sessão de caixa não pertence a esta empresa.');
  }

  const tenantId = expectedTenantId || resolveTenantId(session);
  const allMovements = await db.cashMovements
    .where('cashSessionId')
    .equals(sessionId)
    .sortBy('createdAt');
  const movements = allMovements.filter((m) => belongsToTenant(m, tenantId));

  let cashSalesCents = 0;
  let extraEntriesCents = 0;
  let reinforcementsCents = 0;
  let debtPaymentsCashCents = 0;
  let expensesCashCents = 0;
  let withdrawalsCents = 0;
  let purchasePaymentsCashCents = 0;
  let totalInCents = 0;
  let totalOutCents = 0;

  for (const m of movements) {
    if (m.direction === 'IN') {
      totalInCents += m.amountCents;
    } else {
      totalOutCents += m.amountCents;
    }

    switch (m.type) {
      case CashMovementType.VENDA_DINHEIRO:
        cashSalesCents += m.amountCents;
        break;
      case CashMovementType.ENTRADA_EXTRAORDINARIA:
        extraEntriesCents += m.amountCents;
        break;
      case CashMovementType.REFORCO:
        reinforcementsCents += m.amountCents;
        break;
      case CashMovementType.PAGAMENTO_DIVIDA:
        debtPaymentsCashCents += m.amountCents;
        break;
      case CashMovementType.DESPESA:
        expensesCashCents += m.amountCents;
        break;
      case CashMovementType.RETIRADA:
        withdrawalsCents += m.amountCents;
        break;
      case CashMovementType.PAGAMENTO_COMPRA:
        purchasePaymentsCashCents += m.amountCents;
        break;
      case CashMovementType.AJUSTE:
        if (m.direction === 'IN') extraEntriesCents += m.amountCents;
        else withdrawalsCents += m.amountCents;
        break;
    }
  }

  const expectedClosingCents = session.openingFloatCents + totalInCents - totalOutCents;

  return {
    session,
    openingFloatCents: session.openingFloatCents,
    cashSalesCents,
    extraEntriesCents,
    reinforcementsCents,
    debtPaymentsCashCents,
    expensesCashCents,
    withdrawalsCents,
    purchasePaymentsCashCents,
    totalInCents,
    totalOutCents,
    expectedClosingCents,
    movements,
  };
}

export async function openCashSession(
  actor: User,
  payload: {
    openingFloatCents: number;
    openingNotes?: string;
  }
): Promise<CashSession> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canOpenCash) {
    throw new Error('Sem permissão para abrir o caixa.');
  }
  if (payload.openingFloatCents < 0) {
    throw new Error('O fundo inicial não pode ser negativo.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let createdSession!: CashSession;

  await db.transaction('rw', [db.cashSessions, db.auditLogs], async () => {
    const existingOpen = await db.cashSessions
      .where('status')
      .equals(CashSessionStatus.ABERTO)
      .filter((cs) => belongsToTenant(cs, tenantId))
      .first();

    if (existingOpen) {
      throw new Error(
        `Já existe um caixa aberto por ${existingOpen.openedByUserName}. Feche o caixa actual antes de abrir outro.`
      );
    }

    createdSession = {
      id: generateUUID(),
      tenantId,
      openedAt: now,
      openedByUserId: actor.id,
      openedByUserName: actor.name,
      openingFloatCents: Math.round(payload.openingFloatCents),
      openingNotes: (payload.openingNotes || '').trim(),
      status: CashSessionStatus.ABERTO,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };

    await db.cashSessions.add(createdSession);
    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'ABERTURA_CAIXA',
      entity: 'CashSession',
      entityId: createdSession.id,
      description: `Caixa aberto com fundo inicial de ${(createdSession.openingFloatCents / 100).toFixed(2)} MT.`,
    });
  });

  return createdSession;
}

export async function addCashMovement(
  actor: User,
  payload: {
    cashSessionId: string;
    type:
      | CashMovementType.ENTRADA_EXTRAORDINARIA
      | CashMovementType.REFORCO
      | CashMovementType.RETIRADA
      | CashMovementType.AJUSTE;
    direction?: 'IN' | 'OUT';
    category: string;
    description: string;
    amountCents: number;
  }
): Promise<CashMovement> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode registar reforços, retiradas ou ajustes de caixa.');
  }
  if (payload.amountCents <= 0) {
    throw new Error('O valor do movimento deve ser superior a zero.');
  }
  if (!payload.description.trim()) {
    throw new Error('Indique uma descrição para o movimento de caixa.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const direction: 'IN' | 'OUT' =
    payload.type === CashMovementType.RETIRADA
      ? 'OUT'
      : payload.type === CashMovementType.AJUSTE
        ? payload.direction || 'OUT'
        : 'IN';

  let movement!: CashMovement;

  await db.transaction('rw', [db.cashSessions, db.cashMovements, db.auditLogs], async () => {
    const session = await db.cashSessions.get(payload.cashSessionId);
    if (!session || !belongsToTenant(session, tenantId) || session.status !== CashSessionStatus.ABERTO) {
      throw new Error('O caixa seleccionado não está aberto.');
    }

    movement = {
      id: generateUUID(),
      tenantId,
      cashSessionId: session.id,
      type: payload.type,
      category: payload.category.trim() || payload.type,
      description: payload.description.trim(),
      amountCents: Math.round(payload.amountCents),
      direction,
      userId: actor.id,
      userName: actor.name,
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };

    await db.cashMovements.add(movement);
    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'MOVIMENTO_CAIXA',
      entity: 'CashMovement',
      entityId: movement.id,
      description: `${payload.type} (${direction}): ${(movement.amountCents / 100).toFixed(2)} MT — ${movement.description}`,
    });
  });

  return movement;
}

export async function closeCashSession(
  actor: User,
  payload: {
    cashSessionId: string;
    countedClosingCents: number;
    closingNotes?: string;
  }
): Promise<CashSession> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canOpenCash) {
    throw new Error('Sem permissão para fechar o caixa.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let updated!: CashSession;

  await db.transaction('rw', [db.cashSessions, db.cashMovements, db.auditLogs], async () => {
    const summary = await computeCashSessionSummary(payload.cashSessionId, tenantId);
    if (summary.session.status !== CashSessionStatus.ABERTO) {
      throw new Error('Este caixa já foi fechado anteriormente.');
    }

    const counted = Math.round(payload.countedClosingCents);
    if (counted < 0) {
      throw new Error('O saldo contado não pode ser negativo.');
    }

    const difference = counted - summary.expectedClosingCents;
    const notes = (payload.closingNotes || '').trim();
    if (difference !== 0 && !notes) {
      throw new Error(
        'Existe diferença entre o valor esperado e o contado. Adicione uma observação explicativa obrigatória.'
      );
    }

    updated = {
      ...summary.session,
      status: CashSessionStatus.FECHADO,
      closedAt: now,
      closedByUserId: actor.id,
      closedByUserName: actor.name,
      expectedClosingCents: summary.expectedClosingCents,
      countedClosingCents: counted,
      differenceCents: difference,
      closingNotes: notes,
      updatedAt: now,
    };

    await db.cashSessions.put(updated);
    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'FECHO_CAIXA',
      entity: 'CashSession',
      entityId: updated.id,
      description: `Caixa fechado. Esperado: ${(summary.expectedClosingCents / 100).toFixed(2)} MT, Contado: ${(counted / 100).toFixed(2)} MT, Diferença: ${(difference / 100).toFixed(2)} MT.`,
    });
  });

  // Critical operational milestone: create automatic local backup on cash close
  await createLocalBackupSnapshot('FECHO_CAIXA', actor, tenantId);

  return updated;
}
