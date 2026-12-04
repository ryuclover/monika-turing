import { cookies } from "next/headers";
import { NextRequest } from "next/server";

export const ADMIN_COOKIE_NAME = "monika_admin";

export async function isAdminAuthenticated(
  req?: NextRequest
): Promise<boolean> {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;

  if (req) {
    const headerKey = req.headers.get("x-admin-key")?.trim();
    if (headerKey && headerKey === secret) return true;
  }

  const cookieStore = await cookies();
  const cookieVal = cookieStore.get(ADMIN_COOKIE_NAME)?.value?.trim();
  return Boolean(cookieVal && cookieVal === secret);
}
