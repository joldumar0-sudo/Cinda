-- ============================================================================
-- MERCEARIA POS — Multi-Tenant Commercial SaaS Schema (PostgreSQL / Supabase)
-- ============================================================================
-- Execute this script once in the Supabase SQL Editor.
-- All operational tables enforce tenant_id isolation + Row-Level Security (RLS).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Context Helpers for Row-Level Security (RLS)
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS app;

CREATE OR REPLACE FUNCTION app.current_tenant_id()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')
    COALESCE(
      NULLIF(auth.jwt() ->> 'tenant_id', ''),
      ''
    );
$$;

-- Fix expression using COALESCE cleanly:
CREATE OR REPLACE FUNCTION app.current_tenant_id()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_tenant_id', true), ''),
    NULLIF(auth.jwt() ->> 'tenant_id', ''),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION app.current_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_role', true), ''),
    NULLIF(auth.jwt() ->> 'app_role', ''),
    ''
  );
$$;

-- ----------------------------------------------------------------------------
-- 2. Platform & Multi-Tenant Control Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.release_channels (
  id TEXT PRIMARY KEY, -- STABLE | PILOT | BETA | PINNED
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  auto_update BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.release_channels (id, name, description, auto_update)
VALUES
  ('STABLE', 'Estável (Produção)', 'Versões validadas para operação comercial diária.', true),
  ('PILOT', 'Piloto', 'Acesso antecipado controlado para lojas seleccionadas.', true),
  ('BETA', 'Beta', 'Versões experimentais de validação.', false),
  ('PINNED', 'Versão Fixada', 'Bloqueia actualizações automáticas para manter versão estável.', false)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.app_releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  channel_id TEXT NOT NULL REFERENCES public.release_channels(id),
  min_schema_version INTEGER NOT NULL DEFAULT 3,
  pre_update_backup_required BOOLEAN NOT NULL DEFAULT true,
  rollback_supported BOOLEAN NOT NULL DEFAULT true,
  release_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PUBLISHED', -- DRAFT | PUBLISHED | DEPRECATED | ROLLED_BACK
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.feature_flags (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled_by_default BOOLEAN NOT NULL DEFAULT false,
  min_plan TEXT NOT NULL DEFAULT 'BASIC', -- BASIC | PRO | BUSINESS
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.feature_flags (key, label, description, enabled_by_default, min_plan)
VALUES
  ('pos_multi_payment', 'Pagamento Misto no POS', 'Permite combinar numerário, M-Pesa, e-Mola e POS numa venda.', true, 'BASIC'),
  ('thermal_58mm', 'Impressão Térmica 58mm / 80mm / A4', 'Formatos múltiplos de recibos.', true, 'BASIC'),
  ('zip_encrypted_backup', 'Backups ZIP Encriptados (AES-256)', 'Exportação e restauro em ZIP com verificação SHA-256.', true, 'PRO'),
  ('cloud_sync', 'Sincronização Cloud Multi-Dispositivo', 'Sincronização incremental automática entre dispositivos.', true, 'PRO'),
  ('email_backup_alerts', 'Alertas de Backup por Email', 'Notificações de estado e falhas de backup.', false, 'PRO'),
  ('advanced_reports', 'Relatórios Avançados e Margens', 'Análise detalhada de lucro e giro de stock.', true, 'PRO'),
  ('multi_device', 'Múltiplos Terminais de Caixa', 'Operação simultânea em vários caixas/tablets.', true, 'BUSINESS')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.tenants (
  id TEXT PRIMARY KEY, -- e.g. MERC_0001
  code TEXT NOT NULL UNIQUE,
  commercial_name TEXT NOT NULL,
  legal_name TEXT NOT NULL DEFAULT '',
  logo_data_url TEXT,
  nuit TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'MT',
  language TEXT NOT NULL DEFAULT 'pt-MZ',
  theme TEXT NOT NULL DEFAULT 'light',
  primary_color TEXT NOT NULL DEFAULT '#047857',
  secondary_color TEXT NOT NULL DEFAULT '#0f172a',
  receipt_header_message TEXT NOT NULL DEFAULT '',
  receipt_footer_message TEXT NOT NULL DEFAULT 'Obrigado pela preferência! Volte sempre.',
  print_config TEXT NOT NULL DEFAULT '80mm',
  release_channel_id TEXT NOT NULL DEFAULT 'STABLE' REFERENCES public.release_channels(id),
  pinned_version TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tenant_feature_overrides (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL REFERENCES public.feature_flags(key) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, feature_key)
);

CREATE TABLE IF NOT EXISTS public.licenses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  plan TEXT NOT NULL DEFAULT 'TRIAL', -- BASIC | PRO | BUSINESS
  status TEXT NOT NULL DEFAULT 'TRIAL', -- TRIAL | ACTIVE | PAST_DUE | SUSPENDED | EXPIRED
  max_devices INTEGER NOT NULL DEFAULT 2,
  max_users INTEGER NOT NULL DEFAULT 5,
  offline_grace_days INTEGER NOT NULL DEFAULT 14,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  signature TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id)
);

CREATE TABLE IF NOT EXISTS public.devices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  device_fingerprint TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'web',
  app_version TEXT NOT NULL DEFAULT '2.0.0',
  device_token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | REVOKED | BLOCKED
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sync_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_fingerprint)
);

CREATE TABLE IF NOT EXISTS public.support_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'READ_DIAGNOSTICS',
  status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REVOKED | EXPIRED
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  approved_by_user_id TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_admin_credentials (
  id TEXT PRIMARY KEY DEFAULT 'singleton',
  passcode_hash TEXT,
  passcode_salt TEXT,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. Tenant-Scoped Operational Tables (Sync + Backups + Audit)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.categories (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  nuit TEXT NOT NULL DEFAULT '',
  contact_person TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  balance_payable_cents BIGINT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.products (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  internal_code TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL,
  cost_price_cents BIGINT NOT NULL DEFAULT 0,
  sale_price_cents BIGINT NOT NULL DEFAULT 0,
  quantity NUMERIC(14, 3) NOT NULL DEFAULT 0,
  min_stock NUMERIC(14, 3) NOT NULL DEFAULT 0,
  max_stock NUMERIC(14, 3),
  location TEXT NOT NULL DEFAULT '',
  supplier_id TEXT,
  expiry_date TEXT,
  favorite BOOLEAN NOT NULL DEFAULT false,
  active BOOLEAN NOT NULL DEFAULT true,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.customers (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  credit_limit_cents BIGINT,
  current_debt_cents BIGINT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  opened_at TIMESTAMPTZ NOT NULL,
  opened_by_user_id TEXT NOT NULL,
  opened_by_user_name TEXT NOT NULL,
  opening_float_cents BIGINT NOT NULL DEFAULT 0,
  opening_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  closed_at TIMESTAMPTZ,
  closed_by_user_id TEXT,
  closed_by_user_name TEXT,
  expected_closing_cents BIGINT,
  counted_closing_cents BIGINT,
  difference_cents BIGINT,
  closing_notes TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.cash_movements (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  cash_session_id TEXT NOT NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount_cents BIGINT NOT NULL,
  direction TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  reference_id TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.sales (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_number TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  customer_id TEXT,
  customer_name TEXT,
  cash_session_id TEXT,
  subtotal_cents BIGINT NOT NULL,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  discount_reason TEXT,
  discount_authorized_by_id TEXT,
  discount_authorized_by_name TEXT,
  discount_authorized_at TIMESTAMPTZ,
  total_cents BIGINT NOT NULL,
  total_cost_cents BIGINT NOT NULL DEFAULT 0,
  paid_cents BIGINT NOT NULL DEFAULT 0,
  change_cents BIGINT NOT NULL DEFAULT 0,
  debt_cents BIGINT NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL,
  notes TEXT,
  void_reason TEXT,
  voided_by TEXT,
  voided_at TIMESTAMPTZ,
  device_id TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sale_number)
);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  quantity NUMERIC(14, 3) NOT NULL,
  unit_cost_cents BIGINT NOT NULL,
  unit_price_cents BIGINT NOT NULL,
  subtotal_cents BIGINT NOT NULL,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sale_id TEXT,
  credit_transaction_id TEXT,
  customer_id TEXT,
  purchase_id TEXT,
  method TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  tendered_cents BIGINT NOT NULL,
  change_cents BIGINT NOT NULL DEFAULT 0,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  reference TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  sale_id TEXT NOT NULL,
  sale_number TEXT NOT NULL,
  initial_amount_cents BIGINT NOT NULL,
  paid_amount_cents BIGINT NOT NULL DEFAULT 0,
  balance_cents BIGINT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.credit_payments (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  credit_transaction_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  method TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  cash_session_id TEXT,
  notes TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.purchases (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  purchase_number TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  date TEXT NOT NULL,
  subtotal_cents BIGINT NOT NULL,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  total_cents BIGINT NOT NULL,
  paid_cents BIGINT NOT NULL DEFAULT 0,
  balance_payable_cents BIGINT NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL,
  notes TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, purchase_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  purchase_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  quantity NUMERIC(14, 3) NOT NULL,
  unit_cost_cents BIGINT NOT NULL,
  subtotal_cents BIGINT NOT NULL,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  date TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  cash_session_id TEXT,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  receipt_ref TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  type TEXT NOT NULL,
  quantity_delta NUMERIC(14, 3) NOT NULL,
  previous_stock NUMERIC(14, 3) NOT NULL,
  new_stock NUMERIC(14, 3) NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  reference_doc TEXT,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.store_settings (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  sync_version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  description TEXT NOT NULL,
  sync_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.sync_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  resolution TEXT NOT NULL DEFAULT 'APPLIED', -- APPLIED | DEDUPED | LWW_MERGED | DELTA_MERGED | CONFLICT_LOGGED
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  client_timestamp TIMESTAMPTZ NOT NULL,
  server_timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, operation_id)
);

CREATE TABLE IF NOT EXISTS public.backups (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  device_id TEXT,
  type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'CONCLUIDO',
  summary TEXT NOT NULL DEFAULT '',
  encrypted BOOLEAN NOT NULL DEFAULT false,
  checksum_sha256 TEXT,
  app_version TEXT,
  payload_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.backup_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  incremental_minutes INTEGER NOT NULL DEFAULT 5,
  daily_time TEXT NOT NULL DEFAULT '21:00',
  weekly_day INTEGER NOT NULL DEFAULT 0, -- 0 = Domingo
  notify_email TEXT NOT NULL DEFAULT '',
  alert_on_failure BOOLEAN NOT NULL DEFAULT true,
  last_incremental_at TIMESTAMPTZ,
  last_daily_at TIMESTAMPTZ,
  last_weekly_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 4. Performance Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_sync_log_tenant_id_id ON public.sync_log (tenant_id, id);
CREATE INDEX IF NOT EXISTS idx_sales_tenant_created ON public.sales (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_tenant_updated ON public.products (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_product ON public.stock_movements (tenant_id, product_id, created_at);
CREATE INDEX IF NOT EXISTS idx_backups_tenant_created ON public.backups (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON public.audit_logs (tenant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Enable Row-Level Security (RLS) on All Multi-Tenant Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_feature_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admin_credentials ENABLE ROW LEVEL SECURITY;

-- Policies for tenants table
DROP POLICY IF EXISTS tenant_isolation_tenants ON public.tenants;
CREATE POLICY tenant_isolation_tenants ON public.tenants
  USING (id = app.current_tenant_id() OR app.current_role() = 'SUPER_ADMIN')
  WITH CHECK (id = app.current_tenant_id() OR app.current_role() = 'SUPER_ADMIN');

-- Policies for platform_admin_credentials (SUPER_ADMIN only)
DROP POLICY IF EXISTS super_admin_only_creds ON public.platform_admin_credentials;
CREATE POLICY super_admin_only_creds ON public.platform_admin_credentials
  USING (app.current_role() = 'SUPER_ADMIN')
  WITH CHECK (app.current_role() = 'SUPER_ADMIN');

-- Macro-style uniform tenant isolation policy across all tenant_id tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tenant_feature_overrides',
    'licenses',
    'devices',
    'support_sessions',
    'users',
    'categories',
    'suppliers',
    'products',
    'customers',
    'cash_sessions',
    'cash_movements',
    'sales',
    'sale_items',
    'payments',
    'credit_transactions',
    'credit_payments',
    'purchases',
    'purchase_items',
    'expenses',
    'stock_movements',
    'store_settings',
    'audit_logs',
    'sync_log',
    'backups',
    'backup_settings'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
       USING (tenant_id = app.current_tenant_id() OR app.current_role() = ''SUPER_ADMIN'')
       WITH CHECK (tenant_id = app.current_tenant_id() OR app.current_role() = ''SUPER_ADMIN'');',
      tbl
    );
  END LOOP;
END $$;
