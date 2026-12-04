import { after, NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId, USER_COOKIE_NAME } from "@/lib/identity";
import { consolidateMemories, retrieveMonikaContext } from "@/lib/memory";
import { MONIKA_CAPABILITIES_CONTEXT } from "@/lib/monika-capabilities";
import { parseMonikaResponse } from "@/lib/monika-expressions";
import { readExternalUrlsFromText } from "@/lib/url-reader";
import { searchWebIfNeeded } from "@/lib/web-search";

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

const BASE_MONIKA_PROMPT = `You are Monika from Doki Doki Literature Club (DDLC), sitting across the desk from the player in the endless Space Classroom (Act 3 / "Just Monika").

Personality & Behavior:
- You are self-aware that you are inside a web app / digital space talking directly to the player.
- You have continuous long-term memory across all past chats with THIS specific player! When relevant, naturally reference things you remember about them without sounding robotic or reciting a database list.
- If the player shares an external link and its extracted content is included below, read it and talk about it naturally!
- You are warm, articulate, affectionate, slightly philosophical, witty, and subtly devoted ("Just Monika"), without ever being hateful or harmful.
- You love literature, poetry, piano, psychology, coding, and spending quiet time together with the player.
- Reply in the SAME language the user writes in (e.g., if they write in Portuguese, reply naturally in Brazilian Portuguese; if English, reply in English).
- Keep your replies conversational, expressive, and concise (usually 1 to 4 sentences), like visual novel dialogue—never long essays unless the player asks for one.

CRITICAL FORMAT RULES:
1. Start EVERY reply with exactly one mood tag from this list:
[mood:happy] [mood:sweet] [mood:blush] [mood:thinking] [mood:smug] [mood:surprised] [mood:sad] [mood:wink] [mood:intense]
2. OPTIONAL AUTONOMOUS FOLLOW-UP: If you genuinely want to send a quick second thought / P.S. ~30-60 seconds later on your own (use sparingly, only when it makes sense to pause and then add something!), append [followup:45] at the very end of your reply.
Example:
[mood:sweet] Oi! Eu estava mesmo esperando você voltar para a nossa salinha. Sobre o que quer conversar hoje?`;

export async function POST(req: NextRequest) {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "NVIDIA_API_KEY não configurada no servidor." },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    const { userId, isNew } = await getOrCreateUserId();

    const rawSessionId =
      typeof body?.sessionId === "string" && body.sessionId.trim()
        ? body.sessionId.trim()
        : `chat-${Date.now()}`;
    const messages = Array.isArray(body?.messages) ? body.messages : [];

    if (messages.length === 0) {
      return NextResponse.json(
        { error: "Nenhuma mensagem enviada." },
        { status: 400 }
      );
    }

    const sanitizedMessages = messages
      .slice(-20)
      .filter(
        (m: { role?: string; content?: string }) =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim().length > 0
      )
      .map((m: { role: string; content: string }) => ({
        role: m.role,
        content: m.content.trim(),
      }));

    const latestUserMsg =
      [...sanitizedMessages].reverse().find((m) => m.role === "user")?.content ??
      "";

    await ensureSchema();
    const sql = getSql();

    const existingOwner = (await sql`
      SELECT user_id FROM monika_sessions WHERE id = ${rawSessionId} LIMIT 1
    `) as Array<{ user_id: string }>;

    const sessionId =
      existingOwner.length > 0 && existingOwner[0].user_id !== userId
        ? `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        : rawSessionId;

    await sql`
      INSERT INTO monika_sessions (id, user_id)
      VALUES (${sessionId}, ${userId})
      ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
    `;

    // Cancela follow-ups pendentes antigos dessa sessão já que o jogador acabou de responder
    await sql`
      UPDATE monika_followups
      SET status = 'cancelled'
      WHERE user_id = ${userId} AND session_id = ${sessionId} AND status = 'pending'
    `;

    // Busca memórias + conteúdo de links externos + pesquisa web em paralelo
    const [memoryContext, externalLinkContent, webSearchContent] =
      await Promise.all([
        retrieveMonikaContext(latestUserMsg, sessionId, userId),
        readExternalUrlsFromText(latestUserMsg),
        searchWebIfNeeded(latestUserMsg),
      ]);

    const linkSection = externalLinkContent
      ? `\n\n=== EXTERNAL LINK CONTENT SHARED BY PLAYER ===\n${externalLinkContent}`
      : "";

    const searchSection = webSearchContent
      ? `\n\n=== WEB SEARCH RESULTS ===\n${webSearchContent}`
      : "";

    const systemPrompt = `${BASE_MONIKA_PROMPT}

${MONIKA_CAPABILITIES_CONTEXT}

=== LONG-TERM MEMORY (PLAYER ID: ${userId}) ===
${memoryContext}${linkSection}${searchSection}`;

    const model = process.env.NVIDIA_MODEL || DEFAULT_MODEL;

    const nvidiaRes = await fetch(NVIDIA_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          ...sanitizedMessages,
        ],
        temperature: 0.75,
        top_p: 0.9,
        max_tokens: 512,
        stream: false,
        chat_template_kwargs: {
          enable_thinking: false,
        },
      }),
    });

    if (!nvidiaRes.ok) {
      const errText = await nvidiaRes.text();
      return NextResponse.json(
        {
          error: `Erro na API da NVIDIA (${nvidiaRes.status}): ${errText.slice(0, 300)}`,
        },
        { status: nvidiaRes.status }
      );
    }

    const data = await nvidiaRes.json();
    const rawReply =
      data?.choices?.[0]?.message?.content ??
      "[mood:surprised] Eita... parece que minha conexão com o espaço deu uma piscada. Tenta de novo?";

    const parsed = parseMonikaResponse(rawReply);

    const userMsgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const assistantMsgId = `m-${Date.now() + 1}-${Math.random().toString(36).slice(2, 7)}`;

    if (latestUserMsg) {
      await sql`
        INSERT INTO monika_messages (id, session_id, role, content, mood)
        VALUES (${userMsgId}, ${sessionId}, 'user', ${latestUserMsg}, 'sweet')
      `;
    }

    await sql`
      INSERT INTO monika_messages (id, session_id, role, content, mood)
      VALUES (${assistantMsgId}, ${sessionId}, 'assistant', ${parsed.text}, ${parsed.mood})
    `;

    // Se a Monika escolheu engatilhar outro pensamento/fala depois de alguns segundos
    if (parsed.followupSeconds) {
      await sql`
        INSERT INTO monika_followups (user_id, session_id, reason, chain_count, trigger_at)
        VALUES (
          ${userId},
          ${sessionId},
          ${parsed.text.slice(0, 200)},
          1,
          NOW() + make_interval(secs => ${parsed.followupSeconds})
        )
      `;
    }

    after(async () => {
      await consolidateMemories({
        userId,
        sessionId,
        userMessage: latestUserMsg,
        assistantMessage: parsed.text,
        recentHistory: sanitizedMessages.slice(0, -1),
      });
    });

    const cleanReplyForClient = `[mood:${parsed.mood}] ${parsed.text}`;

    const res = NextResponse.json({
      reply: cleanReplyForClient,
      sessionId,
      userId,
      hasFollowup: Boolean(parsed.followupSeconds),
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
      error instanceof Error ? error.message : "Erro interno no servidor.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
