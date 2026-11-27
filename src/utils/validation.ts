import {z} from 'zod';
import {ExpenseCategory, ProductUnit, UserRole} from '../types/enums';

export const pinSchema = z
  .string()
  .regex(/^\d{4,8}$/, 'O PIN deve conter entre 4 e 8 dígitos numéricos.');

export const userSetupSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome completo.').max(80),
  pin: pinSchema,
  confirmPin: z.string(),
}).refine((data) => data.pin === data.confirmPin, {
  message: 'Os PINs não coincidem.',
  path: ['confirmPin'],
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome.').max(80),
  role: z.nativeEnum(UserRole),
  pin: pinSchema,
});

export const productSchema = z.object({
  name: z.string().trim().min(2, 'Nome do produto é obrigatório.').max(120),
  internalCode: z.string().trim().min(1, 'Código interno é obrigatório.').max(40),
  barcode: z.string().trim().max(60).optional().default(''),
  categoryId: z.string().min(1, 'Seleccione uma categoria.'),
  description: z.string().trim().max(300).optional().default(''),
  unit: z.nativeEnum(ProductUnit),
  costPriceMt: z.number().min(0, 'Preço de compra inválido.'),
  salePriceMt: z.number().positive('Preço de venda deve ser maior que zero.'),
  quantity: z.number().min(0, 'Quantidade não pode ser negativa.'),
  minStock: z.number().min(0, 'Stock mínimo inválido.'),
  maxStock: z.number().min(0).nullable().optional(),
  location: z.string().trim().max(60).optional().default(''),
  supplierId: z.string().nullable().optional(),
  expiryDate: z.string().nullable().optional(),
  favorite: z.boolean().optional().default(false),
});

export const customerSchema = z.object({
  name: z.string().trim().min(2, 'Nome do cliente é obrigatório.').max(100),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(200).optional().default(''),
  notes: z.string().trim().max(300).optional().default(''),
  creditLimitMt: z.number().min(0).nullable().optional(),
});

export const supplierSchema = z.object({
  name: z.string().trim().min(2, 'Nome do fornecedor é obrigatório.').max(120),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(200).optional().default(''),
  nuit: z.string().trim().max(30).optional().default(''),
  contactPerson: z.string().trim().max(100).optional().default(''),
  notes: z.string().trim().max(300).optional().default(''),
});

export const expenseSchema = z.object({
  description: z.string().trim().min(2, 'Descrição é obrigatória.').max(180),
  category: z.nativeEnum(ExpenseCategory),
  amountMt: z.number().positive('Valor deve ser superior a zero.'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.'),
  receiptRef: z.string().trim().max(80).optional().default(''),
});
