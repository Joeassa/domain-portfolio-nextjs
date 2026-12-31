"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "./database.types";
import { requireSupabasePublicConfig } from "./config";

export function createClient() {
  const { url, key } = requireSupabasePublicConfig();
  return createBrowserClient<Database>(url, key);
}
