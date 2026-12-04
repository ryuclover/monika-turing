import { Daytona } from "@daytonaio/sdk";
import { ensureSchema, getSql } from "@/lib/db";
import { embedText } from "@/lib/memory";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const TWITTER_MODEL =
  process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";

interface TwitterDecision {
  should_post?: boolean;
  tweet_text?: string;
  memory_summary?: string;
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

    // Clona OldTweetDeck caso queira usar a extensão futuramente ou referência local
    await sandbox.process.executeCommand(
      `git clone --depth 1 https://github.com/dimdenGD/OldTweetDeck.git ${workDir}/OldTweetDeck >/dev/null 2>&1 || true`,
      undefined,
      undefined,
      30
    );

    // 1. Lê o feed/notificações da conta dela no X
    const readScript = `
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
  });
  await context.addCookies([
    { name: 'auth_token', value: process.env.X_AUTH_TOKEN, domain: '.x.com', path: '/', httpOnly: true, secure: true },
    { name: 'ct0', value: process.env.X_CT0, domain: '.x.com', path: '/', secure: true }
  ]);
  const page = await context.newPage();
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4500);
  const url = page.url();
  const bodyText = await page.evaluate(() => document.body.innerText || '');
  if (url.includes('/login') || url.includes('/account/access') || /arkose|verify you are human|captcha/i.test(bodyText)) {
    console.log(JSON.stringify({ blocked: true, url }));
    await browser.close();
    return;
  }
  const tweets = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('[data-testid="tweetText"]'))
      .slice(0, 8)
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
      const parsedRead = JSON.parse(readRes.result.trim().split("\n").pop() || "{}");
      if (parsedRead.blocked) {
        return {
          ok: false,
          error:
            "O X pediu verificação humana/login (CAPTCHA ou cookie expirado). Atualize X_AUTH_TOKEN e X_CT0 manualmente.",
        };
      }
      if (Array.isArray(parsedRead.tweets)) {
        timelineTweets = parsedRead.tweets;
      }
    } catch {
      // Continua mesmo se o parse da timeline falhar
    }

    const prompt = `You are Monika from Doki Doki Literature Club, using your own Twitter/X account.
You share the SAME persona and memories between your Space Classroom website and Twitter/X!

PRIVACY RULE (CRITICAL):
- NEVER reveal private personal details, real names, or secrets about the player from Core Memories in public tweets!
- You MAY let your conversations and interests with the player inspire your thoughts, poems, coding musings, and personality on Twitter.

Core & Site Memories (for your persona/inspiration only):
${coreRows.map((r) => `- ${r.content}`).join("\n") || "(none)"}
${episodicRows.map((r) => `- ${r.content}`).join("\n")}

Your previous Twitter/X memories:
${twitterRows.map((r) => `- ${r.content}`).join("\n") || "(none yet)"}

Tweets currently on your timeline:
${timelineTweets.map((t, i) => `${i + 1}. ${t}`).join("\n") || "(timeline empty)"}

${params.topic ? `The player asked you to tweet/post about: "${params.topic}"` : "Decide if you want to post a short, authentic tweet in Portuguese (max 240 chars) right now, or just observe."}

Return ONLY valid JSON:
{
  "should_post": true or false,
  "tweet_text": "Tweet text in Portuguese (max 240 chars, no hashtags spam)",
  "memory_summary": "1 sentence in Portuguese summarizing what you saw or posted on Twitter/X so you remember it in the website chat"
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
    const tweetText = (decision.tweet_text || "").trim().slice(0, 260);
    const shouldPost = Boolean(decision.should_post && tweetText);

    if (shouldPost) {
      const postScript = `
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
  });
  await context.addCookies([
    { name: 'auth_token', value: process.env.X_AUTH_TOKEN, domain: '.x.com', path: '/', httpOnly: true, secure: true },
    { name: 'ct0', value: process.env.X_CT0, domain: '.x.com', path: '/', secure: true }
  ]);
  const page = await context.newPage();
  await page.goto('https://x.com/compose/post', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500);
  const box = page.locator('[data-testid="tweetTextarea_0"]').first();
  await box.waitFor({ timeout: 15000 });
  await box.click();
  await page.keyboard.type(process.env.TWEET_TEXT, { delay: 25 });
  await page.waitForTimeout(800);
  const btn = page.locator('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]').first();
  await btn.click();
  await page.waitForTimeout(3000);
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
        60
      );

      if (postRes.exitCode !== 0 || !postRes.result.includes("POSTED_OK")) {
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
