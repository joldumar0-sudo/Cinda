export enum UserRole {
  PROPRIETARIA = 'PROPRIETARIA',
  GESTOR = 'GESTOR',
  SUPERVISOR = 'SUPERVISOR',
  CAIXA = 'CAIXA',
  ARMAZEM = 'ARMAZEM',
  VENDEDOR = 'VENDEDOR',
}

export enum ProductUnit {
  UNIDADE = 'Unidade',
  KG = 'Kg',
  GRAMA = 'Grama',
  LITRO = 'Litro',
  MILILITRO = 'Mililitro',
  CAIXA = 'Caixa',
  PACOTE = 'Pacote',
  SACO = 'Saco',
  FARDO = 'Fardo',
  GARRAFA = 'Garrafa',
  LATA = 'Lata',
  DUZIA = 'Dúzia',
}

export enum PaymentMethod {
  DINHEIRO = 'DINHEIRO',
  MPESA = 'MPESA',
  EMOLA = 'EMOLA',
  CARTAO = 'CARTAO',
  MISTO = 'MISTO',
  CREDITO = 'CREDITO',
}

export enum SaleStatus {
  CONCLUIDA = 'CONCLUIDA',
  ANULADA = 'ANULADA',
}

export enum StockMovementType {
  STOCK_INICIAL = 'STOCK_INICIAL',
  COMPRA = 'COMPRA',
  VENDA = 'VENDA',
  DEVOLUCAO = 'DEVOLUCAO',
  AJUSTE_POSITIVO = 'AJUSTE_POSITIVO',
  AJUSTE_NEGATIVO = 'AJUSTE_NEGATIVO',
  DANIFICADO = 'DANIFICADO',
  EXPIRADO = 'EXPIRADO',
  PERDA = 'PERDA',
  TRANSFERENCIA = 'TRANSFERENCIA',
}

export enum CashSessionStatus {
  ABERTO = 'ABERTO',
  FECHADO = 'FECHADO',
}

export enum CashMovementType {
  VENDA_DINHEIRO = 'VENDA_DINHEIRO',
  ENTRADA_EXTRAORDINARIA = 'ENTRADA_EXTRAORDINARIA',
  DESPESA = 'DESPESA',
  REFORCO = 'REFORCO',
  RETIRADA = 'RETIRADA',
  PAGAMENTO_DIVIDA = 'PAGAMENTO_DIVIDA',
  PAGAMENTO_COMPRA = 'PAGAMENTO_COMPRA',
  AJUSTE = 'AJUSTE',
}

export enum CreditStatus {
  PENDENTE = 'PENDENTE',
  PARCIAL = 'PARCIAL',
  PAGO = 'PAGO',
}

export enum PurchaseStatus {
  PENDENTE = 'PENDENTE',
  PARCIALMENTE_PAGA = 'PARCIALMENTE_PAGA',
  PAGA = 'PAGA',
}

export enum ExpenseCategory {
  TRANSPORTE = 'Transporte',
  ENERGIA = 'Energia',
  AGUA = 'Água',
  RENDA = 'Renda',
  SALARIOS = 'Salários',
  COMUNICACAO = 'Comunicação',
  ALIMENTACAO = 'Alimentação',
  MANUTENCAO = 'Manutenção',
  IMPOSTOS = 'Impostos',
  OUTROS = 'Outros',
}

export enum SyncStatus {
  LOCAL = 'LOCAL',
  PENDENTE = 'PENDENTE',
  SINCRONIZADO = 'SINCRONIZADO',
}
