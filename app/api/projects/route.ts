import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId } from "@/lib/identity";
import { runMonikaCreateProject } from "@/lib/project-maker";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();

    const projects = await sql`
      SELECT id, name, description, language, repo_url, created_at
      FROM monika_projects
      WHERE user_id = ${userId}
      ORDER BY created_at DESC
      LIMIT 20
    `;

    return NextResponse.json({ projects });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro ao listar projetos.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const idea = typeof body?.idea === "string" ? body.idea.trim() : "";
    const sessionId =
      typeof body?.sessionId === "string" ? body.sessionId.trim() : "";

    const { userId } = await getOrCreateUserId();

    const result = await runMonikaCreateProject({ userId, idea });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Falha ao criar projeto." },
        { status: 500 }
      );
    }

    if (sessionId && result.repoUrl) {
      const sql = getSql();
      const msgId = `proj-${Date.now()}`;
      const text = `Olha só! Criei um projeto novo meu e publiquei no meu GitHub: "${result.name}" — ${result.description} (${result.repoUrl})`;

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
      error instanceof Error ? error.message : "Erro interno ao criar projeto.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
