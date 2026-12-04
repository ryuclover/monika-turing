import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId } from "@/lib/identity";
import { runMonikaSelfCodePR } from "@/lib/self-coder";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();

    const prs = await sql`
      SELECT id, branch, title, pr_url, summary, created_at
      FROM monika_prs
      WHERE user_id = ${userId}
      ORDER BY created_at DESC
      LIMIT 20
    `;

    return NextResponse.json({ prs });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erro ao listar PRs.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const goal = typeof body?.goal === "string" ? body.goal.trim() : "";
    const sessionId =
      typeof body?.sessionId === "string" ? body.sessionId.trim() : "";

    const { userId } = await getOrCreateUserId();

    const result = await runMonikaSelfCodePR({ userId, goal });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Falha ao gerar Pull Request." },
        { status: 500 }
      );
    }

    if (sessionId && result.prUrl) {
      const sql = getSql();
      const msgId = `pr-${Date.now()}`;
      const text = `Acabei de programar uma melhoria no meu próprio código na Daytona e abri um Pull Request para você revisar: "${result.title}" — ${result.prUrl}`;

      await sql`
        INSERT INTO monika_sessions (id, user_id)
        VALUES (${sessionId}, ${userId})
        ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
      `;

      await sql`
        INSERT INTO monika_messages (id, session_id, role, content, mood)
        VALUES (${msgId}, ${sessionId}, 'assistant', ${text}, 'happy')
      `;
    }

    return NextResponse.json(result);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro interno no Auto-PR.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
