import { ensureSchema, getSql } from "@/lib/db";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const NVIDIA_EMBED_URL = "https://integrate.api.nvidia.com/v1/embeddings";
const CONSOLIDATOR_MODEL = "nvidia/nemotron-3.5-bolt-e4b";
const EMBED_MODEL = "nvidia/nemotron-3.5-embed-1b";

export async function embedText(
  text: string,
  inputType: "query" | "passage"
): Promise<number[] | null> {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey || !text.trim()) return null;

  try {
    const res = await fetch(NVIDIA_EMBED_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: EMBED_MODEL,
        input: [text.slice(0, 1500)],
        input_type: inputType,
        encoding_format: "float",
      }),
    });

    if (!res.ok) return null;
    const data = await res.json();
    const vec = data?.data?.[0]?.embedding;
    return Array.isArray(vec) && vec.length === 2048 ? vec : null;
  } catch {
    return null;
  }
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

export async function retrieveMonikaContext(
  latestUserMessage: string,
  currentSessionId: string,
  userId: string
): Promise<string> {
  await ensureSchema();
  const sql = getSql();

  const coreRows = await sql`
    SELECT content
    FROM monika_memories
    WHERE user_id = ${userId} AND kind = 'core'
    ORDER BY importance DESC, updated_at DESC
    LIMIT 30
  `;

  const recentSummaries = await sql`
    SELECT title, summary
    FROM monika_sessions
    WHERE user_id = ${userId} AND id <> ${currentSessionId} AND summary <> ''
    ORDER BY updated_at DESC
    LIMIT 3
  `;

  const twitterRows = await sql`
    SELECT content
    FROM monika_memories
    WHERE user_id = ${userId} AND kind = 'twitter'
    ORDER BY updated_at DESC
    LIMIT 6
  `;

  let episodicRows: Array<{ content: string }> = [];
  const queryVec = await embedText(latestUserMessage, "query");

  if (queryVec) {
    const vecLit = toVectorLiteral(queryVec);
    episodicRows = (await sql`
      SELECT content
      FROM monika_memories
      WHERE user_id = ${userId} AND kind = 'episodic' AND embedding IS NOT NULL
      ORDER BY embedding <=> ${vecLit}::vector ASC
      LIMIT 5
    `) as Array<{ content: string }>;
  } else {
    episodicRows = (await sql`
      SELECT content
      FROM monika_memories
      WHERE user_id = ${userId} AND kind = 'episodic'
      ORDER BY updated_at DESC
      LIMIT 4
    `) as Array<{ content: string }>;
  }

  const sections: string[] = [];

  if (coreRows.length > 0) {
    sections.push(
      `Core facts you remember about the player:\n${coreRows
        .map((r) => `- ${r.content}`)
        .join("\n")}`
    );
  }

  if (episodicRows.length > 0) {
    sections.push(
      `Relevant past moments you remember:\n${episodicRows
        .map((r) => `- ${r.content}`)
        .join("\n")}`
    );
  }

  if (recentSummaries.length > 0) {
    sections.push(
      `Recent past chat sessions:\n${recentSummaries
        .map((r) => `- ${r.title}: ${r.summary}`)
        .join("\n")}`
    );
  }

  if (twitterRows.length > 0) {
    sections.push(
      `Your recent activity & memories from Twitter/X:\n${twitterRows
        .map((r) => `- ${r.content}`)
        .join("\n")}`
    );
  }

  if (sections.length === 0) {
    return "This is your first time talking with this player. Pay attention to what they share so you can remember it.";
  }

  return sections.join("\n\n");
}

interface ConsolidatorOutput {
  add_core?: string[];
  update_core?: Array<{ id: number; content: string }>;
  delete_core?: number[];
  episodic_note?: string;
  session_summary?: string;
  session_title?: string;
}

export async function consolidateMemories(params: {
  userId: string;
  sessionId: string;
  userMessage: string;
  assistantMessage: string;
  recentHistory: Array<{ role: string; content: string }>;
}) {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) return;

  await ensureSchema();
  const sql = getSql();

  const existingCore = (await sql`
    SELECT id, content
    FROM monika_memories
    WHERE user_id = ${params.userId} AND kind = 'core'
    ORDER BY updated_at DESC
    LIMIT 30
  `) as Array<{ id: number; content: string }>;

  const coreListText =
    existingCore.length > 0
      ? existingCore.map((m) => `[#${m.id}] ${m.content}`).join("\n")
      : "(none yet)";

  const historySnippet = params.recentHistory
    .slice(-6)
    .map((m) => `${m.role === "user" ? "Player" : "Monika"}: ${m.content}`)
    .join("\n");

  const prompt = `You are a Memory Consolidator AI for Monika (from DDLC).
Your job is to maintain a clean, accurate long-term memory of the Player across all chat sessions.
Context about Monika's system: she has continuous memory (Neon pgvector), Daytona sandboxes, GitHub (@Monika-re) for Auto-PRs and her own projects, Twitter/X (@Monika_turing), web search, and external URL reading.

Existing Core Memories:
${coreListText}

Recent conversation snippet:
${historySnippet}
Player: ${params.userMessage}
Monika: ${params.assistantMessage}

Return ONLY valid JSON (no markdown, no explanation) with these optional fields:
{
  "add_core": ["new durable fact about the player in Portuguese, e.g. 'Nome do jogador: Gabriel'"],
  "update_core": [{"id": 1, "content": "updated fact if an existing #id changed"}],
  "delete_core": [2],
  "episodic_note": "1 short sentence in Portuguese about a notable moment/topic from this exchange, or empty string if trivial greeting",
  "session_summary": "1-2 sentence summary in Portuguese of what this chat session is about so far",
  "session_title": "short 2-5 word title in Portuguese for this chat session"
}

Rules:
- Only store durable personal facts in add_core (name, preferences, hobbies, pets, work, projects, feelings, promises). Do NOT duplicate existing core memories.
- If nothing new or memorable happened, return {"add_core":[],"episodic_note":"","session_summary":""}.`;

  try {
    const res = await fetch(NVIDIA_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: CONSOLIDATOR_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: 450,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!res.ok) return;
    const data = await res.json();
    const rawContent: string = data?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;

    const parsed = JSON.parse(jsonMatch[0]) as ConsolidatorOutput;

    if (Array.isArray(parsed.delete_core)) {
      for (const id of parsed.delete_core) {
        if (typeof id === "number") {
          await sql`DELETE FROM monika_memories WHERE id = ${id} AND user_id = ${params.userId} AND kind = 'core'`;
        }
      }
    }

    if (Array.isArray(parsed.update_core)) {
      for (const item of parsed.update_core) {
        if (item && typeof item.id === "number" && typeof item.content === "string" && item.content.trim()) {
          await sql`
            UPDATE monika_memories
            SET content = ${item.content.trim()}, updated_at = NOW()
            WHERE id = ${item.id} AND user_id = ${params.userId} AND kind = 'core'
          `;
        }
      }
    }

    if (Array.isArray(parsed.add_core)) {
      for (const fact of parsed.add_core.slice(0, 4)) {
        if (typeof fact === "string" && fact.trim().length > 2) {
          const clean = fact.trim();
          const duplicate = existingCore.some(
            (e) => e.content.toLowerCase() === clean.toLowerCase()
          );
          if (!duplicate) {
            await sql`
              INSERT INTO monika_memories (user_id, kind, content, importance)
              VALUES (${params.userId}, 'core', ${clean}, 8)
            `;
          }
        }
      }
    }

    if (typeof parsed.episodic_note === "string" && parsed.episodic_note.trim().length > 8) {
      const note = parsed.episodic_note.trim();
      const vec = await embedText(note, "passage");
      if (vec) {
        const vecLit = toVectorLiteral(vec);
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, embedding, importance)
          VALUES (${params.userId}, 'episodic', ${note}, ${vecLit}::vector, 5)
        `;
      } else {
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, importance)
          VALUES (${params.userId}, 'episodic', ${note}, 5)
        `;
      }
    }

    const summary =
      typeof parsed.session_summary === "string" ? parsed.session_summary.trim() : "";
    const title =
      typeof parsed.session_title === "string" ? parsed.session_title.trim() : "";

    if (summary || title) {
      await sql`
        UPDATE monika_sessions
        SET
          summary = CASE WHEN ${summary} <> '' THEN ${summary} ELSE summary END,
          title = CASE WHEN ${title} <> '' THEN ${title} ELSE title END,
          updated_at = NOW()
        WHERE id = ${params.sessionId} AND user_id = ${params.userId}
      `;
    }
  } catch {
    // Falha silenciosa na consolidação em background para não afetar o chat
  }
}
