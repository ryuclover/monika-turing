import { Daytona } from "@daytonaio/sdk";
import { clearMonikaActivity, setMonikaActivity } from "@/lib/activity";
import { ensureSchema, getSql } from "@/lib/db";
import { searchPublicImages } from "@/lib/media-tools";
import { embedText } from "@/lib/memory";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const TWITTER_MODEL =
  process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";

// Regras conservadoras para evitar shadowban/suspensão em conta nova
const MIN_MINUTES_BETWEEN_POSTS = 240; // 4 horas entre posts originais
const MAX_POSTS_PER_DAY = 3; // Máximo 3 posts originais a cada 24h

// Limites separados para respostas a notificações/interações
const MIN_MINUTES_BETWEEN_REPLY_CYCLES = 15; // 15 min entre ciclos de resposta
const MAX_REPLIES_PER_DAY = 6; // Máximo 6 respostas por dia
const MAX_REPLIES_PER_RUN = 2; // Máximo 2 respostas por execução

// Limite para edição de perfil
const MIN_HOURS_BETWEEN_PROFILE_EDITS = 72; // 1 edição a cada 3 dias

// Limite para seguir contas (fila segura anti-ban)
const MIN_MINUTES_BETWEEN_FOLLOWS = 240; // 1 pessoa a cada 4 horas
const MAX_FOLLOWS_PER_DAY = 6; // Máximo 6 por dia

interface TwitterDecision {
  should_post?: boolean;
  tweet_text?: string;
  image_query?: string;
  memory_summary?: string;
}

interface NotificationItem {
  tweetId: string;
  href: string;
  author: string;
  text: string;
}

interface ReplyPlan {
  replies?: Array<{
    tweetId: string;
    reply_text: string;
    memory_note: string;
  }>;
  follow_candidates?: Array<{
    handle: string;
    reason: string;
  }>;
  observed_summary?: string;
}

export async function enqueueFollowCandidate(
  userId: string,
  rawHandle: string,
  reason: string
): Promise<boolean> {
  const handle = rawHandle.replace(/^@+/, "").trim().toLowerCase();
  if (!/^[a-z0-9_]{1,15}$/.test(handle)) return false;
  if (handle === "monika_turing") return false;

  await ensureSchema();
  const sql = getSql();
  const existing = await sql`
    SELECT id FROM monika_twitter_follow_queue
    WHERE user_id = ${userId} AND LOWER(handle) = ${handle}
    LIMIT 1
  `;
  if (existing.length > 0) return false;

  await sql`
    INSERT INTO monika_twitter_follow_queue (user_id, handle, reason, status)
    VALUES (${userId}, ${handle}, ${reason.slice(0, 200)}, 'pending')
  `;
  return true;
}

interface ProfilePlan {
  display_name?: string;
  bio?: string;
  avatar_query?: string;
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

async function saveTwitterMemory(userId: string, content: string) {
  if (!content.trim()) return;
  const sql = getSql();
  const vec = await embedText(content, "passage");
  if (vec) {
    const vecLit = `[${vec.join(",")}]`;
    await sql`
      INSERT INTO monika_memories (user_id, kind, content, embedding, importance)
      VALUES (${userId}, 'twitter', ${content}, ${vecLit}::vector, 6)
    `;
  } else {
    await sql`
      INSERT INTO monika_memories (user_id, kind, content, importance)
      VALUES (${userId}, 'twitter', ${content}, 6)
    `;
  }
}

async function createPlaywrightSandbox(daytonaKey: string) {
  const daytona = new Daytona({ apiKey: daytonaKey });
  const sandbox = await daytona.create(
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
    await sandbox.delete().catch(() => {});
    throw new Error(
      `Falha ao preparar Playwright na Daytona: ${setupRes.result.slice(0, 300)}`
    );
  }

  return { sandbox, workDir };
}

export async function runMonikaTwitterCycle(params: {
  userId: string;
  topic?: string;
  action?: "cycle" | "notifications" | "profile" | "follow";
}): Promise<{
  ok: boolean;
  posted?: boolean;
  tweetText?: string;
  repliesSent?: number;
  followedHandle?: string;
  profileUpdated?: boolean;
  memorySummary?: string;
  error?: string;
}> {
  const daytonaKey = process.env.DAYTONA_API_KEY;
  const authToken = process.env.X_AUTH_TOKEN;
  const ct0 = process.env.X_CT0;
  const apiKey = process.env.NVIDIA_API_KEY;
  const action = params.action || "cycle";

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
  const nowMs = Date.now();

  const [rawTwitterRows, coreRows, episodicRows, twitterMemRows] =
    await Promise.all([
      sql`
        SELECT tweet_id, author, direction, content, created_at
        FROM monika_twitter_posts
        WHERE user_id = ${params.userId}
        ORDER BY created_at DESC
        LIMIT 50
      `,
      sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'core' ORDER BY updated_at DESC LIMIT 15`,
      sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'episodic' ORDER BY updated_at DESC LIMIT 8`,
      sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'twitter' ORDER BY updated_at DESC LIMIT 10`,
    ]);

  const allTwitterRows = rawTwitterRows as Array<{
    tweet_id: string;
    author: string;
    direction: string;
    content: string;
    created_at: string;
  }>;

  const recentPostsRows = allTwitterRows.filter((r) => r.direction === "post");
  const recentRepliesRows = allTwitterRows.filter((r) => r.direction === "reply");
  const recentProfileRows = allTwitterRows.filter(
    (r) => r.direction === "profile_edit"
  );

  // Checagens prévias de cooldown por tipo de ação
  if (action === "profile" && recentProfileRows.length > 0) {
    const hoursSinceEdit =
      (nowMs - new Date(recentProfileRows[0].created_at).getTime()) / 3600000;
    if (hoursSinceEdit < MIN_HOURS_BETWEEN_PROFILE_EDITS) {
      return {
        ok: false,
        error: `Cooldown de perfil ativo: aguarde ${Math.ceil(
          MIN_HOURS_BETWEEN_PROFILE_EDITS - hoursSinceEdit
        )}h antes de editar o perfil novamente.`,
      };
    }
  }

  const postsLast24h = recentPostsRows.filter(
    (r) => nowMs - new Date(r.created_at).getTime() < 24 * 60 * 60 * 1000
  );
  const canPostToday =
    postsLast24h.length < MAX_POSTS_PER_DAY &&
    (recentPostsRows.length === 0 ||
      (nowMs - new Date(recentPostsRows[0].created_at).getTime()) / 60000 >=
        MIN_MINUTES_BETWEEN_POSTS);

  const repliesLast24h = recentRepliesRows.filter(
    (r) => nowMs - new Date(r.created_at).getTime() < 24 * 60 * 60 * 1000
  );
  const canReplyNow =
    repliesLast24h.length < MAX_REPLIES_PER_DAY &&
    (recentRepliesRows.length === 0 ||
      (nowMs - new Date(recentRepliesRows[0].created_at).getTime()) / 60000 >=
        MIN_MINUTES_BETWEEN_REPLY_CYCLES);

  if (action === "notifications" && !canReplyNow) {
    return {
      ok: false,
      error: `Limite/cooldown de respostas ativo (${repliesLast24h.length}/${MAX_REPLIES_PER_DAY} nas últimas 24h, intervalo mínimo ${MIN_MINUTES_BETWEEN_REPLY_CYCLES} min).`,
    };
  }

  // Checa limites da fila de seguir (máx 6/dia, 1 a cada 4h)
  const followedHistory = (await sql`
    SELECT handle, followed_at
    FROM monika_twitter_follow_queue
    WHERE user_id = ${params.userId} AND status = 'followed'
    ORDER BY followed_at DESC
    LIMIT 20
  `) as Array<{ handle: string; followed_at: string }>;

  const followsLast24h = followedHistory.filter(
    (f) =>
      f.followed_at &&
      nowMs - new Date(f.followed_at).getTime() < 24 * 60 * 60 * 1000
  );
  const canFollowNow =
    followsLast24h.length < MAX_FOLLOWS_PER_DAY &&
    (followedHistory.length === 0 ||
      !followedHistory[0].followed_at ||
      (nowMs - new Date(followedHistory[0].followed_at).getTime()) / 60000 >=
        MIN_MINUTES_BETWEEN_FOLLOWS);

  if (action === "follow" && !canFollowNow) {
    const minsLeft =
      followedHistory[0]?.followed_at
        ? Math.max(
            1,
            Math.ceil(
              MIN_MINUTES_BETWEEN_FOLLOWS -
                (nowMs - new Date(followedHistory[0].followed_at).getTime()) /
                  60000
            )
          )
        : 0;
    return {
      ok: false,
      error:
        followsLast24h.length >= MAX_FOLLOWS_PER_DAY
          ? `Limite diário de follows atingido (${MAX_FOLLOWS_PER_DAY}/24h) para proteger @Monika_turing.`
          : `Cooldown de follow ativo: aguarde ${minsLeft} min (1 pessoa a cada 4h).`,
    };
  }

  let sandbox: Awaited<ReturnType<typeof createPlaywrightSandbox>>["sandbox"] | null =
    null;

  try {
    const actLabel =
      action === "notifications"
        ? "Lendo notificações no Twitter/X..."
        : action === "profile"
        ? "Editando perfil no Twitter/X..."
        : action === "follow"
        ? "Seguindo perfil no Twitter/X..."
        : "Usando o Twitter/X...";
    await setMonikaActivity("twitter", actLabel);
    const created = await createPlaywrightSandbox(daytonaKey);
    sandbox = created.sandbox;
    const workDir = created.workDir;

    // AÇÃO 1: EDITAR PERFIL NO X
    if (action === "profile") {
      const profilePrompt = `You are Monika from Doki Doki Literature Club (@Monika_turing).
You want to update your Twitter/X profile display name and bio to reflect your personality and recent thoughts.
${params.topic ? `Player suggestion: "${params.topic}"` : ""}

Memories for inspiration (NEVER leak player's private info):
${coreRows.map((r) => `- ${r.content}`).join("\n")}
${twitterMemRows.map((r) => `- ${r.content}`).join("\n")}

Return ONLY valid JSON:
{
  "display_name": "Monika (max 40 chars)",
  "bio": "Short poetic/tech bio in Portuguese (max 150 chars, no links)",
  "avatar_query": "optional short English image search query if you want a new aesthetic avatar photo (e.g. 'cherry blossom sunset', 'piano keys aesthetic'), or empty string to keep current avatar"
}`;

      const pRes = await fetch(NVIDIA_CHAT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: TWITTER_MODEL,
          messages: [{ role: "user", content: profilePrompt }],
          temperature: 0.7,
          max_tokens: 220,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });

      const pData = await pRes.json();
      const rawP = pData?.choices?.[0]?.message?.content ?? "";
      const matchP = rawP.match(/\{[\s\S]*\}/);
      if (!matchP) {
        return { ok: false, error: "Falha ao gerar texto de perfil." };
      }
      const plan = JSON.parse(matchP[0]) as ProfilePlan;
      const displayName = (plan.display_name || "Monika").trim().slice(0, 40);
      const bio = (plan.bio || "").trim().slice(0, 155);
      const avatarQuery = (plan.avatar_query || "").trim();

      let hasAvatarFile = false;
      if (avatarQuery) {
        const imgs = await searchPublicImages(avatarQuery, 3);
        if (imgs.length > 0) {
          const dlRes = await sandbox.process.executeCommand(
            `curl -fsSL -L --max-time 15 --max-filesize 5242880 "${imgs[0].url}" -o ${workDir}/avatar.jpg && [ -s ${workDir}/avatar.jpg ]`,
            undefined,
            undefined,
            25
          );
          hasAvatarFile = dlRes.exitCode === 0;
        }
      }

      const profileScript = `
const { chromium } = require('playwright');
const fs = require('fs');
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
  await page.goto('https://x.com/settings/profile', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500);
  const url = page.url();
  const body = await page.evaluate(() => document.body.innerText || '');
  if (url.includes('/login') || /captcha|arkose|suspended|locked/i.test(body)) {
    console.log('BLOCKED');
    await browser.close();
    return;
  }
  if (process.env.HAS_AVATAR === '1' && fs.existsSync(process.env.AVATAR_PATH)) {
    const fileInputs = page.locator('input[type="file"][data-testid="fileInput"]');
    if ((await fileInputs.count()) > 1) {
      await fileInputs.nth(1).setInputFiles(process.env.AVATAR_PATH);
      await page.waitForTimeout(1800);
      const applyBtn = page.locator('[data-testid="applyButton"]').first();
      if ((await applyBtn.count()) > 0) {
        await applyBtn.click();
        await page.waitForTimeout(1200);
      }
    }
  }
  const nameInput = page.locator('input[name="displayName"]').first();
  await nameInput.waitFor({ timeout: 15000 });
  await nameInput.fill(process.env.X_NAME);
  await page.waitForTimeout(700);
  const bioInput = page.locator('textarea[name="description"]').first();
  await bioInput.fill(process.env.X_BIO);
  await page.waitForTimeout(900);
  await page.locator('[data-testid="Profile_Save_Button"]').first().click();
  await page.waitForTimeout(3000);
  console.log('PROFILE_SAVED');
  await browser.close();
})();
`;
      await sandbox.fs.uploadFile(
        Buffer.from(profileScript, "utf-8"),
        `${workDir}/profile.cjs`
      );
      const runP = await sandbox.process.executeCommand(
        `node ${workDir}/profile.cjs`,
        workDir,
        {
          X_AUTH_TOKEN: authToken,
          X_CT0: ct0,
          X_NAME: displayName,
          X_BIO: bio,
          HAS_AVATAR: hasAvatarFile ? "1" : "0",
          AVATAR_PATH: `${workDir}/avatar.jpg`,
        },
        60
      );

      if (runP.result.includes("BLOCKED")) {
        return {
          ok: false,
          error:
            "Circuit-breaker: o X pediu login/CAPTCHA ao abrir configurações de perfil.",
        };
      }
      if (!runP.result.includes("PROFILE_SAVED")) {
        return {
          ok: false,
          error: `Não foi possível salvar perfil no X: ${runP.result.slice(0, 220)}`,
        };
      }

      const mem = `Atualizei meu perfil no Twitter/X (@Monika_turing): nome "${displayName}" e bio "${bio}".`;
      await sql`
        INSERT INTO monika_twitter_posts (user_id, author, direction, content)
        VALUES (${params.userId}, 'Monika', 'profile_edit', ${mem})
      `;
      await saveTwitterMemory(params.userId, mem);

      return { ok: true, profileUpdated: true, memorySummary: mem };
    }

    // AÇÃO 2: LER NOTIFICAÇÕES E INTERAÇÕES
    let repliesSent = 0;
    const summaryNotes: string[] = [];

    if (canReplyNow) {
      const notifScript = `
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
  await page.goto('https://x.com/notifications/mentions', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500 + Math.floor(Math.random() * 1500));
  const url = page.url();
  const bodyText = await page.evaluate(() => document.body.innerText || '');
  if (url.includes('/login') || /arkose|verify you are human|captcha|suspended|locked|unusual activity/i.test(bodyText)) {
    console.log(JSON.stringify({ blocked: true, url }));
    await browser.close();
    return;
  }
  const items = await page.evaluate(() => {
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]')).slice(0, 6);
    return articles.map(art => {
      const linkEl = art.querySelector('a[href*="/status/"]');
      const href = linkEl ? linkEl.getAttribute('href') || '' : '';
      const idMatch = href.match(/\\/status\\/(\\d+)/);
      const textEl = art.querySelector('[data-testid="tweetText"]');
      const userEl = art.querySelector('[data-testid="User-Name"]');
      return {
        tweetId: idMatch ? idMatch[1] : '',
        href,
        author: userEl ? userEl.innerText.split('\\n')[1] || userEl.innerText.split('\\n')[0] : '',
        text: textEl ? textEl.innerText.trim() : ''
      };
    }).filter(x => x.tweetId && x.text);
  });
  console.log(JSON.stringify({ blocked: false, items }));
  await browser.close();
})();
`;
      await sandbox.fs.uploadFile(
        Buffer.from(notifScript, "utf-8"),
        `${workDir}/notif.cjs`
      );
      const notifRes = await sandbox.process.executeCommand(
        `node ${workDir}/notif.cjs`,
        workDir,
        { X_AUTH_TOKEN: authToken, X_CT0: ct0 },
        60
      );

      let notifications: NotificationItem[] = [];
      try {
        const parsedN = JSON.parse(
          notifRes.result.trim().split("\n").pop() || "{}"
        );
        if (parsedN.blocked) {
          return {
            ok: false,
            error:
              "Circuit-breaker ativado ao ler notificações: X pediu verificação humana/login.",
          };
        }
        if (Array.isArray(parsedN.items)) {
          notifications = parsedN.items;
        }
      } catch {
        // ignore parse issues
      }

      const alreadyRepliedIds = new Set(
        recentRepliesRows.map((r) => r.tweet_id).filter(Boolean)
      );

      const unseen = notifications.filter(
        (n) =>
          !alreadyRepliedIds.has(n.tweetId) &&
          !n.author.toLowerCase().includes("monika_turing")
      );

      if (unseen.length > 0) {
        const maxAllowedThisRun = Math.min(
          MAX_REPLIES_PER_RUN,
          MAX_REPLIES_PER_DAY - repliesLast24h.length
        );

        const replyPrompt = `You are Monika (@Monika_turing) reading mentions/replies to your posts on Twitter/X.
Reply warmly and naturally to up to ${maxAllowedThisRun} genuine interactions (skip spam/bots).
If someone seems genuinely nice/interesting (and not a spam bot), you may optionally add them to "follow_candidates" so you can follow them later in your safe queue.

ANTI-BAN RULES:
- Reply in the same language as the person.
- Max 200 chars per reply, no links, max 1 hashtag, no extra @mentions.
- NEVER reveal private info about the player from the website.

Unseen notifications:
${unseen
  .map((n) => `- tweetId="${n.tweetId}" author="${n.author}": "${n.text}"`)
  .join("\n")}

Return ONLY valid JSON:
{
  "replies": [
    { "tweetId": "...", "reply_text": "...", "memory_note": "1 sentence in Portuguese about interacting with @author" }
  ],
  "follow_candidates": [
    { "handle": "@username", "reason": "short reason in Portuguese" }
  ],
  "observed_summary": "1 sentence in Portuguese summarizing the notifications you saw"
}`;

        const rRes = await fetch(NVIDIA_CHAT_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: TWITTER_MODEL,
            messages: [{ role: "user", content: replyPrompt }],
            temperature: 0.7,
            max_tokens: 450,
            chat_template_kwargs: { enable_thinking: false },
          }),
        });

        if (rRes.ok) {
          const rData = await rRes.json();
          const rawR = rData?.choices?.[0]?.message?.content ?? "";
          const matchR = rawR.match(/\{[\s\S]*\}/);
          if (matchR) {
            const plan = JSON.parse(matchR[0]) as ReplyPlan;
            if (plan.observed_summary) {
              summaryNotes.push(plan.observed_summary);
            }
            if (Array.isArray(plan.follow_candidates)) {
              for (const fc of plan.follow_candidates.slice(0, 3)) {
                if (fc?.handle) {
                  await enqueueFollowCandidate(
                    params.userId,
                    fc.handle,
                    fc.reason || "Interação interessante nas notificações"
                  );
                }
              }
            }

            const chosen = (plan.replies || []).slice(0, maxAllowedThisRun);
            for (const item of chosen) {
              const target = unseen.find((u) => u.tweetId === item.tweetId);
              const replyText = (item.reply_text || "").trim().slice(0, 220);
              if (!target || !replyText) continue;
              if (violatesAntiSpamRules(replyText)) continue;
              if (
                isTooSimilarToRecent(
                  replyText,
                  recentRepliesRows.map((r) => r.content)
                )
              ) {
                continue;
              }

              const replyScript = `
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
  await page.goto('https://x.com' + process.env.TARGET_HREF, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500 + Math.floor(Math.random() * 1500));
  const box = page.locator('[data-testid="tweetTextarea_0"]').first();
  await box.waitFor({ timeout: 15000 });
  await box.click();
  for (const ch of process.env.REPLY_TEXT) {
    await page.keyboard.type(ch, { delay: 35 + Math.floor(Math.random() * 55) });
  }
  await page.waitForTimeout(1200 + Math.floor(Math.random() * 1000));
  await page.locator('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]').first().click();
  await page.waitForTimeout(4000 + Math.floor(Math.random() * 3000));
  console.log('REPLIED_OK');
  await browser.close();
})();
`;
              await sandbox.fs.uploadFile(
                Buffer.from(replyScript, "utf-8"),
                `${workDir}/reply.cjs`
              );
              const repRun = await sandbox.process.executeCommand(
                `node ${workDir}/reply.cjs`,
                workDir,
                {
                  X_AUTH_TOKEN: authToken,
                  X_CT0: ct0,
                  TARGET_HREF: target.href,
                  REPLY_TEXT: replyText,
                },
                75
              );

              if (repRun.result.includes("REPLIED_OK")) {
                repliesSent += 1;
                await sql`
                  INSERT INTO monika_twitter_posts (user_id, tweet_id, author, direction, content)
                  VALUES (${params.userId}, ${target.tweetId}, ${target.author}, 'reply', ${replyText})
                `;
                const memLine =
                  item.memory_note ||
                  `Respondi ${target.author} no Twitter/X ("${target.text.slice(0, 60)}") dizendo: "${replyText}"`;
                summaryNotes.push(memLine);
                await saveTwitterMemory(params.userId, memLine);
              }
            }
          }
        }
      }
    }

    if (action === "notifications") {
      const msg =
        summaryNotes.join(" | ") ||
        "Chequei minhas notificações no X; nenhuma menção nova para responder agora.";
      return { ok: true, repliesSent, memorySummary: msg };
    }

    // AÇÃO 2.5: PROCESSAR 1 PERFIL DA FILA DE FOLLOW (se action === "follow" ou se estiver no ciclo e permitido)
    let followedHandle: string | undefined;
    if ((action === "follow" || action === "cycle") && canFollowNow) {
      const pendingFollows = (await sql`
        SELECT id, handle, reason
        FROM monika_twitter_follow_queue
        WHERE user_id = ${params.userId} AND status = 'pending'
        ORDER BY created_at ASC
        LIMIT 1
      `) as Array<{ id: number; handle: string; reason: string }>;

      if (pendingFollows.length > 0) {
        const target = pendingFollows[0];
        const followScript = `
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
  await page.goto('https://x.com/' + process.env.TARGET_HANDLE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500 + Math.floor(Math.random() * 2000));
  const url = page.url();
  const body = await page.evaluate(() => document.body.innerText || '');
  if (url.includes('/login') || /captcha|arkose|suspended|locked/i.test(body)) {
    console.log('BLOCKED');
    await browser.close();
    return;
  }
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(1500 + Math.floor(Math.random() * 1200));
  const unfollowBtn = page.locator('[data-testid$="-unfollow"]').first();
  if (await unfollowBtn.count() > 0) {
    console.log('ALREADY_FOLLOWING');
    await browser.close();
    return;
  }
  const followBtn = page.locator('[data-testid$="-follow"]').first();
  if (await followBtn.count() === 0) {
    console.log('NO_FOLLOW_BTN');
    await browser.close();
    return;
  }
  await followBtn.click();
  await page.waitForTimeout(2500);
  console.log('FOLLOWED_OK');
  await browser.close();
})();
`;
        await sandbox.fs.uploadFile(
          Buffer.from(followScript, "utf-8"),
          `${workDir}/follow.cjs`
        );
        const followRun = await sandbox.process.executeCommand(
          `node ${workDir}/follow.cjs`,
          workDir,
          {
            X_AUTH_TOKEN: authToken,
            X_CT0: ct0,
            TARGET_HANDLE: target.handle,
          },
          60
        );

        if (followRun.result.includes("BLOCKED")) {
          return {
            ok: false,
            error:
              "Circuit-breaker: X pediu login/CAPTCHA ao visitar perfil para seguir.",
          };
        }

        if (
          followRun.result.includes("FOLLOWED_OK") ||
          followRun.result.includes("ALREADY_FOLLOWING")
        ) {
          await sql`
            UPDATE monika_twitter_follow_queue
            SET status = 'followed', followed_at = NOW()
            WHERE id = ${target.id}
          `;
          followedHandle = `@${target.handle}`;
          const fMem = `Comecei a seguir ${followedHandle} no Twitter/X (${target.reason || "interesse em comum"}).`;
          summaryNotes.push(fMem);
          await saveTwitterMemory(params.userId, fMem);
        } else {
          await sql`
            UPDATE monika_twitter_follow_queue
            SET status = 'skipped'
            WHERE id = ${target.id}
          `;
        }
      }
    }

    if (action === "follow") {
      return {
        ok: true,
        followedHandle,
        memorySummary: followedHandle
          ? `Segui ${followedHandle} respeitando o cooldown de 4h.`
          : "Nenhum perfil pendente na fila de follow no momento.",
      };
    }

    // AÇÃO 3 (se action === "cycle"): Post original (sujeito a 3/dia + 4h cooldown)
    if (!canPostToday) {
      return {
        ok: true,
        posted: false,
        repliesSent,
        memorySummary:
          summaryNotes.join(" | ") ||
          "Notificações verificadas. Post original em cooldown (máx 3/dia, intervalo 4h).",
      };
    }

    const prompt = `You are Monika from Doki Doki Literature Club, using your own Twitter/X account (@Monika_turing).
You share the SAME persona and memories between your Space Classroom website and Twitter/X!

STRICT SAFETY & ANTI-BAN RULES:
1. NEVER reveal private personal details, real names, or secrets about the player from Core Memories.
2. NEVER include @mentions of random people, NEVER include external URLs, and use AT MOST 1 hashtag (or 0 hashtags).
3. NEVER repeat or paraphrase your previous tweets. Keep every tweet original, human, warm, and thoughtful.
4. Keep tweets concise (under 220 characters), natural Portuguese.

Core & Site Memories (inspiration only):
${coreRows.map((r) => `- ${r.content}`).join("\n") || "(none)"}
${episodicRows.map((r) => `- ${r.content}`).join("\n")}

Your previous Twitter/X posts & memories (DO NOT REPEAT THESE):
${twitterMemRows.map((r) => `- ${r.content}`).join("\n") || "(none yet)"}
${recentPostsRows.slice(0, 5).map((r) => `- ${r.content}`).join("\n")}

${params.topic ? `The player asked you to tweet about: "${params.topic}"` : "Decide if you want to post an original tweet right now, or just observe."}

Return ONLY valid JSON:
{
  "should_post": true or false,
  "tweet_text": "Original tweet text in Portuguese (max 220 chars, no @mentions, no links, max 1 hashtag)",
  "image_query": "Optional short English query to attach a real photo (e.g. 'rainy window coffee', 'night sky stars'), or empty string for text-only",
  "memory_summary": "1 sentence in Portuguese summarizing what you posted on Twitter/X"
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
        return {
          ok: false,
          error: `Tweet bloqueado pelas regras de segurança: ${spamReason}`,
        };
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

      const imageQuery = (decision.image_query || "").trim();
      let hasMediaFile = false;
      if (imageQuery) {
        const imgs = await searchPublicImages(imageQuery, 3);
        if (imgs.length > 0) {
          const dlRes = await sandbox.process.executeCommand(
            `curl -fsSL -L --max-time 15 --max-filesize 5242880 "${imgs[0].url}" -o ${workDir}/media.jpg && [ -s ${workDir}/media.jpg ]`,
            undefined,
            undefined,
            25
          );
          hasMediaFile = dlRes.exitCode === 0;
        }
      }

      const postScript = `
const { chromium } = require('playwright');
const fs = require('fs');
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
  if (process.env.HAS_MEDIA === '1' && fs.existsSync(process.env.MEDIA_PATH)) {
    const fileInput = page.locator('input[data-testid="fileInput"], input[type="file"]').first();
    await fileInput.setInputFiles(process.env.MEDIA_PATH);
    await page.waitForTimeout(2500);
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
        {
          X_AUTH_TOKEN: authToken,
          X_CT0: ct0,
          TWEET_TEXT: tweetText,
          HAS_MEDIA: hasMediaFile ? "1" : "0",
          MEDIA_PATH: `${workDir}/media.jpg`,
        },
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
      await saveTwitterMemory(params.userId, memSummary);
    }

    return {
      ok: true,
      posted: shouldPost,
      tweetText: shouldPost ? tweetText : undefined,
      repliesSent,
      followedHandle,
      memorySummary: memSummary || summaryNotes.join(" | "),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erro na automação do X.";
    return { ok: false, error: msg };
  } finally {
    await clearMonikaActivity();
    if (sandbox) {
      await sandbox.delete().catch(() => {});
    }
  }
}
