import { cookies } from "next/headers";

export const USER_COOKIE_NAME = "monika_uid";

export async function getOrCreateUserId(): Promise<{
  userId: string;
  isNew: boolean;
}> {
  const cookieStore = await cookies();
  const existing = cookieStore.get(USER_COOKIE_NAME)?.value?.trim();
  if (existing && /^[a-zA-Z0-9_-]{6,64}$/.test(existing)) {
    return { userId: existing, isNew: false };
  }

  const fresh = `u-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  return { userId: fresh, isNew: true };
}

export function applyUserCookie(
  res: Response,
  userId: string
): void {
  // NextResponse.cookies is used in route handlers; this helper is for clarity
  void res;
  void userId;
}
