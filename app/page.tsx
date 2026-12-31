import AuthPanel from "./auth-panel";
import DashboardClient from "./dashboard-client";
import { getSupabasePublicConfig } from "../lib/supabase/config";
import { createClient } from "../lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ authError?: string | string[] }>;
}) {
  const params = await searchParams;
  const authError = params.authError === "email-link";
  const config = getSupabasePublicConfig();
  if (!config) return <AuthPanel configured={false} authError={authError} />;

  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error && error.name !== "AuthSessionMissingError") {
    throw new Error(`Could not verify the current account: ${error.message}`);
  }
  if (!user) return <AuthPanel configured authError={authError} />;

  return <DashboardClient userId={user.id} userEmail={user.email ?? ""} />;
}
