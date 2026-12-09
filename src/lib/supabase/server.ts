import { createClient } from '@supabase/supabase-js';

/**
 * Cliente administrativo exclusivo do servidor (usa service_role).
 * NUNCA importar este arquivo em componentes Client ('use client').
 */
export function createSupabaseServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    return null;
  }

  return createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
