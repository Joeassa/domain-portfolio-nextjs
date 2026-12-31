import AuthPanel from "../auth-panel";
import ResetPasswordClient from "../reset-password-client";
import { getSupabasePublicConfig } from "../../lib/supabase/config";

export default function ResetPasswordPage() {
  if (!getSupabasePublicConfig()) return <AuthPanel configured={false} />;
  return <ResetPasswordClient />;
}
