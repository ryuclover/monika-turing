import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId, USER_COOKIE_NAME } from "@/lib/identity";

export async function GET(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId, isNew } = await getOrCreateUserId();

    const memories = await sql`
      SELECT id, kind, content, importance, updated_at
      FROM monika_memories
      WHERE user_id = ${userId}
      ORDER BY kind ASC, updated_at DESC
      LIMIT 80
    `;

    const res = NextResponse.json({ memories });
    if (isNew) {
      res.cookies.set(USER_COOKIE_NAME, userId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
      });
    }
    return res;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao carregar memórias.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();
    const idParam = req.nextUrl.searchParams.get("id");
    const id = idParam ? Number(idParam) : NaN;

    if (!Number.isFinite(id)) {
      return NextResponse.json({ error: "ID inválido." }, { status: 400 });
    }

    await sql`
      DELETE FROM monika_memories
      WHERE id = ${id} AND user_id = ${userId}
    `;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao apagar memória.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
