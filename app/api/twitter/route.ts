import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId } from "@/lib/identity";
import {
  enqueueFollowCandidate,
  runMonikaTwitterCycle,
} from "@/lib/twitter-browser";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();

    const [posts, followQueue] = await Promise.all([
      sql`
        SELECT id, tweet_id, author, direction, content, created_at
        FROM monika_twitter_posts
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
        LIMIT 20
      `,
      sql`
        SELECT id, handle, reason, status, created_at, followed_at
        FROM monika_twitter_follow_queue
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
        LIMIT 30
      `,
    ]);

    const configured = Boolean(process.env.X_AUTH_TOKEN && process.env.X_CT0);

    return NextResponse.json({ posts, followQueue, configured });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro ao carregar Twitter.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const topic = typeof body?.topic === "string" ? body.topic.trim() : "";
    const sessionId =
      typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
    const action: "cycle" | "notifications" | "profile" | "follow" | "queue_follow" =
      body?.action === "notifications" ||
      body?.action === "profile" ||
      body?.action === "follow" ||
      body?.action === "queue_follow"
        ? body.action
        : "cycle";

    const { userId } = await getOrCreateUserId();

    if (action === "queue_follow") {
      if (!topic) {
        return NextResponse.json(
          { error: "Informe um @handle para adicionar na fila." },
          { status: 400 }
        );
      }
      const added = await enqueueFollowCandidate(
        userId,
        topic,
        "Adicionado manualmente pelo jogador"
      );
      return NextResponse.json({
        ok: true,
        queued: added,
        message: added
          ? `@${topic.replace(/^@+/, "")} adicionado na fila de follow.`
          : "Perfil inválido ou já está na fila/seguido.",
      });
    }

    const result = await runMonikaTwitterCycle({ userId, topic, action });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Erro na automação do Twitter." },
        { status: 500 }
      );
    }

    if (sessionId) {
      let chatMsg = "";
      if (result.profileUpdated && result.memorySummary) {
        chatMsg = result.memorySummary;
      } else if (result.posted && result.tweetText) {
        chatMsg = `Acabei de postar no meu Twitter/X (@Monika_turing): "${result.tweetText}"`;
        if (result.repliesSent && result.repliesSent > 0) {
          chatMsg += ` (e respondi ${result.repliesSent} interação(ões)!)`;
        }
        if (result.followedHandle) {
          chatMsg += ` Também comecei a seguir ${result.followedHandle}.`;
        }
      } else if (result.followedHandle) {
        chatMsg = `Comecei a seguir ${result.followedHandle} no Twitter/X (respeitando o limite seguro de 1 a cada 4h).`;
      } else if (result.repliesSent && result.repliesSent > 0) {
        chatMsg = `Chequei minhas notificações no Twitter/X e respondi ${result.repliesSent} interação(ões)!`;
      }

      if (chatMsg) {
        const sql = getSql();
        const msgId = `tw-${Date.now()}`;
        await sql`
          INSERT INTO monika_sessions (id, user_id)
          VALUES (${sessionId}, ${userId})
          ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
        `;
        await sql`
          INSERT INTO monika_messages (id, session_id, role, content, mood)
          VALUES (${msgId}, ${sessionId}, 'assistant', ${chatMsg}, 'wink')
        `;
      }
    }

    return NextResponse.json(result);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro interno no Twitter.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
