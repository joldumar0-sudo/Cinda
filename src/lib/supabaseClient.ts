import {createClient, type SupabaseClient} from '@supabase/supabase-js';

let cachedBrowserClient: SupabaseClient | null = null;
let cachedConfigKey = '';

export interface PublicAuthConfig {
  supabaseConfigured: boolean;
  authBrowserConfigured: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
}

export async function fetchPublicSupabaseConfig(
  fetchFn: typeof fetch = fetch
): Promise<PublicAuthConfig> {
  try {
    const res = await fetchFn('/api/auth/public-config');
    if (!res.ok) {
      return {
        supabaseConfigured: false,
        authBrowserConfigured: false,
        supabaseUrl: null,
        supabaseAnonKey: null,
      };
    }
    return (await res.json()) as PublicAuthConfig;
  } catch {
    return {
      supabaseConfigured: false,
      authBrowserConfigured: false,
      supabaseUrl: null,
      supabaseAnonKey: null,
    };
  }
}

export async function getBrowserSupabaseClient(
  fetchFn: typeof fetch = fetch
): Promise<SupabaseClient | null> {
  const cfg = await fetchPublicSupabaseConfig(fetchFn);
  if (!cfg.authBrowserConfigured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    return null;
  }
  const key = `${cfg.supabaseUrl}:${cfg.supabaseAnonKey.slice(0, 8)}`;
  if (!cachedBrowserClient || cachedConfigKey !== key) {
    cachedBrowserClient = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
      },
    });
    cachedConfigKey = key;
  }
  return cachedBrowserClient;
}
