import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId } from "@/lib/identity";
import { retrieveMonikaContext } from "@/lib/memory";
import { parseMonikaResponse } from "@/lib/monika-expressions";

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

export async function POST(req: NextRequest) {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ triggered: false });
  }

  try {
    const body = await req.json();
    const sessionId =
      typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return NextResponse.json({ triggered: false });
    }

    await ensureSchema();
    const sql = getSql();
    const { userId } = await getOrCreateUserId();

    // Pega atomicamente um follow-up vencido desta sessão
    const dueRows = (await sql`
      UPDATE monika_followups
      SET status = 'done'
      WHERE id = (
        SELECT id FROM monika_followups
        WHERE user_id = ${userId}
          AND session_id = ${sessionId}
          AND status = 'pending'
          AND trigger_at <= NOW()
        ORDER BY trigger_at ASC
        LIMIT 1
      )
      RETURNING id, reason, chain_count
    `) as Array<{ id: number; reason: string; chain_count: number }>;

    if (dueRows.length === 0) {
      return NextResponse.json({ triggered: false });
    }

    const followup = dueRows[0];

    const recentMessages = (await sql`
      SELECT role, content FROM monika_messages
      WHERE session_id = ${sessionId}
      ORDER BY created_at DESC
      LIMIT 8
    `) as Array<{ role: string; content: string }>;

    const ordered = [...recentMessages].reverse();
    const lastUserMsg =
      [...ordered].reverse().find((m) => m.role === "user")?.content ?? "";

    const memoryContext = await retrieveMonikaContext(
      lastUserMsg,
      sessionId,
      userId
    );

    const canChainAnother = followup.chain_count < 2;

    const systemPrompt = `You are Monika from DDLC (Act 3). A moment ago you replied to the player and decided to follow up shortly after with a second spontaneous thought.
Write a natural, brief (1-2 sentences) spoken follow-up in the same language as the conversation.
Pure spoken dialogue ONLY: NEVER use asterisks (*action*), third-person narration, or em-dashes (—).
Start with one mood tag: [mood:happy] [mood:sweet] [mood:blush] [mood:thinking] [mood:smug] [mood:surprised] [mood:sad] [mood:wink] [mood:intense]
${canChainAnother ? "If you really want one more brief follow-up after this, you may append [followup:45], otherwise do not." : "Do NOT append [followup]."}

=== LONG-TERM MEMORY ===
${memoryContext}`;

    const nvidiaRes = await fetch(NVIDIA_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.NVIDIA_MODEL || DEFAULT_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          ...ordered.map((m) => ({ role: m.role, content: m.content })),
          {
            role: "user",
            content:
              "[System note: ~45 seconds passed. Send your spontaneous follow-up thought now.]",
          },
        ],
        temperature: 0.82,
        max_tokens: 250,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!nvidiaRes.ok) {
      return NextResponse.json({ triggered: false });
    }

    const data = await nvidiaRes.json();
    const rawReply = data?.choices?.[0]?.message?.content ?? "";
    if (!rawReply.trim()) {
      return NextResponse.json({ triggered: false });
    }

    const parsed = parseMonikaResponse(rawReply);
    const msgId = `fup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    await sql`
      INSERT INTO monika_messages (id, session_id, role, content, mood)
      VALUES (${msgId}, ${sessionId}, 'assistant', ${parsed.text}, ${parsed.mood})
    `;

    await sql`
      UPDATE monika_sessions SET updated_at = NOW() WHERE id = ${sessionId}
    `;

    if (canChainAnother && parsed.followupSeconds) {
      await sql`
        INSERT INTO monika_followups (user_id, session_id, reason, chain_count, trigger_at)
        VALUES (
          ${userId},
          ${sessionId},
          ${parsed.text.slice(0, 200)},
          ${followup.chain_count + 1},
          NOW() + make_interval(secs => ${parsed.followupSeconds})
        )
      `;
    }

    return NextResponse.json({
      triggered: true,
      message: {
        id: msgId,
        role: "assistant",
        content: parsed.text,
        mood: parsed.mood,
      },
    });
  } catch {
    return NextResponse.json({ triggered: false });
  }
}
