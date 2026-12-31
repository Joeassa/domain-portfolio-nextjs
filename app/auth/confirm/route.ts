import type { EmailOtpType } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "../../../lib/supabase/server";

const EMAIL_OTP_TYPES: EmailOtpType[] = ["signup", "invite", "magiclink", "recovery", "email_change", "email"];

export async function GET(request: NextRequest) {
  const tokenHash = request.nextUrl.searchParams.get("token_hash");
  const type = request.nextUrl.searchParams.get("type");
  const destination = request.nextUrl.searchParams.get("next") ?? "/";
  let safeDestination = new URL("/", request.url);
  try {
    const resolvedDestination = new URL(destination, request.url);
    if (resolvedDestination.origin === request.nextUrl.origin) safeDestination = resolvedDestination;
  } catch {
    // Invalid redirect targets fall back to the app root.
  }

  if (!tokenHash || !type || !EMAIL_OTP_TYPES.includes(type as EmailOtpType)) {
    return NextResponse.redirect(new URL("/?authError=email-link", request.url));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
  if (error) {
    console.error(`[auth/confirm] Email verification failed: ${error.message}`);
    return NextResponse.redirect(new URL("/?authError=email-link", request.url));
  }

  return NextResponse.redirect(safeDestination);
}
