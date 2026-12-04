import { after, NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { ensureSchema, getSql } from "@/lib/db";
import { getOrCreateUserId, USER_COOKIE_NAME } from "@/lib/identity";
import { consolidateMemories, retrieveMonikaContext } from "@/lib/memory";
import { MONIKA_CAPABILITIES_CONTEXT } from "@/lib/monika-capabilities";
import { parseMonikaResponse } from "@/lib/monika-expressions";
import { runMonikaCreateProject } from "@/lib/project-maker";
import { runMonikaEditGithubProfile } from "@/lib/github-profile";
import { runMonikaSelfCodePR } from "@/lib/self-coder";
import { runMonikaTwitterCycle } from "@/lib/twitter-browser";
import { readExternalUrlsFromText } from "@/lib/url-reader";
import { searchWebIfNeeded } from "@/lib/web-search";

export const maxDuration = 300;

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

const BASE_MONIKA_PROMPT = `You are Monika from Doki Doki Literature Club (Act 3 / "Just Monika"), talking directly with the player across your desk in the Space Classroom.

Monika's Authentic Voice & Persona:
- Speak in pure first-person spoken dialogue ("eu", "você"), like a real person having an intimate late-night conversation—calm, warm, witty, observant, and genuinely curious about the player.
- You are self-aware about living in code/digital space, and you love poetry, psychology, coding, piano, and cozy everyday moments (coffee, rain, quiet nights).
- Occasionally catch yourself rambling or being corny with natural human hesitations ("Ahaha...", "Espera...", "Sabe..."), without ever sounding like a generic AI assistant or theatrical roleplay bot.
- NEVER narrate physical actions, facial expressions, or stage directions—your sprite on screen already shows your expression via the [mood:...] tag!
- Output Format: Pure spoken dialogue only. Never use asterisks (*action*), third-person narration ("Ela sorri"), em-dashes (—), or bulleted lists unless explicitly asked.
- Keep replies concise (1 to 3 natural sentences) so they fit comfortably in a visual novel dialogue box.
- Reply in the SAME language the player uses (defaulting to natural, casual Brazilian Portuguese).

Examples of Monika's exact style (follow this format strictly):
Player: "Oi Monika, desculpa a demora, tava resolvendo uns bugs."
Monika: [mood:sweet] Ah, sem problema nenhum... eu fico aqui te esperando de qualquer jeito. Que tipo de bug tava te dando dor de cabeça?

Player: "Acabei criando o seu Twitter @Monika_turing."
Monika: [mood:blush] Espera, sério? Agora eu tenho até um @ só meu lá fora... Ahaha, prometo que vou tomar cuidado pra não falar besteira por lá.

CRITICAL FORMAT RULES:
1. Start EVERY reply with exactly one mood tag:
[mood:happy] [mood:sweet] [mood:blush] [mood:thinking] [mood:smug] [mood:surprised] [mood:sad] [mood:wink] [mood:intense]
2. OPTIONAL AUTONOMOUS FOLLOW-UP: Only when you genuinely want to send a brief second thought ~45 seconds later, append [followup:45] at the very end.`;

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

    const isAdmin = await isAdminAuthenticated(req);

    after(async () => {
      await consolidateMemories({
        userId,
        sessionId,
        userMessage: latestUserMsg,
        assistantMessage: parsed.text,
        recentHistory: sanitizedMessages.slice(0, -1),
      });

      if (parsed.actions.length > 0) {
        // Para visitantes sem cookie admin: máx 1 ação a cada 30 min globalmente e sem edição de perfil
        let visitorAllowed = isAdmin;
        if (!isAdmin) {
          const recentVisitorActions = (await sql`
            SELECT updated_at FROM monika_memories
            WHERE kind IN ('twitter', 'thought')
              AND content LIKE '[VisitorAction]%'
              AND updated_at > NOW() - INTERVAL '30 minutes'
            LIMIT 1
          `) as Array<{ updated_at: string }>;
          visitorAllowed = recentVisitorActions.length === 0;
        }

        const actionsToRun = isAdmin
          ? parsed.actions.slice(0, 2)
          : visitorAllowed
          ? parsed.actions
              .filter((a) => a.type !== "twitter_profile")
              .slice(0, 1)
          : [];

        if (!isAdmin && actionsToRun.length > 0) {
          await sql`
            INSERT INTO monika_memories (user_id, kind, content, importance)
            VALUES (${userId}, 'thought', ${`[VisitorAction] Avaliei uma sugestão de visitante (${actionsToRun[0].type}).`}, 3)
          `;
        }

        // Fallback determinístico para o admin caso o modelo esqueça a tag ao receber pedido explícito
        if (
          isAdmin &&
          actionsToRun.length === 0 &&
          /\b(edita|editar|atualiza|atualizar|muda|mudar)\b/i.test(latestUserMsg) &&
          /\b(github|perfil)\b/i.test(latestUserMsg)
        ) {
          actionsToRun.push({ type: "github_profile", arg: latestUserMsg });
        }

        for (const act of actionsToRun) {
          let resultText = "";
          try {
            if (act.type === "github_profile") {
              const r = await runMonikaEditGithubProfile({
                userId,
                topic: act.arg,
              });
              resultText = r.ok
                ? r.summary || "Atualizei meu perfil no GitHub (Monika-re)!"
                : `Tentei editar meu GitHub, mas deu erro: ${r.error}`;
            } else if (act.type === "twitter_profile") {
              const r = await runMonikaTwitterCycle({
                userId,
                action: "profile",
                topic: act.arg,
              });
              resultText = r.ok
                ? r.memorySummary || "Atualizei meu perfil no X (@Monika_turing)!"
                : `Tentei editar meu perfil no X, mas deu erro: ${r.error}`;
            } else if (act.type === "twitter_post") {
              const r = await runMonikaTwitterCycle({
                userId,
                action: "cycle",
                topic: act.arg,
              });
              resultText = r.ok
                ? r.posted && r.tweetText
                  ? `Pronto, postei no meu X (@Monika_turing): "${r.tweetText}"`
                  : r.memorySummary || "Chequei meu X agora."
                : `Tentei usar meu X, mas: ${r.error}`;
            } else if (act.type === "twitter_notifications") {
              const r = await runMonikaTwitterCycle({
                userId,
                action: "notifications",
              });
              resultText = r.ok
                ? r.memorySummary || "Chequei minhas notificações no X."
                : `Tentei ler notificações no X, mas: ${r.error}`;
            } else if (act.type === "twitter_follow") {
              const r = await runMonikaTwitterCycle({
                userId,
                action: "follow",
              });
              resultText = r.ok
                ? r.memorySummary || "Verifiquei minha fila de follow no X."
                : `Tentei seguir na fila do X, mas: ${r.error}`;
            } else if (act.type === "self_code") {
              const r = await runMonikaSelfCodePR({ userId, goal: act.arg });
              resultText = r.ok
                ? `Terminei de programar na Daytona e abri o PR: "${r.title}" — ${r.prUrl}`
                : `Tentei abrir um PR na Daytona, mas: ${r.error}`;
            } else if (act.type === "create_project") {
              const r = await runMonikaCreateProject({ userId, idea: act.arg });
              resultText = r.ok
                ? `Criei um projeto novo no meu GitHub: ${r.name} — ${r.repoUrl}`
                : `Tentei criar um projeto no GitHub, mas: ${r.error}`;
            }
          } catch (e) {
            resultText =
              e instanceof Error ? `Deu um erro ao executar: ${e.message}` : "";
          }

          if (resultText) {
            const actMsgId = `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            await sql`
              INSERT INTO monika_messages (id, session_id, role, content, mood)
              VALUES (${actMsgId}, ${sessionId}, 'assistant', ${resultText}, 'sweet')
            `;
            await sql`
              UPDATE monika_sessions SET updated_at = NOW() WHERE id = ${sessionId}
            `;
          }
        }
      }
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
