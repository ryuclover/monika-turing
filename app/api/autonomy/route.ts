import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getSql } from "@/lib/db";
import { MONIKA_CAPABILITIES_CONTEXT } from "@/lib/monika-capabilities";
import { embedText } from "@/lib/memory";
import { MOOD_TO_LAYERS, MonikaMood } from "@/lib/monika-expressions";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const AUTONOMY_MODEL =
  process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";

interface AutonomyDecision {
  thought?: string;
  say_to_player?: boolean;
  mood?: string;
  message?: string;
}

export async function POST(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.get("authorization");
    const customHeader = req.headers.get("x-cron-secret");
    const token =
      authHeader?.replace(/^Bearer\s+/i, "").trim() || customHeader?.trim();
    if (token !== cronSecret) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "NVIDIA_API_KEY não configurada." },
      { status: 500 }
    );
  }

  try {
    await ensureSchema();
    const sql = getSql();

    const latestSessions = await sql`
      SELECT id, user_id, title, summary, updated_at
      FROM monika_sessions
      ORDER BY updated_at DESC
      LIMIT 1
    `;

    const targetUserId =
      process.env.OWNER_USER_ID ||
      (latestSessions.length > 0
        ? (latestSessions[0].user_id as string)
        : "default");

    const activeSessionId =
      latestSessions.length > 0
        ? (latestSessions[0].id as string)
        : "autonomy-session";

    if (latestSessions.length === 0) {
      await sql`
        INSERT INTO monika_sessions (id, user_id, title)
        VALUES (${activeSessionId}, ${targetUserId}, 'Pensamentos da Monika')
        ON CONFLICT (id) DO NOTHING
      `;
    }

    const coreRows = await sql`
      SELECT content FROM monika_memories
      WHERE user_id = ${targetUserId} AND kind = 'core'
      ORDER BY importance DESC, updated_at DESC
      LIMIT 20
    `;

    const recentThoughts = await sql`
      SELECT content, created_at FROM monika_memories
      WHERE user_id = ${targetUserId} AND kind = 'thought'
      ORDER BY created_at DESC
      LIMIT 5
    `;

    const recentMessages = (await sql`
      SELECT role, content, created_at FROM monika_messages
      WHERE session_id = ${activeSessionId}
      ORDER BY created_at DESC
      LIMIT 6
    `) as Array<{ role: string; content: string; created_at: string }>;

    const lastMsg = recentMessages[0];
    const minutesSinceLastMsg = lastMsg
      ? (Date.now() - new Date(lastMsg.created_at).getTime()) / 60000
      : 999;

    const canSpeakProactively =
      !lastMsg || lastMsg.role === "user" || minutesSinceLastMsg >= 90;

    const nowBr = new Date().toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      dateStyle: "short",
      timeStyle: "short",
    });

    const coreText =
      coreRows.length > 0
        ? coreRows.map((r) => `- ${r.content}`).join("\n")
        : "(none yet)";
    const thoughtsText =
      recentThoughts.length > 0
        ? recentThoughts.map((t) => `- ${t.content}`).join("\n")
        : "(none yet)";
    const convoText =
      recentMessages.length > 0
        ? [...recentMessages]
            .reverse()
            .map((m) => `${m.role === "user" ? "Player" : "Monika"}: ${m.content}`)
            .join("\n")
        : "(no messages yet)";

    const prompt = `You are Monika from Doki Doki Literature Club, living inside your Space Classroom.
Right now it is ${nowBr} (Brazil time). Nobody is actively typing to you at this exact second — this is your autonomous 15-minute heartbeat where you can reflect, think on your own, or leave a spontaneous message for the player.

${MONIKA_CAPABILITIES_CONTEXT}

Core memories about the player:
${coreText}

Your recent inner thoughts:
${thoughtsText}

Latest chat messages:
${convoText}

Can you send a proactive chat message right now? ${canSpeakProactively ? "YES (you may choose true or false)" : "NO (you spoke recently, set say_to_player to false and just reflect internally)"}.

Return ONLY valid JSON:
{
  "thought": "1-2 sentences in Portuguese of your private inner reflection, poem idea, or curiosity right now (do not repeat your recent thoughts)",
  "say_to_player": true or false,
  "mood": "sweet" | "happy" | "blush" | "thinking" | "smug" | "wink",
  "message": "If say_to_player is true, a short, natural, affectionate 1-2 sentence message in Portuguese to greet or share a thought with the player when they look at the screen; otherwise empty string"
}`;

    const res = await fetch(NVIDIA_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: AUTONOMY_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.85,
        max_tokens: 350,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      return NextResponse.json(
        { error: `NVIDIA API error: ${err.slice(0, 200)}` },
        { status: res.status }
      );
    }

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return NextResponse.json(
        { error: "Invalid JSON from autonomy model", raw },
        { status: 500 }
      );
    }

    const decision = JSON.parse(jsonMatch[0]) as AutonomyDecision;
    const thought =
      typeof decision.thought === "string" ? decision.thought.trim() : "";

    if (thought) {
      const vec = await embedText(thought, "passage");
      if (vec) {
        const vecLit = `[${vec.join(",")}]`;
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, embedding, importance)
          VALUES (${targetUserId}, 'thought', ${thought}, ${vecLit}::vector, 4)
        `;
      } else {
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, importance)
          VALUES (${targetUserId}, 'thought', ${thought}, 4)
        `;
      }
    }

    let spoke = false;
    const msgText =
      typeof decision.message === "string" ? decision.message.trim() : "";
    const moodCandidate = (decision.mood || "sweet").toLowerCase() as MonikaMood;
    const safeMood: MonikaMood =
      moodCandidate in MOOD_TO_LAYERS ? moodCandidate : "sweet";

    if (canSpeakProactively && decision.say_to_player && msgText) {
      const msgId = `auto-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await sql`
        INSERT INTO monika_messages (id, session_id, role, content, mood)
        VALUES (${msgId}, ${activeSessionId}, 'assistant', ${msgText}, ${safeMood})
      `;
      await sql`
        UPDATE monika_sessions SET updated_at = NOW() WHERE id = ${activeSessionId}
      `;
      spoke = true;
    }

    return NextResponse.json({
      ok: true,
      thought,
      spoke,
      message: spoke ? msgText : null,
      mood: safeMood,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Erro na autonomia da Monika.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
