import {db} from '../database/db';
import {
  CashMovementType,
  CashSessionStatus,
  CreditStatus,
  PaymentMethod,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {CreditPaymentRecord, Customer, User} from '../types/models';
import {generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';

export interface SaveCustomerInput {
  name: string;
  phone?: string;
  address?: string;
  notes?: string;
  creditLimitCents?: number | null;
}

export async function createCustomer(
  actor: User,
  input: SaveCustomerInput
): Promise<Customer> {
  if (
    actor.role !== UserRole.PROPRIETARIA &&
    !actor.permissions.canCreateCustomerOnSale &&
    !actor.permissions.canManageCustomersCredit
  ) {
    throw new Error('Sem permissão para criar clientes.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const customer: Customer = {
    id: generateUUID(),
    tenantId,
    name: input.name.trim(),
    phone: (input.phone || '').trim(),
    address: (input.address || '').trim(),
    notes: (input.notes || '').trim(),
    creditLimitCents: input.creditLimitCents ?? null,
    currentDebtCents: 0,
    active: true,
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  await db.customers.add(customer);
  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'CRIAR_CLIENTE',
    entity: 'Customer',
    entityId: customer.id,
    description: `Cliente registado: ${customer.name}`,
  });

  return customer;
}

export async function updateCustomer(
  actor: User,
  customerId: string,
  input: SaveCustomerInput
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageCustomersCredit) {
    throw new Error('Sem permissão para editar dados de clientes.');
  }

  const tenantId = resolveTenantId(actor);
  const existing = await db.customers.get(customerId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Cliente não encontrado.');
  }

  await db.customers.update(customerId, {
    name: input.name.trim(),
    phone: (input.phone || '').trim(),
    address: (input.address || '').trim(),
    notes: (input.notes || '').trim(),
    creditLimitCents: input.creditLimitCents ?? null,
    updatedAt: new Date().toISOString(),
  });

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'EDITAR_CLIENTE',
    entity: 'Customer',
    entityId: customerId,
    description: `Dados do cliente actualizados: ${input.name}`,
  });
}

export async function toggleCustomerActive(
  actor: User,
  customerId: string,
  active: boolean
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageCustomersCredit) {
    throw new Error('Sem permissão para desactivar clientes.');
  }

  const tenantId = resolveTenantId(actor);
  const existing = await db.customers.get(customerId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Cliente não encontrado.');
  }
  if (!active && existing.currentDebtCents > 0) {
    throw new Error('Não é possível desactivar um cliente com dívida pendente.');
  }

  await db.customers.update(customerId, {
    active,
    updatedAt: new Date().toISOString(),
  });
}

export async function payCreditTransaction(
  actor: User,
  payload: {
    creditTransactionId: string;
    amountCents: number;
    method: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
    notes?: string;
  }
): Promise<CreditPaymentRecord> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canReceivePayments) {
    throw new Error('Sem permissão para registar pagamentos de dívidas.');
  }
  if (payload.amountCents <= 0) {
    throw new Error('O valor do pagamento deve ser superior a zero.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let paymentRecord!: CreditPaymentRecord;

  await db.transaction(
    'rw',
    [
      db.creditTransactions,
      db.creditPayments,
      db.customers,
      db.payments,
      db.cashSessions,
      db.cashMovements,
      db.auditLogs,
    ],
    async () => {
      const tx = await db.creditTransactions.get(payload.creditTransactionId);
      if (!tx || !belongsToTenant(tx, tenantId)) {
        throw new Error('Registo de dívida não encontrado.');
      }
      if (tx.balanceCents <= 0 || tx.status === CreditStatus.PAGO) {
        throw new Error('Esta dívida já se encontra totalmente liquidada.');
      }

      const payAmount = Math.round(payload.amountCents);
      if (payAmount > tx.balanceCents) {
        throw new Error(
          `O pagamento não pode exceder o saldo em dívida (${(tx.balanceCents / 100).toFixed(2)} MT).`
        );
      }

      const newPaid = tx.paidAmountCents + payAmount;
      const newBalance = tx.balanceCents - payAmount;
      const newStatus = newBalance === 0 ? CreditStatus.PAGO : CreditStatus.PARCIAL;

      await db.creditTransactions.update(tx.id, {
        paidAmountCents: newPaid,
        balanceCents: newBalance,
        status: newStatus,
        updatedAt: now,
      });

      const customer = await db.customers.get(tx.customerId);
      if (customer && belongsToTenant(customer, tenantId)) {
        await db.customers.update(customer.id, {
          currentDebtCents: Math.max(0, customer.currentDebtCents - payAmount),
          updatedAt: now,
        });
      }

      const openCash = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .filter((cs) => belongsToTenant(cs, tenantId))
        .first();

      paymentRecord = {
        id: generateUUID(),
        tenantId,
        creditTransactionId: tx.id,
        customerId: tx.customerId,
        customerName: tx.customerName,
        amountCents: payAmount,
        method: payload.method,
        userId: actor.id,
        userName: actor.name,
        cashSessionId: openCash?.id ?? null,
        notes: (payload.notes || '').trim(),
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };
      await db.creditPayments.add(paymentRecord);

      await db.payments.add({
        id: generateUUID(),
        tenantId,
        creditTransactionId: tx.id,
        customerId: tx.customerId,
        method: payload.method,
        amountCents: payAmount,
        tenderedCents: payAmount,
        changeCents: 0,
        userId: actor.id,
        userName: actor.name,
        reference: tx.saleNumber,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      });

      if (payload.method === PaymentMethod.DINHEIRO && openCash) {
        await db.cashMovements.add({
          id: generateUUID(),
          tenantId,
          cashSessionId: openCash.id,
          type: CashMovementType.PAGAMENTO_DIVIDA,
          category: 'Recebimento de Fiado',
          description: `Pagamento de dívida — ${tx.customerName} (${tx.saleNumber})`,
          amountCents: payAmount,
          direction: 'IN',
          userId: actor.id,
          userName: actor.name,
          referenceId: paymentRecord.id,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      await logAudit({
        tenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'PAGAMENTO_DIVIDA',
        entity: 'CreditTransaction',
        entityId: tx.id,
        description: `Pagamento de ${(payAmount / 100).toFixed(2)} MT (${payload.method}) para ${tx.customerName}. Saldo restante: ${(newBalance / 100).toFixed(2)} MT.`,
      });
    }
  );

  return paymentRecord;
}
