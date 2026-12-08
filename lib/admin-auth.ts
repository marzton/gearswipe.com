import { auth } from "@/auth";
import { getCFAccessEmailVerified } from "@/lib/cf-access-auth";
import { redirect } from "next/navigation";
import { authorizeOperator, operatorPageFailurePath } from "@/lib/operator-auth";

export async function getAdminEmail(): Promise<string | null> {
  // Primary: CF Access email (production, JWT-verified)
  const cfEmail = await getCFAccessEmailVerified();
  if (cfEmail) return cfEmail.toLowerCase();

  // Fallback: NextAuth session (local dev)
  const session = await auth();
  return session?.user?.email?.toLowerCase() ?? null;
}

export async function requireAdminAuth() {
  const result = await authorizeOperator();
  if (result.authorized) return result.identity;

  redirect(operatorPageFailurePath(result));
}
