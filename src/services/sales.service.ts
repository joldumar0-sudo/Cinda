import {db} from '../database/db';
import {
  CashMovementType,
  CashSessionStatus,
  CreditStatus,
  PaymentMethod,
  SaleStatus,
  StockMovementType,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {
  CreditTransaction,
  Payment,
  Sale,
  SaleItem,
  User,
} from '../types/models';
import {calcLineCents} from '../utils/currency';
import {generateDocumentNumber, generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';
import {authorizeOwnerActionByPin} from './authentication.service';
import {getTenantSettings} from './tenant.service';

export interface CartLineInput {
  productId: string;
  quantity: number;
}

export interface PaymentSplitInput {
  method: Exclude<PaymentMethod, PaymentMethod.MISTO | PaymentMethod.CREDITO>;
  tenderedCents: number; // What the customer handed over (for cash change calc)
}

export interface CreateSaleInput {
  idempotencyKey: string; // Prevents duplicate sales on double click
  items: CartLineInput[];
  discountCents: number;
  discountReason?: string;
  discountAuthorizationPin?: string;
  discountAuthorizerOwnerId?: string;
  paymentMethod: PaymentMethod;
  payments: PaymentSplitInput[]; // Used for single non-credit, mixed, or initial credit payment
  customerId?: string | null;
  creditDueDate?: string | null;
  notes?: string;
}

export interface CompletedSaleResult {
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  creditTransaction?: CreditTransaction;
}

export async function createSale(
  actor: User,
  input: CreateSaleInput
): Promise<CompletedSaleResult> {
  if (!actor.permissions.canSell && actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Este utilizador não tem permissão para registar vendas.');
  }
  if (!input.items.length) {
    throw new Error('O carrinho está vazio.');
  }

  const tenantId = resolveTenantId(actor);

  // Idempotency protection: if a sale with this exact ID already exists, return it without duplicating
  const existingSale = await db.sales.get(input.idempotencyKey);
  if (existingSale) {
    if (!belongsToTenant(existingSale, tenantId)) {
      throw new Error('Conflito de identificador de venda entre empresas.');
    }
    const existingItems = await db.saleItems.where('saleId').equals(existingSale.id).toArray();
    const existingPayments = await db.payments.where('saleId').equals(existingSale.id).toArray();
    const existingCredit = await db.creditTransactions
      .where('saleId')
      .equals(existingSale.id)
      .first();
    return {
      sale: existingSale,
      items: existingItems,
      payments: existingPayments,
      creditTransaction: existingCredit,
    };
  }

  const now = new Date().toISOString();
  const discountCents = Math.max(0, Math.round(input.discountCents || 0));

  // Verify discount authorization BEFORE opening the IndexedDB write transaction
  // (PBKDF2 crypto.subtle is async outside IDB and must not starve IDB transaction lifetime).
  let discountAuthorizerId: string | undefined;
  let discountAuthorizerName: string | undefined;
  let discountReason: string | undefined;
  let discountAuthorizedAt: string | undefined;

  if (discountCents > 0) {
    let previewSubtotal = 0;
    for (const line of input.items) {
      if (line.quantity <= 0) {
        throw new Error('As quantidades dos produtos devem ser superiores a zero.');
      }
      const p = await db.products.get(line.productId);
      if (!p || !p.active || !belongsToTenant(p, tenantId)) {
        throw new Error('Um dos produtos seleccionados não está disponível.');
      }
      previewSubtotal += calcLineCents(p.salePriceCents, line.quantity);
    }
    if (discountCents > previewSubtotal) {
      throw new Error('O desconto não pode ser superior ao subtotal da venda.');
    }

    const canSelfAuthorize =
      actor.role === UserRole.PROPRIETARIA || actor.permissions.canApplyDiscount;

    if (canSelfAuthorize) {
      if (actor.role !== UserRole.PROPRIETARIA && !input.discountReason?.trim()) {
        throw new Error('Indique o motivo do desconto.');
      }
      discountAuthorizerId = actor.id;
      discountAuthorizerName = actor.name;
      discountReason = input.discountReason?.trim() || 'Desconto comercial';
      discountAuthorizedAt = now;
    } else {
      if (!input.discountReason?.trim()) {
        throw new Error('Indique o motivo do desconto antes de autorizar.');
      }
      if (!input.discountAuthorizationPin?.trim()) {
        throw new Error(
          'É necessária autorização com PIN da Proprietária para aplicar desconto.'
        );
      }

      const authRes = await authorizeOwnerActionByPin(input.discountAuthorizationPin, {
        tenantId,
        actorId: actor.id,
        actorName: actor.name,
        actionLabel: `Desconto de ${(discountCents / 100).toFixed(2)} MT`,
        targetOwnerId: input.discountAuthorizerOwnerId,
      });

      if (!authRes.success || !authRes.owner) {
        throw new Error(
          authRes.error || 'Autorização da Proprietária inválida para aplicar desconto.'
        );
      }

      discountAuthorizerId = authRes.owner.id;
      discountAuthorizerName = authRes.owner.name;
      discountReason = input.discountReason.trim();
      discountAuthorizedAt = now;
    }
  }

  let result!: CompletedSaleResult;

  await db.transaction(
    'rw',
    [
      db.users,
      db.products,
      db.sales,
      db.saleItems,
      db.payments,
      db.stockMovements,
      db.cashSessions,
      db.cashMovements,
      db.customers,
      db.creditTransactions,
      db.settings,
      db.auditLogs,
    ],
    async () => {
      // Re-verify authorizer inside the atomic transaction
      if (discountCents > 0) {
        if (!discountAuthorizerId) {
          throw new Error('Desconto não autorizado.');
        }
        const authorizerRecord = await db.users.get(discountAuthorizerId);
        if (
          !authorizerRecord ||
          !authorizerRecord.active ||
          !belongsToTenant(authorizerRecord, tenantId)
        ) {
          throw new Error('Utilizador autorizador do desconto não está activo.');
        }
        if (
          actor.role !== UserRole.PROPRIETARIA &&
          !actor.permissions.canApplyDiscount &&
          authorizerRecord.role !== UserRole.PROPRIETARIA
        ) {
          throw new Error('Desconto exige autorização de uma Proprietária activa.');
        }
      }

      const settings = await getTenantSettings(tenantId);
      const openCash = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .filter((cs) => belongsToTenant(cs, tenantId))
        .first();

      if (settings?.requireOpenCashForSale && !openCash) {
        throw new Error(
          'Não existe nenhum caixa aberto. Abra o caixa antes de registar vendas.'
        );
      }

      // 1. Validate products & stock, compute subtotal and historical cost
      let subtotalCents = 0;
      let totalCostCents = 0;
      const saleItems: SaleItem[] = [];
      const stockUpdates: Array<{
        productId: string;
        productName: string;
        prevQty: number;
        newQty: number;
        delta: number;
      }> = [];

      const consolidated = new Map<string, number>();
      for (const line of input.items) {
        if (line.quantity <= 0) {
          throw new Error('As quantidades dos produtos devem ser superiores a zero.');
        }
        consolidated.set(line.productId, (consolidated.get(line.productId) || 0) + line.quantity);
      }

      for (const [productId, qty] of consolidated.entries()) {
        const product = await db.products.get(productId);
        if (!product || !product.active || !belongsToTenant(product, tenantId)) {
          throw new Error('Um dos produtos seleccionados não está disponível.');
        }

        const newQty = Number((product.quantity - qty).toFixed(3));
        if (newQty < 0 && !settings?.allowNegativeStock) {
          throw new Error(
            `Stock insuficiente para "${product.name}". Disponível: ${product.quantity} ${product.unit}.`
          );
        }

        const lineSubtotal = calcLineCents(product.salePriceCents, qty);
        const lineCost = calcLineCents(product.costPriceCents, qty);
        subtotalCents += lineSubtotal;
        totalCostCents += lineCost;

        saleItems.push({
          id: generateUUID(),
          tenantId,
          saleId: input.idempotencyKey,
          productId: product.id,
          productName: product.name,
          unit: product.unit,
          quantity: qty,
          unitCostCents: product.costPriceCents,
          unitPriceCents: product.salePriceCents,
          subtotalCents: lineSubtotal,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });

        stockUpdates.push({
          productId: product.id,
          productName: product.name,
          prevQty: product.quantity,
          newQty,
          delta: -qty,
        });
      }

      // 2. Final discount boundary check against authoritative subtotal
      if (discountCents > subtotalCents) {
        throw new Error('O desconto não pode ser superior ao subtotal da venda.');
      }

      const totalCents = subtotalCents - discountCents;

      // 3. Validate payments and change
      let customerName: string | null = null;
      let customerObj = null;
      if (input.customerId) {
        customerObj = await db.customers.get(input.customerId);
        if (!customerObj || !customerObj.active || !belongsToTenant(customerObj, tenantId)) {
          throw new Error('Cliente seleccionado não encontrado ou inactivo.');
        }
        customerName = customerObj.name;
      }

      const paymentRecords: Payment[] = [];
      let totalTenderedCents = 0;
      let totalRecognizedPaidCents = 0;
      let changeCents = 0;
      let debtCents = 0;

      if (input.paymentMethod === PaymentMethod.CREDITO) {
        if (!customerObj) {
          throw new Error('Seleccione ou crie um cliente para registar venda a crédito (fiado).');
        }

        let initialPaid = 0;
        for (const p of input.payments) {
          if (p.tenderedCents > 0) {
            const recognized = Math.min(p.tenderedCents, totalCents - initialPaid);
            const splitChange = Math.max(0, p.tenderedCents - recognized);
            initialPaid += recognized;
            totalTenderedCents += p.tenderedCents;
            changeCents += splitChange;
            paymentRecords.push({
              id: generateUUID(),
              tenantId,
              saleId: input.idempotencyKey,
              customerId: customerObj.id,
              method: p.method,
              amountCents: recognized,
              tenderedCents: p.tenderedCents,
              changeCents: splitChange,
              userId: actor.id,
              userName: actor.name,
              syncStatus: SyncStatus.LOCAL,
              createdAt: now,
              updatedAt: now,
            });
          }
        }

        totalRecognizedPaidCents = initialPaid;
        debtCents = totalCents - initialPaid;
        if (debtCents <= 0) {
          throw new Error('Se o valor pago cobre o total, seleccione pagamento normal em vez de fiado.');
        }

        const limit = customerObj.creditLimitCents ?? settings?.defaultCreditLimitCents ?? null;
        if (limit !== null && customerObj.currentDebtCents + debtCents > limit) {
          throw new Error(
            `Limite de crédito excedido para ${customerObj.name}. Limite: ${(limit / 100).toFixed(2)} MT, Dívida actual: ${(customerObj.currentDebtCents / 100).toFixed(2)} MT.`
          );
        }
      } else {
        const nonZeroSplits = input.payments.filter((p) => p.tenderedCents > 0);
        if (nonZeroSplits.length === 0) {
          throw new Error('Informe o valor recebido para concluir a venda.');
        }

        const sumTendered = nonZeroSplits.reduce((acc, p) => acc + Math.round(p.tenderedCents), 0);
        if (sumTendered < totalCents) {
          throw new Error('O valor recebido é inferior ao total da venda.');
        }

        const nonCashSum = nonZeroSplits
          .filter((p) => p.method !== PaymentMethod.DINHEIRO)
          .reduce((acc, p) => acc + Math.round(p.tenderedCents), 0);
        if (nonCashSum > totalCents) {
          throw new Error('Pagamentos digitais/cartão não podem exceder o valor total da venda.');
        }

        let remainingToCover = totalCents;
        const sortedSplits = [...nonZeroSplits].sort((a, b) =>
          a.method === PaymentMethod.DINHEIRO ? 1 : b.method === PaymentMethod.DINHEIRO ? -1 : 0
        );

        for (const split of sortedSplits) {
          const tendered = Math.round(split.tenderedCents);
          const recognized = Math.min(tendered, remainingToCover);
          const splitChange = tendered - recognized;
          remainingToCover -= recognized;
          totalTenderedCents += tendered;
          totalRecognizedPaidCents += recognized;
          changeCents += splitChange;

          paymentRecords.push({
            id: generateUUID(),
            tenantId,
            saleId: input.idempotencyKey,
            customerId: customerObj?.id ?? null,
            method: split.method,
            amountCents: recognized,
            tenderedCents: tendered,
            changeCents: splitChange,
            userId: actor.id,
            userName: actor.name,
            syncStatus: SyncStatus.LOCAL,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const saleNumber = generateDocumentNumber('VD');
      const sale: Sale = {
        id: input.idempotencyKey,
        tenantId,
        saleNumber,
        userId: actor.id,
        userName: actor.name,
        customerId: customerObj?.id ?? null,
        customerName,
        cashSessionId: openCash?.id ?? null,
        subtotalCents,
        discountCents,
        ...(discountCents > 0
          ? {
              discountReason,
              discountAuthorizedById: discountAuthorizerId,
              discountAuthorizedByName: discountAuthorizerName,
              discountAuthorizedAt,
            }
          : {}),
        totalCents,
        totalCostCents,
        paidCents: totalRecognizedPaidCents,
        changeCents,
        debtCents,
        paymentMethod: input.paymentMethod,
        status: SaleStatus.CONCLUIDA,
        notes: (input.notes || '').trim(),
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };

      await db.sales.add(sale);
      await db.saleItems.bulkAdd(saleItems);
      if (paymentRecords.length > 0) {
        await db.payments.bulkAdd(paymentRecords);
      }

      for (const su of stockUpdates) {
        await db.products.update(su.productId, {
          quantity: su.newQty,
          updatedAt: now,
        });
        await db.stockMovements.add({
          id: generateUUID(),
          tenantId,
          productId: su.productId,
          productName: su.productName,
          type: StockMovementType.VENDA,
          quantityDelta: su.delta,
          previousStock: su.prevQty,
          newStock: su.newQty,
          reason: `Venda ${saleNumber}`,
          userId: actor.id,
          userName: actor.name,
          referenceDoc: saleNumber,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      if (openCash) {
        const cashReceivedCents = paymentRecords
          .filter((p) => p.method === PaymentMethod.DINHEIRO)
          .reduce((sum, p) => sum + p.amountCents, 0);

        if (cashReceivedCents > 0) {
          await db.cashMovements.add({
            id: generateUUID(),
            tenantId,
            cashSessionId: openCash.id,
            type: CashMovementType.VENDA_DINHEIRO,
            category: 'Vendas',
            description: `Venda ${saleNumber}`,
            amountCents: cashReceivedCents,
            direction: 'IN',
            userId: actor.id,
            userName: actor.name,
            referenceId: sale.id,
            syncStatus: SyncStatus.LOCAL,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      let creditTx: CreditTransaction | undefined;
      if (debtCents > 0 && customerObj) {
        creditTx = {
          id: generateUUID(),
          tenantId,
          customerId: customerObj.id,
          customerName: customerObj.name,
          saleId: sale.id,
          saleNumber,
          initialAmountCents: totalCents,
          paidAmountCents: totalRecognizedPaidCents,
          balanceCents: debtCents,
          dueDate: input.creditDueDate || null,
          status:
            totalRecognizedPaidCents > 0 ? CreditStatus.PARCIAL : CreditStatus.PENDENTE,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        };
        await db.creditTransactions.add(creditTx);
        await db.customers.update(customerObj.id, {
          currentDebtCents: customerObj.currentDebtCents + debtCents,
          updatedAt: now,
        });
      }

      await logAudit({
        tenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'VENDA',
        entity: 'Sale',
        entityId: sale.id,
        description: `Venda ${saleNumber} concluída (${(totalCents / 100).toFixed(2)} MT, método: ${input.paymentMethod}${debtCents > 0 ? `, fiado: ${(debtCents / 100).toFixed(2)} MT` : ''}).`,
      });

      if (discountCents > 0) {
        await logAudit({
          tenantId,
          userId: discountAuthorizerId || actor.id,
          userName: discountAuthorizerName || actor.name,
          action: 'DESCONTO_AUTORIZADO',
          entity: 'Sale',
          entityId: sale.id,
          description: `Desconto de ${(discountCents / 100).toFixed(2)} MT na venda ${saleNumber} autorizado por ${discountAuthorizerName || actor.name}. Motivo: ${discountReason || 'N/D'}.`,
        });
      }

      result = {
        sale,
        items: saleItems,
        payments: paymentRecords,
        creditTransaction: creditTx,
      };
    }
  );

  return result;
}

export async function voidSale(
  actor: User,
  saleId: string,
  reason: string
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA) {
    throw new Error('Apenas a Proprietária pode anular vendas.');
  }
  if (!reason.trim()) {
    throw new Error('Indique o motivo da anulação.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();

  await db.transaction(
    'rw',
    [
      db.sales,
      db.saleItems,
      db.products,
      db.stockMovements,
      db.payments,
      db.cashSessions,
      db.cashMovements,
      db.creditTransactions,
      db.customers,
      db.auditLogs,
    ],
    async () => {
      const sale = await db.sales.get(saleId);
      if (!sale || !belongsToTenant(sale, tenantId)) {
        throw new Error('Venda não encontrada.');
      }
      if (sale.status === SaleStatus.ANULADA) {
        throw new Error('Esta venda já se encontra anulada.');
      }

      const items = await db.saleItems.where('saleId').equals(sale.id).toArray();
      for (const item of items) {
        const prod = await db.products.get(item.productId);
        if (prod && belongsToTenant(prod, tenantId)) {
          const newQty = Number((prod.quantity + item.quantity).toFixed(3));
          await db.products.update(prod.id, {quantity: newQty, updatedAt: now});
          await db.stockMovements.add({
            id: generateUUID(),
            tenantId,
            productId: prod.id,
            productName: prod.name,
            type: StockMovementType.DEVOLUCAO,
            quantityDelta: item.quantity,
            previousStock: prod.quantity,
            newStock: newQty,
            reason: `Anulação de venda ${sale.saleNumber}: ${reason.trim()}`,
            userId: actor.id,
            userName: actor.name,
            referenceDoc: sale.saleNumber,
            syncStatus: SyncStatus.LOCAL,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const payments = await db.payments.where('saleId').equals(sale.id).toArray();
      const cashPaid = payments
        .filter((p) => p.method === PaymentMethod.DINHEIRO)
        .reduce((acc, p) => acc + p.amountCents, 0);
      const openCash = await db.cashSessions
        .where('status')
        .equals(CashSessionStatus.ABERTO)
        .filter((cs) => belongsToTenant(cs, tenantId))
        .first();
      if (cashPaid > 0 && openCash) {
        await db.cashMovements.add({
          id: generateUUID(),
          tenantId,
          cashSessionId: openCash.id,
          type: CashMovementType.AJUSTE,
          category: 'Anulação de Venda',
          description: `Estorno venda anulada ${sale.saleNumber}`,
          amountCents: cashPaid,
          direction: 'OUT',
          userId: actor.id,
          userName: actor.name,
          referenceId: sale.id,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      const creditTx = await db.creditTransactions.where('saleId').equals(sale.id).first();
      if (creditTx && creditTx.balanceCents > 0) {
        const cust = await db.customers.get(creditTx.customerId);
        if (cust) {
          await db.customers.update(cust.id, {
            currentDebtCents: Math.max(0, cust.currentDebtCents - creditTx.balanceCents),
            updatedAt: now,
          });
        }
        await db.creditTransactions.update(creditTx.id, {
          balanceCents: 0,
          status: CreditStatus.PAGO,
          updatedAt: now,
        });
      }

      await db.sales.update(sale.id, {
        status: SaleStatus.ANULADA,
        voidReason: reason.trim(),
        voidedBy: actor.name,
        voidedAt: now,
        updatedAt: now,
      });

      await logAudit({
        tenantId,
        userId: actor.id,
        userName: actor.name,
        action: 'ANULACAO_VENDA',
        entity: 'Sale',
        entityId: sale.id,
        description: `Venda ${sale.saleNumber} anulada. Motivo: ${reason.trim()}`,
      });
    }
  );
}
