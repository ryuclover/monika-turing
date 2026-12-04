import { NextRequest, NextResponse } from "next/server";
import { getOrCreateUserId, USER_COOKIE_NAME } from "@/lib/identity";

function setCookie(res: NextResponse, userId: string) {
  res.cookies.set(USER_COOKIE_NAME, userId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

export async function GET() {
  const { userId, isNew } = await getOrCreateUserId();
  const res = NextResponse.json({ userId });
  if (isNew) setCookie(res, userId);
  return res;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const candidate = typeof body?.userId === "string" ? body.userId.trim() : "";

    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(candidate)) {
      return NextResponse.json(
        { error: "Código inválido (use de 6 a 64 letras, números, - ou _)." },
        { status: 400 }
      );
    }

    const res = NextResponse.json({ ok: true, userId: candidate });
    setCookie(res, candidate);
    return res;
  } catch {
    return NextResponse.json(
      { error: "Erro ao atualizar código de perfil." },
      { status: 400 }
    );
  }
}
