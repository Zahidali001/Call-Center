import {
  createClient as createSupabaseClient,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { fetchWithTimeout } from "@/lib/request-timeout";

let supabaseClient: SupabaseClient | null = null;

export function createClient(): SupabaseClient {
  if (supabaseClient) return supabaseClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error("Supabase environment variables are missing.");
  }

   supabaseClient = createSupabaseClient(url, anonKey, {
     global: { fetch: fetchWithTimeout },
   });

  return supabaseClient;
}

/*
  Lazy client:
  prevents Supabase from being created during Next.js module evaluation
  / static prerendering.
*/
export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, property) {
    const client = createClient();
    const value = client[property as keyof SupabaseClient];

    if (typeof value === "function") {
      return value.bind(client);
    }

    return value;
  },
});
