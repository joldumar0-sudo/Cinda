import {db} from '../database/db';
import {
  CashMovementType,
  CashSessionStatus,
  ExpenseCategory,
  PaymentMethod,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {Expense, User} from '../types/models';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';

export interface CreateExpenseInput {
  description: string;
  category: ExpenseCategory;
  amountCents: number;
  date: string; // YYYY-MM-DD
  paymentMethod: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
  deductFromOpenCash: boolean;
  receiptRef?: string;
}

export async function createExpense(
  actor: User,
  input: CreateExpenseInput
): Promise<Expense> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageExpenses) {
    throw new Error('Sem permissão para registar despesas.');
  }
  if (input.amountCents <= 0) {
    throw new Error('O valor da despesa deve ser superior a zero.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let created!: Expense;

  await db.transaction('rw', [db.expenses, db.cashSessions, db.cashMovements, db.auditLogs], async () => {
    let cashSessionId: string | null = null;
    if (input.paymentMethod === PaymentMethod.DINHEIRO && input.deductFromOpenCash) {
      const openCash = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .filter((cs) => belongsToTenant(cs, tenantId))
        .first();
      if (!openCash) {
        throw new Error(
          'Não existe caixa aberto para descontar a despesa em dinheiro. Abra o caixa ou desmarque a opção de desconto no caixa.'
        );
      }
      cashSessionId = openCash.id;
    }

    created = {
      id: generateUUID(),
      tenantId,
      description: input.description.trim(),
      category: input.category,
      amountCents: Math.round(input.amountCents),
      date: input.date,
      paymentMethod: input.paymentMethod,
      cashSessionId,
      userId: actor.id,
      userName: actor.name,
      receiptRef: (input.receiptRef || '').trim(),
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };

    await db.expenses.add(created);

    if (cashSessionId) {
      await db.cashMovements.add({
        id: generateUUID(),
        tenantId,
        cashSessionId,
        type: CashMovementType.DESPESA,
        category: input.category,
        description: `${input.category}: ${created.description}`,
        amountCents: created.amountCents,
        direction: 'OUT',
        userId: actor.id,
        userName: actor.name,
        referenceId: created.id,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      });
    }

    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'DESPESA',
      entity: 'Expense',
      entityId: created.id,
      description: `Despesa registada (${created.category}): ${(created.amountCents / 100).toFixed(2)} MT — ${created.description}`,
    });
  });

  return created;
}
