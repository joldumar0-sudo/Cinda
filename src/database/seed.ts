import {db, ensureInitialSettings} from './db';
import {
  ProductUnit,
  StockMovementType,
  SyncStatus,
} from '../types/enums';
import type {Customer, Product, StockMovement, Supplier} from '../types/models';
import {generateUUID} from '../utils/identifiers';
import {toIsoDateOnly} from '../utils/dates';
import {belongsToTenant, resolveTenantId} from '../utils/tenantScope';
import {getTenantSettings} from '../services/tenant.service';

interface DemoProductSeed {
  name: string;
  internalCode: string;
  barcode: string;
  categoryName: string;
  unit: ProductUnit;
  costPriceCents: number;
  salePriceCents: number;
  quantity: number;
  minStock: number;
  favorite: boolean;
  expiryDaysOffset?: number;
}

const DEMO_PRODUCTS: DemoProductSeed[] = [
  {
    name: '[DEMO] Arroz 1 kg',
    internalCode: 'DEMO-001',
    barcode: '6001001000011',
    categoryName: 'Cereais e Grãos',
    unit: ProductUnit.KG,
    costPriceCents: 6200,
    salePriceCents: 7500,
    quantity: 45,
    minStock: 10,
    favorite: true,
  },
  {
    name: '[DEMO] Açúcar Castanho 1 kg',
    internalCode: 'DEMO-002',
    barcode: '6001001000028',
    categoryName: 'Cereais e Grãos',
    unit: ProductUnit.KG,
    costPriceCents: 7500,
    salePriceCents: 9000,
    quantity: 32,
    minStock: 10,
    favorite: true,
  },
  {
    name: '[DEMO] Óleo Alimentar 1 Litro',
    internalCode: 'DEMO-003',
    barcode: '6001001000035',
    categoryName: 'Óleos e Temperos',
    unit: ProductUnit.LITRO,
    costPriceCents: 13500,
    salePriceCents: 16500,
    quantity: 24,
    minStock: 8,
    favorite: true,
  },
  {
    name: '[DEMO] Farinha de Milho 1 kg',
    internalCode: 'DEMO-004',
    barcode: '6001001000042',
    categoryName: 'Cereais e Grãos',
    unit: ProductUnit.KG,
    costPriceCents: 4800,
    salePriceCents: 6000,
    quantity: 38,
    minStock: 12,
    favorite: true,
  },
  {
    name: '[DEMO] Sal Refinado 500 g',
    internalCode: 'DEMO-005',
    barcode: '6001001000059',
    categoryName: 'Óleos e Temperos',
    unit: ProductUnit.PACOTE,
    costPriceCents: 1800,
    salePriceCents: 2500,
    quantity: 40,
    minStock: 10,
    favorite: false,
  },
  {
    name: '[DEMO] Sabão em Barra Azul',
    internalCode: 'DEMO-006',
    barcode: '6001001000066',
    categoryName: 'Higiene e Limpeza',
    unit: ProductUnit.UNIDADE,
    costPriceCents: 3500,
    salePriceCents: 4500,
    quantity: 28,
    minStock: 10,
    favorite: true,
  },
  {
    name: '[DEMO] Água Mineral 1,5 L',
    internalCode: 'DEMO-007',
    barcode: '6001001000073',
    categoryName: 'Bebidas',
    unit: ProductUnit.GARRAFA,
    costPriceCents: 2200,
    salePriceCents: 3500,
    quantity: 60,
    minStock: 18,
    favorite: true,
  },
  {
    name: '[DEMO] Refrigerante Lata 330 ml',
    internalCode: 'DEMO-008',
    barcode: '6001001000080',
    categoryName: 'Bebidas',
    unit: ProductUnit.LATA,
    costPriceCents: 3600,
    salePriceCents: 5000,
    quantity: 6,
    minStock: 12,
    favorite: true,
    expiryDaysOffset: 20,
  },
  {
    name: '[DEMO] Bolachas Maria 200 g',
    internalCode: 'DEMO-009',
    barcode: '6001001000097',
    categoryName: 'Padaria e Bolachas',
    unit: ProductUnit.PACOTE,
    costPriceCents: 3200,
    salePriceCents: 4500,
    quantity: 22,
    minStock: 8,
    favorite: false,
    expiryDaysOffset: 12,
  },
  {
    name: '[DEMO] Massa Esparguete 500 g',
    internalCode: 'DEMO-010',
    barcode: '6001001000103',
    categoryName: 'Cereais e Grãos',
    unit: ProductUnit.PACOTE,
    costPriceCents: 4200,
    salePriceCents: 5500,
    quantity: 30,
    minStock: 10,
    favorite: true,
  },
];

export async function installDemoData(
  userId: string,
  userName: string,
  tenantId = resolveTenantId()
): Promise<void> {
  await ensureInitialSettings(tenantId);
  const now = new Date().toISOString();

  await db.transaction(
    'rw',
    [db.categories, db.suppliers, db.customers, db.products, db.stockMovements, db.settings],
    async () => {
      const settings = await getTenantSettings(tenantId);
      if (settings?.demoInstalled) {
        return;
      }

      const categories = await db.categories
        .filter((c) => belongsToTenant(c, tenantId))
        .toArray();
      const catByName = new Map(categories.map((c) => [c.name, c]));

      const supplierId = generateUUID();
      const demoSupplier: Supplier = {
        id: supplierId,
        tenantId,
        name: '[DEMO] Armazéns Maputo Sul',
        phone: '84 300 1122',
        address: 'Av. 24 de Julho, Maputo',
        nuit: '400123456',
        contactPerson: 'Sr. António',
        notes: 'Fornecedor de DEMONSTRAÇÃO',
        balancePayableCents: 0,
        active: true,
        isDemo: true,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };
      await db.suppliers.add(demoSupplier);

      const demoCustomer: Customer = {
        id: generateUUID(),
        tenantId,
        name: '[DEMO] Maria João',
        phone: '82 445 8899',
        address: 'Bairro Central',
        notes: 'Cliente de DEMONSTRAÇÃO para testes de fiado',
        creditLimitCents: 300000,
        currentDebtCents: 0,
        active: true,
        isDemo: true,
        syncStatus: SyncStatus.LOCAL,
        createdAt: now,
        updatedAt: now,
      };
      await db.customers.add(demoCustomer);

      const productsToAdd: Product[] = [];
      const movementsToAdd: StockMovement[] = [];

      for (const item of DEMO_PRODUCTS) {
        let cat = catByName.get(item.categoryName);
        if (!cat) {
          cat = {
            id: generateUUID(),
            tenantId,
            name: item.categoryName,
            active: true,
            isDemo: true,
            syncStatus: SyncStatus.LOCAL,
            createdAt: now,
            updatedAt: now,
          };
          await db.categories.add(cat);
          catByName.set(item.categoryName, cat);
        }

        let expiryDate: string | null = null;
        if (typeof item.expiryDaysOffset === 'number') {
          const d = new Date();
          d.setDate(d.getDate() + item.expiryDaysOffset);
          expiryDate = toIsoDateOnly(d);
        }

        const prodId = generateUUID();
        productsToAdd.push({
          id: prodId,
          tenantId,
          name: item.name,
          internalCode: item.internalCode,
          barcode: item.barcode,
          categoryId: cat.id,
          categoryName: cat.name,
          description: 'Produto de DEMONSTRAÇÃO para testes.',
          unit: item.unit,
          costPriceCents: item.costPriceCents,
          salePriceCents: item.salePriceCents,
          quantity: item.quantity,
          minStock: item.minStock,
          maxStock: 100,
          location: 'Prateleira Demo',
          supplierId,
          expiryDate,
          favorite: item.favorite,
          active: true,
          isDemo: true,
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });

        movementsToAdd.push({
          id: generateUUID(),
          tenantId,
          productId: prodId,
          productName: item.name,
          type: StockMovementType.STOCK_INICIAL,
          quantityDelta: item.quantity,
          previousStock: 0,
          newStock: item.quantity,
          reason: 'Instalação de dados de DEMONSTRAÇÃO',
          userId,
          userName,
          referenceDoc: 'DEMO-INIT',
          syncStatus: SyncStatus.LOCAL,
          createdAt: now,
          updatedAt: now,
        });
      }

      await db.products.bulkAdd(productsToAdd);
      await db.stockMovements.bulkAdd(movementsToAdd);
      if (settings) {
        await db.settings.update(settings.id, {
          demoInstalled: true,
          updatedAt: now,
        });
      }
    }
  );
}

export async function removeDemoData(tenantId = resolveTenantId()): Promise<number> {
  const now = new Date().toISOString();
  let removedCount = 0;

  await db.transaction(
    'rw',
    [
      db.products,
      db.suppliers,
      db.customers,
      db.categories,
      db.saleItems,
      db.stockMovements,
      db.settings,
    ],
    async () => {
      const demoProducts = await db.products
        .filter((p) => p.isDemo === true && belongsToTenant(p, tenantId))
        .toArray();
      const saleItems = await db.saleItems
        .filter((si) => belongsToTenant(si, tenantId))
        .toArray();
      const soldProductIds = new Set(saleItems.map((si) => si.productId));

      for (const prod of demoProducts) {
        if (soldProductIds.has(prod.id)) {
          await db.products.update(prod.id, {
            active: false,
            updatedAt: now,
          });
        } else {
          await db.products.delete(prod.id);
          await db.stockMovements.where('productId').equals(prod.id).delete();
          removedCount++;
        }
      }

      const demoSuppliers = await db.suppliers
        .filter((s) => s.isDemo === true && belongsToTenant(s, tenantId))
        .toArray();
      for (const sup of demoSuppliers) {
        await db.suppliers.delete(sup.id);
      }

      const demoCustomers = await db.customers
        .filter((c) => c.isDemo === true && belongsToTenant(c, tenantId))
        .toArray();
      for (const cust of demoCustomers) {
        if (cust.currentDebtCents === 0) {
          await db.customers.delete(cust.id);
        } else {
          await db.customers.update(cust.id, {active: false, updatedAt: now});
        }
      }

      const settings = await getTenantSettings(tenantId);
      if (settings) {
        await db.settings.update(settings.id, {
          demoInstalled: false,
          updatedAt: now,
        });
      }
    }
  );

  return removedCount;
}
