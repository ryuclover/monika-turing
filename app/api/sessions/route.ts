import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    await ensureSchema();
    const sql = getSql();

    const sessionId = req.nextUrl.searchParams.get("sessionId");

    const sessions = await sql`
      SELECT id, title, summary, updated_at
      FROM monika_sessions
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

    const activeId =
      sessionId || (sessions.length > 0 ? (sessions[0].id as string) : null);

    if (activeId) {
      messages = (await sql`
        SELECT id, role, content, mood, created_at
        FROM monika_messages
        WHERE session_id = ${activeId}
        ORDER BY created_at ASC
      `) as typeof messages;
    }

    return NextResponse.json({
      sessions,
      activeSessionId: activeId,
      messages,
    });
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
    const sessionId = req.nextUrl.searchParams.get("sessionId");
    if (!sessionId) {
      return NextResponse.json(
        { error: "sessionId obrigatório." },
        { status: 400 }
      );
    }

    await sql`DELETE FROM monika_sessions WHERE id = ${sessionId}`;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao apagar sessão.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
