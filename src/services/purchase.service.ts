import {db} from '../database/db';
import {
  CashMovementType,
  CashSessionStatus,
  PaymentMethod,
  PurchaseStatus,
  StockMovementType,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {Purchase, PurchaseItem, Supplier, User} from '../types/models';
import {calcLineCents} from '../utils/currency';
import {generateDocumentNumber, generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';

export interface SaveSupplierInput {
  name: string;
  phone?: string;
  address?: string;
  nuit?: string;
  contactPerson?: string;
  notes?: string;
}

export async function createSupplier(
  actor: User,
  input: SaveSupplierInput
): Promise<Supplier> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageSuppliersPurchases) {
    throw new Error('Sem permissão para gerir fornecedores.');
  }
  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const supplier: Supplier = {
    id: generateUUID(),
    tenantId,
    name: input.name.trim(),
    phone: (input.phone || '').trim(),
    address: (input.address || '').trim(),
    nuit: (input.nuit || '').trim(),
    contactPerson: (input.contactPerson || '').trim(),
    notes: (input.notes || '').trim(),
    balancePayableCents: 0,
    active: true,
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };
  await db.suppliers.add(supplier);
  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: 'CRIAR_FORNECEDOR',
    entity: 'Supplier',
    entityId: supplier.id,
    description: `Fornecedor registado: ${supplier.name}`,
  });
  return supplier;
}

export async function updateSupplier(
  actor: User,
  supplierId: string,
  input: SaveSupplierInput
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageSuppliersPurchases) {
    throw new Error('Sem permissão para editar fornecedores.');
  }
  const tenantId = resolveTenantId(actor);
  const existing = await db.suppliers.get(supplierId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Fornecedor não encontrado.');
  }

  await db.suppliers.update(supplierId, {
    name: input.name.trim(),
    phone: (input.phone || '').trim(),
    address: (input.address || '').trim(),
    nuit: (input.nuit || '').trim(),
    contactPerson: (input.contactPerson || '').trim(),
    notes: (input.notes || '').trim(),
    updatedAt: new Date().toISOString(),
  });
}

export async function toggleSupplierActive(
  actor: User,
  supplierId: string,
  active: boolean
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageSuppliersPurchases) {
    throw new Error('Sem permissão para alterar o estado do fornecedor.');
  }
  const tenantId = resolveTenantId(actor);
  const existing = await db.suppliers.get(supplierId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Fornecedor não encontrado.');
  }
  if (!active && existing.balancePayableCents > 0) {
    throw new Error('Não é possível desactivar um fornecedor com saldo por pagar.');
  }
  await db.suppliers.update(supplierId, {
    active,
    updatedAt: new Date().toISOString(),
  });
}

export interface PurchaseLineInput {
  productId: string;
  quantity: number;
  unitCostCents: number;
}

export interface CreatePurchaseInput {
  supplierId: string;
  date: string; // YYYY-MM-DD
  items: PurchaseLineInput[];
  discountCents: number;
  paidCents: number;
  paymentMethod: Exclude<PaymentMethod, PaymentMethod.MISTO>;
  deductFromOpenCash?: boolean;
  notes?: string;
}

export async function createPurchase(
  actor: User,
  input: CreatePurchaseInput
): Promise<{purchase: Purchase; items: PurchaseItem[]}> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageSuppliersPurchases) {
    throw new Error('Sem permissão para registar compras de mercadoria.');
  }
  if (!input.items.length) {
    throw new Error('Adicione pelo menos um produto à compra.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let createdPurchase!: Purchase;
  const createdItems: PurchaseItem[] = [];

  await db.transaction(
    'rw',
    [
      db.suppliers,
      db.products,
      db.purchases,
      db.purchaseItems,
      db.stockMovements,
      db.payments,
      db.cashSessions,
      db.cashMovements,
      db.auditLogs,
    ],
    async () => {
      const supplier = await db.suppliers.get(input.supplierId);
      if (!supplier || !supplier.active || !belongsToTenant(supplier, tenantId)) {
        throw new Error('Fornecedor seleccionado não encontrado ou inactivo.');
      }

      const purchaseId = generateUUID();
      const purchaseNumber = generateDocumentNumber('CP');
      let subtotalCents = 0;

      for (const line of input.items) {
        if (line.quantity <= 0 || line.unitCostCents < 0) {
          throw new Error('Quantidades devem ser positivas e custos válidos.');
        }
        const product = await db.products.get(line.productId);
        if (!product || !belongsToTenant(product, tenantId)) {
          throw new Error('Produto não encontrado na compra.');
        }

        const lineSubtotal = calcLineCents(line.unitCostCents, line.quantity);
        subtotalCents += lineSubtotal;

        createdItems.push({
          id: generateUUID(),
          tenantId,
          purchaseId,
          productId: product.id,
          productName: product.name,
          unit: product.unit,
          quantity: line.quantity,
          unitCostCents: Math.round(line.unitCostCents),
          subtotalCents: lineSubtotal,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });

        const newStock = Number((product.quantity + line.quantity).toFixed(3));
        await db.products.update(product.id, {
          quantity: newStock,
          costPriceCents: Math.round(line.unitCostCents),
          supplierId: supplier.id,
          updatedAt: now,
        });

        await db.stockMovements.add({
          id: generateUUID(),
          tenantId,
          productId: product.id,
          productName: product.name,
          type: StockMovementType.COMPRA,
          quantityDelta: line.quantity,
          previousStock: product.quantity,
          newStock,
          reason: `Compra ${purchaseNumber} (${supplier.name})`,
          userId: actor.id,
          userName: actor.name,
          referenceDoc: purchaseNumber,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      const discountCents = Math.max(0, Math.round(input.discountCents || 0));
      if (discountCents > subtotalCents) {
        throw new Error('O desconto não pode exceder o subtotal da compra.');
      }

      const totalCents = subtotalCents - discountCents;
      const paidCents =
        input.paymentMethod === PaymentMethod.CREDITO
          ? Math.max(0, Math.min(totalCents, Math.round(input.paidCents || 0)))
          : Math.max(0, Math.min(totalCents, Math.round(input.paidCents)));
      const balancePayableCents = totalCents - paidCents;

      const status =
        balancePayableCents === 0
          ? PurchaseStatus.PAGA
          : paidCents > 0
            ? PurchaseStatus.PARCIALMENTE_PAGA
            : PurchaseStatus.PENDENTE;

      createdPurchase = {
        id: purchaseId,
        tenantId,
        purchaseNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        userId: actor.id,
        userName: actor.name,
        date: input.date,
        subtotalCents,
        discountCents,
        totalCents,
        paidCents,
        balancePayableCents,
        paymentMethod: input.paymentMethod,
        status,
        notes: (input.notes || '').trim(),
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };

      await db.purchases.add(createdPurchase);
      await db.purchaseItems.bulkAdd(createdItems);

      if (paidCents > 0) {
        const payMethod =
          input.paymentMethod === PaymentMethod.CREDITO
            ? PaymentMethod.DINHEIRO
            : input.paymentMethod;
        await db.payments.add({
          id: generateUUID(),
          tenantId,
          purchaseId: createdPurchase.id,
          method: payMethod,
          amountCents: paidCents,
          tenderedCents: paidCents,
          changeCents: 0,
          userId: actor.id,
          userName: actor.name,
          reference: purchaseNumber,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });

        if (payMethod === PaymentMethod.DINHEIRO && input.deductFromOpenCash) {
          const openCash = await db.cashSessions
            .where('status')
            .equals(CashSessionStatus.ABERTO)
            .filter((cs) => belongsToTenant(cs, tenantId))
            .first();
          if (!openCash) {
            throw new Error(
              'Não existe caixa aberto para descontar o pagamento em dinheiro desta compra.'
            );
          }
          await db.cashMovements.add({
            id: generateUUID(),
            tenantId,
            cashSessionId: openCash.id,
            type: CashMovementType.PAGAMENTO_COMPRA,
            category: 'Compras de Mercadoria',
            description: `Compra ${purchaseNumber} — ${supplier.name}`,
            amountCents: paidCents,
            direction: 'OUT',
            userId: actor.id,
            userName: actor.name,
            referenceId: createdPurchase.id,
            syncStatus: SyncStatus.LOCAL,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      if (balancePayableCents > 0) {
        await db.suppliers.update(supplier.id, {
          balancePayableCents: supplier.balancePayableCents + balancePayableCents,
          updatedAt: now,
        });
      }

      await logAudit({
        tenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'COMPRA',
        entity: 'Purchase',
        entityId: createdPurchase.id,
        description: `Compra ${purchaseNumber} de ${supplier.name} (${(totalCents / 100).toFixed(2)} MT). Pago: ${(paidCents / 100).toFixed(2)} MT.`,
      });
    }
  );

  return {purchase: createdPurchase, items: createdItems};
}

export async function payPurchaseBalance(
  actor: User,
  payload: {
    purchaseId: string;
    amountCents: number;
    method: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
    deductFromOpenCash?: boolean;
  }
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageSuppliersPurchases) {
    throw new Error('Sem permissão para pagar contas de fornecedores.');
  }
  if (payload.amountCents <= 0) {
    throw new Error('O valor pago deve ser superior a zero.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();

  await db.transaction(
    'rw',
    [db.purchases, db.suppliers, db.payments, db.cashSessions, db.cashMovements, db.auditLogs],
    async () => {
      const purchase = await db.purchases.get(payload.purchaseId);
      if (!purchase || !belongsToTenant(purchase, tenantId)) {
        throw new Error('Compra não encontrada.');
      }
      if (purchase.balancePayableCents <= 0) {
        throw new Error('Esta compra já se encontra totalmente paga.');
      }

      const payAmount = Math.round(payload.amountCents);
      if (payAmount > purchase.balancePayableCents) {
        throw new Error('O pagamento excede o saldo por pagar desta compra.');
      }

      const newPaid = purchase.paidCents + payAmount;
      const newBalance = purchase.balancePayableCents - payAmount;
      const newStatus =
        newBalance === 0 ? PurchaseStatus.PAGA : PurchaseStatus.PARCIALMENTE_PAGA;

      await db.purchases.update(purchase.id, {
        paidCents: newPaid,
        balancePayableCents: newBalance,
        status: newStatus,
        updatedAt: now,
      });

      const supplier = await db.suppliers.get(purchase.supplierId);
      if (supplier && belongsToTenant(supplier, tenantId)) {
        await db.suppliers.update(supplier.id, {
          balancePayableCents: Math.max(0, supplier.balancePayableCents - payAmount),
          updatedAt: now,
        });
      }

      await db.payments.add({
        id: generateUUID(),
        tenantId,
        purchaseId: purchase.id,
        method: payload.method,
        amountCents: payAmount,
        tenderedCents: payAmount,
        changeCents: 0,
        userId: actor.id,
        userName: actor.name,
        reference: purchase.purchaseNumber,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      });

      if (payload.method === PaymentMethod.DINHEIRO && payload.deductFromOpenCash) {
        const openCash = await db.cashSessions
          .where('status')
          .equals(CashSessionStatus.ABERTO)
          .filter((cs) => belongsToTenant(cs, tenantId))
          .first();
        if (!openCash) {
          throw new Error('Não existe caixa aberto para registar saída em dinheiro.');
        }
        await db.cashMovements.add({
          id: generateUUID(),
          tenantId,
          cashSessionId: openCash.id,
          type: CashMovementType.PAGAMENTO_COMPRA,
          category: 'Pagamento a Fornecedor',
          description: `Liquidação ${purchase.purchaseNumber} — ${purchase.supplierName}`,
          amountCents: payAmount,
          direction: 'OUT',
          userId: actor.id,
          userName: actor.name,
          referenceId: purchase.id,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      await logAudit({
        tenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'PAGAMENTO_FORNECEDOR',
        entity: 'Purchase',
        entityId: purchase.id,
        description: `Pago ${(payAmount / 100).toFixed(2)} MT da compra ${purchase.purchaseNumber}.`,
      });
    }
  );
}
