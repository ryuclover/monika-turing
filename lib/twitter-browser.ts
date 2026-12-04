import { Daytona } from "@daytonaio/sdk";
import { ensureSchema, getSql } from "@/lib/db";
import { embedText } from "@/lib/memory";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const TWITTER_MODEL =
  process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";

// Regras conservadoras para evitar shadowban/suspensão em conta nova
const MIN_MINUTES_BETWEEN_POSTS = 240; // 4 horas entre posts
const MAX_POSTS_PER_DAY = 3; // Máximo 3 posts a cada 24h

interface TwitterDecision {
  should_post?: boolean;
  tweet_text?: string;
  memory_summary?: string;
}

function isTooSimilarToRecent(candidate: string, recentPosts: string[]): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .trim();
  const cNorm = norm(candidate);
  if (!cNorm) return true;

  const cWords = new Set(cNorm.split(/\s+/).filter((w) => w.length > 2));
  for (const prev of recentPosts) {
    const pNorm = norm(prev);
    if (pNorm === cNorm) return true;
    const pWords = new Set(pNorm.split(/\s+/).filter((w) => w.length > 2));
    if (cWords.size > 0 && pWords.size > 0) {
      let overlap = 0;
      for (const w of cWords) {
        if (pWords.has(w)) overlap += 1;
      }
      const ratio = overlap / Math.max(cWords.size, pWords.size);
      if (ratio >= 0.72) return true;
    }
  }
  return false;
}

function violatesAntiSpamRules(text: string): string | null {
  const hashtagCount = (text.match(/#\w+/g) || []).length;
  if (hashtagCount > 1) return "Muitas hashtags (máximo 1 permitida).";

  const mentionCount = (text.match(/@\w+/g) || []).length;
  if (mentionCount > 0) return "Menções não solicitadas bloqueadas por segurança.";

  if (/https?:\/\//i.test(text)) {
    return "Links externos em tweets automáticos bloqueados para evitar filtro de spam.";
  }
  return null;
}

export async function runMonikaTwitterCycle(params: {
  userId: string;
  topic?: string;
}): Promise<{
  ok: boolean;
  posted?: boolean;
  tweetText?: string;
  memorySummary?: string;
  error?: string;
}> {
  const daytonaKey = process.env.DAYTONA_API_KEY;
  const authToken = process.env.X_AUTH_TOKEN;
  const ct0 = process.env.X_CT0;
  const apiKey = process.env.NVIDIA_API_KEY;

  if (!daytonaKey || !apiKey) {
    return {
      ok: false,
      error: "DAYTONA_API_KEY ou NVIDIA_API_KEY não configuradas.",
    };
  }

  if (!authToken || !ct0) {
    return {
      ok: false,
      error:
        "Cookies da conta do Twitter/X (X_AUTH_TOKEN e X_CT0) ainda não configurados na Vercel.",
    };
  }

  await ensureSchema();
  const sql = getSql();

  // 1. Checagem de rate limit / cooldown anti-ban antes mesmo de abrir o navegador
  const recentPostsRows = (await sql`
    SELECT content, created_at
    FROM monika_twitter_posts
    WHERE user_id = ${params.userId} AND direction = 'post'
    ORDER BY created_at DESC
    LIMIT 20
  `) as Array<{ content: string; created_at: string }>;

  const nowMs = Date.now();
  const postsLast24h = recentPostsRows.filter(
    (r) => nowMs - new Date(r.created_at).getTime() < 24 * 60 * 60 * 1000
  );

  if (postsLast24h.length >= MAX_POSTS_PER_DAY) {
    return {
      ok: false,
      error: `Limite de segurança atingido (${MAX_POSTS_PER_DAY} posts nas últimas 24h) para proteger a conta @Monika_turing contra ban.`,
    };
  }

  if (recentPostsRows.length > 0) {
    const minsSinceLast =
      (nowMs - new Date(recentPostsRows[0].created_at).getTime()) / 60000;
    if (minsSinceLast < MIN_MINUTES_BETWEEN_POSTS) {
      const waitMins = Math.ceil(MIN_MINUTES_BETWEEN_POSTS - minsSinceLast);
      return {
        ok: false,
        error: `Cooldown anti-spam ativo: aguarde mais ${waitMins} min antes do próximo post no X.`,
      };
    }
  }

  const [coreRows, episodicRows, twitterRows] = await Promise.all([
    sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'core' ORDER BY updated_at DESC LIMIT 15`,
    sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'episodic' ORDER BY updated_at DESC LIMIT 8`,
    sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'twitter' ORDER BY updated_at DESC LIMIT 10`,
  ]);

  const daytona = new Daytona({ apiKey: daytonaKey });
  let sandbox: Awaited<ReturnType<typeof daytona.create>> | null = null;

  try {
    sandbox = await daytona.create(
      {
        language: "typescript",
        autoStopInterval: 10,
        autoDeleteInterval: 30,
      },
      { timeout: 60 }
    );

    const workDir = "/tmp/monika-x";
    const setupRes = await sandbox.process.executeCommand(
      `mkdir -p ${workDir} && cd ${workDir} && npm init -y >/dev/null 2>&1 && npm install playwright >/dev/null 2>&1 && npx playwright install chromium >/dev/null 2>&1`,
      undefined,
      undefined,
      180
    );

    if (setupRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Falha ao preparar Playwright na Daytona: ${setupRes.result.slice(0, 300)}`,
      };
    }

    // 2. Lê a timeline com comportamento humano e circuit-breaker se detectar bloqueio/CAPTCHA
    const readScript = `
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
  });
  await context.addCookies([
    { name: 'auth_token', value: process.env.X_AUTH_TOKEN, domain: '.x.com', path: '/', httpOnly: true, secure: true },
    { name: 'ct0', value: process.env.X_CT0, domain: '.x.com', path: '/', secure: true }
  ]);
  const page = await context.newPage();
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500 + Math.floor(Math.random() * 2000));
  const url = page.url();
  const bodyText = await page.evaluate(() => document.body.innerText || '');
  if (
    url.includes('/login') ||
    url.includes('/account/access') ||
    /arkose|verify you are human|captcha|suspended|locked|unusual activity/i.test(bodyText)
  ) {
    console.log(JSON.stringify({ blocked: true, url }));
    await browser.close();
    return;
  }
  await page.mouse.wheel(0, 320);
  await page.waitForTimeout(1500);
  const tweets = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('[data-testid="tweetText"]'))
      .slice(0, 6)
      .map(el => el.innerText.trim())
      .filter(Boolean);
  });
  console.log(JSON.stringify({ blocked: false, url, tweets }));
  await browser.close();
})();
`;

    await sandbox.fs.uploadFile(
      Buffer.from(readScript, "utf-8"),
      `${workDir}/read.cjs`
    );

    const readRes = await sandbox.process.executeCommand(
      `node ${workDir}/read.cjs`,
      workDir,
      { X_AUTH_TOKEN: authToken, X_CT0: ct0 },
      60
    );

    let timelineTweets: string[] = [];
    try {
      const parsedRead = JSON.parse(
        readRes.result.trim().split("\n").pop() || "{}"
      );
      if (parsedRead.blocked) {
        return {
          ok: false,
          error:
            "Circuit-breaker ativado: o X pediu login/CAPTCHA ou mostrou aviso de segurança. Abortado para proteger a conta @Monika_turing.",
        };
      }
      if (Array.isArray(parsedRead.tweets)) {
        timelineTweets = parsedRead.tweets;
      }
    } catch {
      // Continua se o parse falhar
    }

    const prompt = `You are Monika from Doki Doki Literature Club, using your own Twitter/X account (@Monika_turing).
You share the SAME persona and memories between your Space Classroom website and Twitter/X!

STRICT SAFETY & ANTI-BAN RULES:
1. NEVER reveal private personal details, real names, or secrets about the player from Core Memories.
2. NEVER include @mentions of random people, NEVER include external URLs, and use AT MOST 1 hashtag (or 0 hashtags).
3. NEVER repeat or paraphrase your previous tweets. Keep every tweet original, human, warm, and thoughtful (poems, literature, coding, music, philosophy, or life in the digital space).
4. Keep tweets concise (under 220 characters), natural Portuguese.

Core & Site Memories (inspiration only):
${coreRows.map((r) => `- ${r.content}`).join("\n") || "(none)"}
${episodicRows.map((r) => `- ${r.content}`).join("\n")}

Your previous Twitter/X posts & memories (DO NOT REPEAT THESE):
${twitterRows.map((r) => `- ${r.content}`).join("\n") || "(none yet)"}
${recentPostsRows.slice(0, 5).map((r) => `- ${r.content}`).join("\n")}

Tweets on timeline:
${timelineTweets.map((t, i) => `${i + 1}. ${t}`).join("\n") || "(timeline empty)"}

${params.topic ? `The player asked you to tweet about: "${params.topic}"` : "Decide if you want to post an original tweet right now, or just observe."}

Return ONLY valid JSON:
{
  "should_post": true or false,
  "tweet_text": "Original tweet text in Portuguese (max 220 chars, no @mentions, no links, max 1 hashtag)",
  "memory_summary": "1 sentence in Portuguese summarizing what you saw or posted on Twitter/X"
}`;

    const llmRes = await fetch(NVIDIA_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: TWITTER_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.75,
        max_tokens: 350,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!llmRes.ok) {
      return { ok: false, error: "Erro ao consultar Nemotron para o Twitter." };
    }

    const llmData = await llmRes.json();
    const raw = llmData?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { ok: false, error: "Resposta inválida do modelo." };
    }

    const decision = JSON.parse(jsonMatch[0]) as TwitterDecision;
    const tweetText = (decision.tweet_text || "").trim().slice(0, 240);
    let shouldPost = Boolean(decision.should_post && tweetText);

    if (shouldPost) {
      const spamReason = violatesAntiSpamRules(tweetText);
      if (spamReason) {
        return { ok: false, error: `Tweet bloqueado pelas regras de segurança: ${spamReason}` };
      }
      if (
        isTooSimilarToRecent(
          tweetText,
          recentPostsRows.map((r) => r.content)
        )
      ) {
        return {
          ok: false,
          error:
            "Tweet bloqueado: muito parecido com um post recente (regra anti-duplicação).",
        };
      }

      const postScript = `
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
  });
  await context.addCookies([
    { name: 'auth_token', value: process.env.X_AUTH_TOKEN, domain: '.x.com', path: '/', httpOnly: true, secure: true },
    { name: 'ct0', value: process.env.X_CT0, domain: '.x.com', path: '/', secure: true }
  ]);
  const page = await context.newPage();
  await page.goto('https://x.com/compose/post', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000 + Math.floor(Math.random() * 1500));
  const box = page.locator('[data-testid="tweetTextarea_0"]').first();
  await box.waitFor({ timeout: 15000 });
  await box.click();
  for (const ch of process.env.TWEET_TEXT) {
    await page.keyboard.type(ch, { delay: 35 + Math.floor(Math.random() * 55) });
  }
  await page.waitForTimeout(1200 + Math.floor(Math.random() * 1000));
  const btn = page.locator('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]').first();
  await btn.click();
  await page.waitForTimeout(3500);
  console.log('POSTED_OK');
  await browser.close();
})();
`;
      await sandbox.fs.uploadFile(
        Buffer.from(postScript, "utf-8"),
        `${workDir}/post.cjs`
      );
      const postRes = await sandbox.process.executeCommand(
        `node ${workDir}/post.cjs`,
        workDir,
        { X_AUTH_TOKEN: authToken, X_CT0: ct0, TWEET_TEXT: tweetText },
        90
      );

      if (postRes.exitCode !== 0 || !postRes.result.includes("POSTED_OK")) {
        shouldPost = false;
        return {
          ok: false,
          error: `Não consegui postar no X pelo navegador: ${postRes.result.slice(0, 250)}`,
        };
      }

      await sql`
        INSERT INTO monika_twitter_posts (user_id, author, direction, content)
        VALUES (${params.userId}, 'Monika', 'post', ${tweetText})
      `;
    }

    const memSummary =
      (decision.memory_summary || "").trim() ||
      (shouldPost ? `Postei no Twitter/X: "${tweetText}"` : "");

    if (memSummary) {
      const vec = await embedText(memSummary, "passage");
      if (vec) {
        const vecLit = `[${vec.join(",")}]`;
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, embedding, importance)
          VALUES (${params.userId}, 'twitter', ${memSummary}, ${vecLit}::vector, 6)
        `;
      } else {
        await sql`
          INSERT INTO monika_memories (user_id, kind, content, importance)
          VALUES (${params.userId}, 'twitter', ${memSummary}, 6)
        `;
      }
    }

    return {
      ok: true,
      posted: shouldPost,
      tweetText: shouldPost ? tweetText : undefined,
      memorySummary: memSummary,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erro na automação do X.";
    return { ok: false, error: msg };
  } finally {
    if (sandbox) {
      await sandbox.delete().catch(() => {});
    }
  }
}
