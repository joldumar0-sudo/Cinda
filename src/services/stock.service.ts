import {db} from '../database/db';
import {
  ProductUnit,
  StockMovementType,
  SyncStatus,
  UserRole,
} from '../types/enums';
import type {Product, StockMovement, User} from '../types/models';
import {mtToCents} from '../utils/currency';
import {daysUntil} from '../utils/dates';
import {generateInternalProductCode, generateUUID} from '../utils/identifiers';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {logAudit} from './audit.service';
import {getTenantSettings} from './tenant.service';

export interface SaveProductInput {
  name: string;
  internalCode: string;
  barcode?: string;
  categoryId: string;
  description?: string;
  unit: ProductUnit;
  costPriceCents: number;
  salePriceCents: number;
  quantity: number;
  minStock: number;
  maxStock?: number | null;
  location?: string;
  supplierId?: string | null;
  expiryDate?: string | null;
  favorite?: boolean;
}

export async function createProduct(actor: User, input: SaveProductInput): Promise<Product> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageProducts) {
    throw new Error('Sem permissão para criar produtos.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const category = await db.categories.get(input.categoryId);
  if (!category || !belongsToTenant(category, tenantId)) {
    throw new Error('Categoria não encontrada.');
  }

  const productId = generateUUID();
  const product: Product = {
    id: productId,
    tenantId,
    name: input.name.trim(),
    internalCode: input.internalCode.trim() || generateInternalProductCode(),
    barcode: (input.barcode || '').trim(),
    categoryId: category.id,
    categoryName: category.name,
    description: (input.description || '').trim(),
    unit: input.unit,
    costPriceCents: Math.max(0, Math.round(input.costPriceCents)),
    salePriceCents: Math.max(1, Math.round(input.salePriceCents)),
    quantity: Math.max(0, input.quantity),
    minStock: Math.max(0, input.minStock),
    maxStock: input.maxStock ?? null,
    location: (input.location || '').trim(),
    supplierId: input.supplierId || null,
    expiryDate: input.expiryDate || null,
    favorite: Boolean(input.favorite),
    active: true,
    syncStatus: SyncStatus.LOCAL,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction('rw', [db.products, db.stockMovements, db.auditLogs], async () => {
    await db.products.add(product);

    if (product.quantity > 0) {
      await db.stockMovements.add({
        id: generateUUID(),
        tenantId,
        productId: product.id,
        productName: product.name,
        type: StockMovementType.STOCK_INICIAL,
        quantityDelta: product.quantity,
        previousStock: 0,
        newStock: product.quantity,
        reason: 'Registo inicial de produto',
        userId: actor.id,
        userName: actor.name,
        referenceDoc: product.internalCode,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      });
    }

    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'CRIAR_PRODUTO',
      entity: 'Product',
      entityId: product.id,
      description: `Produto criado: ${product.name} (${product.quantity} ${product.unit})`,
    });
  });

  return product;
}

export async function updateProduct(
  actor: User,
  productId: string,
  input: Omit<SaveProductInput, 'quantity'>
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageProducts) {
    throw new Error('Sem permissão para editar produtos e preços.');
  }

  const tenantId = resolveTenantId(actor);
  const existing = await db.products.get(productId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Produto não encontrado.');
  }

  const category = await db.categories.get(input.categoryId);
  if (!category || !belongsToTenant(category, tenantId)) {
    throw new Error('Categoria não encontrada.');
  }

  const now = new Date().toISOString();
  const priceChanged =
    existing.salePriceCents !== Math.round(input.salePriceCents) ||
    existing.costPriceCents !== Math.round(input.costPriceCents);

  await db.transaction('rw', [db.products, db.auditLogs], async () => {
    await db.products.update(productId, {
      name: input.name.trim(),
      internalCode: input.internalCode.trim(),
      barcode: (input.barcode || '').trim(),
      categoryId: category.id,
      categoryName: category.name,
      description: (input.description || '').trim(),
      unit: input.unit,
      costPriceCents: Math.max(0, Math.round(input.costPriceCents)),
      salePriceCents: Math.max(1, Math.round(input.salePriceCents)),
      minStock: Math.max(0, input.minStock),
      maxStock: input.maxStock ?? null,
      location: (input.location || '').trim(),
      supplierId: input.supplierId || null,
      expiryDate: input.expiryDate || null,
      favorite: Boolean(input.favorite),
      updatedAt: now,
    });

    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: priceChanged ? 'ALTERAR_PRECO' : 'EDITAR_PRODUTO',
      entity: 'Product',
      entityId: productId,
      description: priceChanged
        ? `Alteração de preço em ${input.name}: venda ${existing.salePriceCents / 100} -> ${input.salePriceCents / 100} MT`
        : `Produto actualizado: ${input.name}`,
    });
  });
}

export async function toggleProductActive(
  actor: User,
  productId: string,
  active: boolean
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageProducts) {
    throw new Error('Sem permissão para activar ou desactivar produtos.');
  }
  const tenantId = resolveTenantId(actor);
  const existing = await db.products.get(productId);
  if (!existing || !belongsToTenant(existing, tenantId)) {
    throw new Error('Produto não encontrado.');
  }

  await db.products.update(productId, {
    active,
    updatedAt: new Date().toISOString(),
  });

  await logAudit({
    tenantId,
    userId: actor.id,
    userName: actor.name,
    action: active ? 'ACTIVAR_PRODUTO' : 'DESACTIVAR_PRODUTO',
    entity: 'Product',
    entityId: productId,
    description: `${active ? 'Activado' : 'Desactivado'} produto: ${existing.name}`,
  });
}

export async function adjustStock(
  actor: User,
  payload: {
    productId: string;
    type:
      | StockMovementType.AJUSTE_POSITIVO
      | StockMovementType.AJUSTE_NEGATIVO
      | StockMovementType.DANIFICADO
      | StockMovementType.EXPIRADO
      | StockMovementType.PERDA
      | StockMovementType.DEVOLUCAO;
    quantity: number;
    reason: string;
    referenceDoc?: string;
  }
): Promise<void> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageStock) {
    throw new Error('Sem permissão para ajustar stock manualmente.');
  }
  if (payload.quantity <= 0) {
    throw new Error('A quantidade de ajuste deve ser superior a zero.');
  }
  if (!payload.reason.trim()) {
    throw new Error('Indique o motivo do ajuste de stock.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  const isPositive =
    payload.type === StockMovementType.AJUSTE_POSITIVO ||
    payload.type === StockMovementType.DEVOLUCAO;

  await db.transaction('rw', [db.products, db.stockMovements, db.settings, db.auditLogs], async () => {
    const product = await db.products.get(payload.productId);
    if (!product || !belongsToTenant(product, tenantId)) {
      throw new Error('Produto não encontrado.');
    }

    const settings = await getTenantSettings(tenantId);
    const delta = isPositive ? payload.quantity : -payload.quantity;
    const newStock = Number((product.quantity + delta).toFixed(3));

    if (newStock < 0 && !settings?.allowNegativeStock) {
      throw new Error(
        `Stock insuficiente para "${product.name}". Disponível: ${product.quantity} ${product.unit}.`
      );
    }

    await db.products.update(product.id, {
      quantity: newStock,
      updatedAt: now,
    });

    const movement: StockMovement = {
      id: generateUUID(),
      tenantId,
      productId: product.id,
      productName: product.name,
      type: payload.type,
      quantityDelta: delta,
      previousStock: product.quantity,
      newStock,
      reason: payload.reason.trim(),
      userId: actor.id,
      userName: actor.name,
      referenceDoc: payload.referenceDoc || '',
      syncStatus: SyncStatus.LOCAL,
      createdAt: now,
      updatedAt: now,
    };

    await db.stockMovements.add(movement);
    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'AJUSTE_STOCK',
      entity: 'Product',
      entityId: product.id,
      description: `${payload.type} em ${product.name}: ${delta > 0 ? '+' : ''}${delta} (${product.quantity} -> ${newStock}). Motivo: ${payload.reason}`,
    });
  });
}

export async function importProductsFromCsv(
  actor: User,
  rows: Array<Record<string, string>>
): Promise<{imported: number; skipped: number}> {
  if (actor.role !== UserRole.PROPRIETARIA && !actor.permissions.canManageProducts) {
    throw new Error('Sem permissão para importar produtos.');
  }

  const tenantId = resolveTenantId(actor);
  const now = new Date().toISOString();
  let imported = 0;
  let skipped = 0;

  await db.transaction('rw', [db.categories, db.products, db.stockMovements, db.auditLogs], async () => {
    const categories = await db.categories
      .filter((c) => belongsToTenant(c, tenantId))
      .toArray();
    const catMap = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
    let defaultCat = categories[0];

    if (!defaultCat) {
      defaultCat = {
        id: generateUUID(),
        tenantId,
        name: 'Diversos',
        active: true,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };
      await db.categories.add(defaultCat);
      catMap.set('diversos', defaultCat);
    }

    for (const row of rows) {
      const name = (row.nome || row.name || row.produto || '').trim();
      const saleMt = row.preco_venda || row.venda || row.price || '';
      if (!name || !saleMt) {
        skipped++;
        continue;
      }

      const salePriceCents = mtToCents(saleMt);
      if (salePriceCents <= 0) {
        skipped++;
        continue;
      }

      const costPriceCents = mtToCents(row.preco_compra || row.custo || '0');
      const qty = Number.parseFloat((row.quantidade || row.stock || '0').replace(',', '.')) || 0;
      const minStock = Number.parseFloat((row.stock_minimo || row.minimo || '5').replace(',', '.')) || 5;
      const catName = (row.categoria || row.category || 'Diversos').trim();
      let cat = catMap.get(catName.toLowerCase());
      if (!cat) {
        cat = {
          id: generateUUID(),
          tenantId,
          name: catName,
          active: true,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        };
        await db.categories.add(cat);
        catMap.set(catName.toLowerCase(), cat);
      }

      const unitRaw = (row.unidade || row.unit || 'Unidade').trim();
      const validUnit =
        Object.values(ProductUnit).find((u) => u.toLowerCase() === unitRaw.toLowerCase()) ||
        ProductUnit.UNIDADE;

      const prodId = generateUUID();
      const internalCode = (row.codigo || row.codigo_interno || '').trim() || generateInternalProductCode();

      await db.products.add({
        id: prodId,
        tenantId,
        name,
        internalCode,
        barcode: (row.codigo_barras || row.barcode || '').trim(),
        categoryId: cat.id,
        categoryName: cat.name,
        description: (row.descricao || '').trim(),
        unit: validUnit,
        costPriceCents,
        salePriceCents,
        quantity: Math.max(0, qty),
        minStock: Math.max(0, minStock),
        maxStock: null,
        location: (row.localizacao || '').trim(),
        supplierId: null,
        expiryDate: row.validade && /^\d{4}-\d{2}-\d{2}$/.test(row.validade) ? row.validade : null,
        favorite: false,
        active: true,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      });

      if (qty > 0) {
        await db.stockMovements.add({
          id: generateUUID(),
          tenantId,
          productId: prodId,
          productName: name,
          type: StockMovementType.STOCK_INICIAL,
          quantityDelta: qty,
          previousStock: 0,
          newStock: qty,
          reason: 'Importação CSV',
          userId: actor.id,
          userName: actor.name,
          referenceDoc: 'CSV',
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      imported++;
    }

    await logAudit({
      tenantId,
      userId: actor.id,
      userName: actor.name,
      action: 'IMPORTAR_CSV',
      entity: 'Product',
      entityId: 'BATCH',
      description: `Importação CSV concluída: ${imported} importados, ${skipped} ignorados.`,
    });
  });

  return {imported, skipped};
}

export interface StockAlertsSummary {
  lowStock: Product[];
  outOfStock: Product[];
  expiringSoon: Product[];
  expired: Product[];
  stagnant: Product[];
}

export async function getStockAlerts(
  expiryAlertDays = 30,
  tenantId = resolveTenantId()
): Promise<StockAlertsSummary> {
  const products = await db.products
    .filter((p) => p.active && belongsToTenant(p, tenantId))
    .toArray();
  const recentSaleCutoff = new Date();
  recentSaleCutoff.setDate(recentSaleCutoff.getDate() - 30);
  const cutoffIso = recentSaleCutoff.toISOString();

  const recentSales = await db.sales
    .where('createdAt')
    .aboveOrEqual(cutoffIso)
    .filter((s) => belongsToTenant(s, tenantId))
    .toArray();
  const recentSaleIds = new Set(recentSales.map((s) => s.id));
  const allSaleItems = await db.saleItems
    .filter((si) => belongsToTenant(si, tenantId))
    .toArray();
  const soldProductIds = new Set(
    allSaleItems.filter((si) => recentSaleIds.has(si.saleId)).map((si) => si.productId)
  );

  const lowStock: Product[] = [];
  const outOfStock: Product[] = [];
  const expiringSoon: Product[] = [];
  const expired: Product[] = [];
  const stagnant: Product[] = [];

  for (const p of products) {
    if (p.quantity <= 0) {
      outOfStock.push(p);
    } else if (p.quantity <= p.minStock) {
      lowStock.push(p);
    }

    if (p.expiryDate) {
      const days = daysUntil(p.expiryDate);
      if (days !== null) {
        if (days < 0) expired.push(p);
        else if (days <= expiryAlertDays) expiringSoon.push(p);
      }
    }

    if (p.quantity > 0 && p.createdAt < cutoffIso && !soldProductIds.has(p.id)) {
      stagnant.push(p);
    }
  }

  return {lowStock, outOfStock, expiringSoon, expired, stagnant};
}
