-- ============================================================================
-- MERCEARIA PRO POS — Migration 002:
-- Supabase Auth Memberships, Plans (FREE/BASIC/PRO/PREMIUM), Notifications,
-- Email Logs, Technical Errors & Storage RLS
-- ============================================================================

-- 1. Extend licenses with product & storage quotas
ALTER TABLE public.licenses
  ADD COLUMN IF NOT EXISTS max_products INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN IF NOT EXISTS storage_mb INTEGER NOT NULL DEFAULT 512;

-- 2. Cloud user memberships linking Supabase Auth (auth.uid()) to tenant_id + role
CREATE TABLE IF NOT EXISTS public.cloud_memberships (
  id TEXT PRIMARY KEY,
  auth_user_id UUID NOT NULL,
  email TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'PROPRIETARIA', -- PROPRIETARIA | GESTOR | SUPERVISOR | CAIXA | ARMAZEM | VENDEDOR
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (auth_user_id, tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_memberships_auth_uid
  ON public.cloud_memberships (auth_user_id);

-- Helper: resolve tenant membership directly from Supabase auth.uid() when JWT claim not set
CREATE OR REPLACE FUNCTION app.user_belongs_to_tenant(target_tenant_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
AS $$
  SELECT (
    target_tenant_id = app.current_tenant_id()
    OR app.current_role() = 'SUPER_ADMIN'
    OR EXISTS (
      SELECT 1 FROM public.cloud_memberships m
      WHERE m.auth_user_id = auth.uid()
        AND m.tenant_id = target_tenant_id
        AND m.active = true
    )
  );
$$;

-- 3. Per-tenant email notification preferences & recipients
CREATE TABLE IF NOT EXISTS public.notification_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  recipients TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  backup_completed BOOLEAN NOT NULL DEFAULT false,
  backup_failed BOOLEAN NOT NULL DEFAULT true,
  sync_failed BOOLEAN NOT NULL DEFAULT true,
  low_stock BOOLEAN NOT NULL DEFAULT true,
  daily_summary BOOLEAN NOT NULL DEFAULT false,
  cash_close BOOLEAN NOT NULL DEFAULT true,
  new_device BOOLEAN NOT NULL DEFAULT true,
  suspicious_access BOOLEAN NOT NULL DEFAULT true,
  account_suspended BOOLEAN NOT NULL DEFAULT true,
  subscription_expiring BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Email delivery logs (tenant-scoped or PLATFORM for global technical alerts)
CREATE TABLE IF NOT EXISTS public.email_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL, -- ENVIADO_SMTP | SMTP_NAO_CONFIGURADO | ERRO
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_logs_tenant_created
  ON public.email_logs (tenant_id, created_at DESC);

-- 5. Global technical error monitoring (Super Admin observability without leaking store sales)
CREATE TABLE IF NOT EXISTS public.technical_errors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  device_id TEXT,
  source TEXT NOT NULL, -- BACKEND | SYNC | BACKUP | AUTH | CLIENT
  severity TEXT NOT NULL DEFAULT 'ERROR', -- WARN | ERROR | CRITICAL
  message TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_technical_errors_created
  ON public.technical_errors (created_at DESC);

-- 6. Enable RLS on new tables
ALTER TABLE public.cloud_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.technical_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS memberships_isolation ON public.cloud_memberships;
CREATE POLICY memberships_isolation ON public.cloud_memberships
  USING (auth_user_id = auth.uid() OR app.current_role() = 'SUPER_ADMIN')
  WITH CHECK (auth_user_id = auth.uid() OR app.current_role() = 'SUPER_ADMIN');

DROP POLICY IF EXISTS notification_settings_isolation ON public.notification_settings;
CREATE POLICY notification_settings_isolation ON public.notification_settings
  USING (app.user_belongs_to_tenant(tenant_id))
  WITH CHECK (app.user_belongs_to_tenant(tenant_id));

DROP POLICY IF EXISTS email_logs_isolation ON public.email_logs;
CREATE POLICY email_logs_isolation ON public.email_logs
  USING (app.user_belongs_to_tenant(tenant_id))
  WITH CHECK (app.user_belongs_to_tenant(tenant_id));

DROP POLICY IF EXISTS technical_errors_admin_only ON public.technical_errors;
CREATE POLICY technical_errors_admin_only ON public.technical_errors
  USING (app.current_role() = 'SUPER_ADMIN' OR (tenant_id IS NOT NULL AND app.user_belongs_to_tenant(tenant_id)))
  WITH CHECK (app.current_role() = 'SUPER_ADMIN' OR (tenant_id IS NOT NULL AND app.user_belongs_to_tenant(tenant_id)));

-- 7. Supabase Storage bucket for isolated tenant backup archives
INSERT INTO storage.buckets (id, name, public)
VALUES ('mercearia-backups', 'mercearia-backups', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS storage_tenant_backups ON storage.objects;
CREATE POLICY storage_tenant_backups ON storage.objects
  FOR ALL
  USING (
    bucket_id = 'mercearia-backups'
    AND (
      app.current_role() = 'SUPER_ADMIN'
      OR app.user_belongs_to_tenant((storage.foldername(name))[1])
    )
  )
  WITH CHECK (
    bucket_id = 'mercearia-backups'
    AND (
      app.current_role() = 'SUPER_ADMIN'
      OR app.user_belongs_to_tenant((storage.foldername(name))[1])
    )
  );
