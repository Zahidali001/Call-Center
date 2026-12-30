import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "@/lib/request-timeout";

type SupabaseOptions = NonNullable<Parameters<typeof createSupabaseClient>[2]>;

export function createClient(url: string, key: string, options: SupabaseOptions = {}) {
  return createSupabaseClient(url, key, {
    ...options,
    global: {
      ...(options.global ?? {}),
      fetch: fetchWithTimeout,
    },
  });
}
