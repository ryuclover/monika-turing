import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";

export async function GET() {
  try {
    await ensureSchema();
    const sql = getSql();

    const memories = await sql`
      SELECT id, kind, content, importance, updated_at
      FROM monika_memories
      ORDER BY kind ASC, updated_at DESC
      LIMIT 80
    `;

    return NextResponse.json({ memories });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao carregar memórias.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await ensureSchema();
    const sql = getSql();
    const idParam = req.nextUrl.searchParams.get("id");
    const id = idParam ? Number(idParam) : NaN;

    if (!Number.isFinite(id)) {
      return NextResponse.json({ error: "ID inválido." }, { status: 400 });
    }

    await sql`DELETE FROM monika_memories WHERE id = ${id}`;
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro ao apagar memória.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
