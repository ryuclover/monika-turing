import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId } from "@/lib/identity";
import { runMonikaTwitterCycle } from "@/lib/twitter-browser";

export const maxDuration = 300;

export async function GET() {
  try {
    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();

    const posts = await sql`
      SELECT id, tweet_id, author, direction, content, created_at
      FROM monika_twitter_posts
      WHERE user_id = ${userId}
      ORDER BY created_at DESC
      LIMIT 20
    `;

    const configured = Boolean(process.env.X_AUTH_TOKEN && process.env.X_CT0);

    return NextResponse.json({ posts, configured });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro ao carregar Twitter.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const topic = typeof body?.topic === "string" ? body.topic.trim() : "";
    const sessionId =
      typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
    const action: "cycle" | "notifications" | "profile" =
      body?.action === "notifications" || body?.action === "profile"
        ? body.action
        : "cycle";

    const { userId } = await getOrCreateUserId();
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
          chatMsg += ` (e também respondi ${result.repliesSent} interação(ões) nas notificações!)`;
        }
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
