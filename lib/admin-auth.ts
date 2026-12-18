import { redirect } from "next/navigation";
import { authorizeOperator, operatorPageFailurePath } from "@/lib/operator-auth";

/**
 * The operator's email, or null. It goes through the same decision as every admin page and API, so a customer's
 * Google sign-in never counts as an operator here.
 */
export async function getAdminEmail(): Promise<string | null> {
  const result = await authorizeOperator();
  return result.authorized ? result.identity.email : null;
}

export async function requireAdminAuth() {
  const result = await authorizeOperator();
  if (result.authorized) return result.identity;

  redirect(operatorPageFailurePath(result));
}
