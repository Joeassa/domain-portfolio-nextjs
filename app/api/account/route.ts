import { NextResponse } from "next/server";
import { createAdminClient } from "../../../lib/supabase/admin";
import { createClient } from "../../../lib/supabase/server";

export async function DELETE() {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError) {
      console.error(`[account/delete] Authentication check failed: ${authError.message}`);
      return NextResponse.json({ message: "Could not verify your account. Try again shortly." }, { status: 503 });
    }
    if (!user) {
      return NextResponse.json({ message: "Sign in before deleting your account." }, { status: 401 });
    }

    const admin = createAdminClient();
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) throw error;
    return NextResponse.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The account could not be deleted.";
    console.error(`[account/delete] ${message}`);
    return NextResponse.json({ message: "The account could not be deleted. Check the server configuration and try again." }, { status: 500 });
  }
}
