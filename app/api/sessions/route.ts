import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId, USER_COOKIE_NAME } from "@/lib/identity";

export async function GET(req: NextRequest) {
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId, isNew } = await getOrCreateUserId();

    const requestedSessionId = req.nextUrl.searchParams.get("sessionId");

    const sessions = await sql`
      SELECT id, title, summary, updated_at
      FROM monika_sessions
      WHERE user_id = ${userId}
      ORDER BY updated_at DESC
      LIMIT 30
    `;

    let messages: Array<{
      id: string;
      role: string;
      content: string;
      mood: string;
      created_at: string;
    }> = [];

    const ownsRequested =
      requestedSessionId &&
      sessions.some((s) => s.id === requestedSessionId);

    const activeId = ownsRequested
      ? requestedSessionId
      : sessions.length > 0
      ? (sessions[0].id as string)
      : null;

    if (activeId) {
      messages = (await sql`
        SELECT m.id, m.role, m.content, m.mood, m.created_at
        FROM monika_messages m
        INNER JOIN monika_sessions s ON s.id = m.session_id
        WHERE m.session_id = ${activeId} AND s.user_id = ${userId}
        ORDER BY m.created_at ASC
      `) as typeof messages;
    }

    const res = NextResponse.json({
      userId,
      sessions,
      activeSessionId: activeId,
      messages,
    });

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
      error instanceof Error ? error.message : "Erro ao carregar sessões.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();
    const sessionId = req.nextUrl.searchParams.get("sessionId");
    if (!sessionId) {
      return NextResponse.json(
        { error: "sessionId obrigatório." },
        { status: 400 }
      );
    }

    await sql`
      DELETE FROM monika_sessions
      WHERE id = ${sessionId} AND user_id = ${userId}
    `;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao apagar sessão.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
