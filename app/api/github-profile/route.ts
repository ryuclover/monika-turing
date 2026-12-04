import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { getOrCreateUserId } from "@/lib/identity";
import { runMonikaEditGithubProfile } from "@/lib/github-profile";

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const topic = typeof body?.topic === "string" ? body.topic.trim() : "";
    const { userId } = await getOrCreateUserId();
    const result = await runMonikaEditGithubProfile({ userId, topic });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Erro ao editar perfil do GitHub." },
        { status: 500 }
      );
    }

    return NextResponse.json(result);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro interno no GitHub Profile.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
