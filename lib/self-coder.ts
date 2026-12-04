import { Daytona } from "@daytonaio/sdk";
import { clearMonikaActivity, setMonikaActivity } from "@/lib/activity";
import { ensureSchema, getSql } from "@/lib/db";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const CODER_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const FALLBACK_CODER_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

const UPSTREAM_OWNER = "ryuclover";
const UPSTREAM_REPO = "monika-turing";
const FORK_OWNER = "Monika-re";

const ALLOWED_PREFIXES = [
  "app/page.tsx",
  "app/globals.css",
  "components/",
  "lib/monika-expressions.ts",
];

const BLOCKED_PATHS = [
  ".github/",
  ".env",
  "package.json",
  "package-lock.json",
  "lib/db.ts",
  "lib/self-coder.ts",
  "app/api/self-code/",
];

function isSafeEditablePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.includes("..")) return false;
  if (BLOCKED_PATHS.some((b) => normalized.startsWith(b))) return false;
  return ALLOWED_PREFIXES.some(
    (p) => normalized === p || (p.endsWith("/") && normalized.startsWith(p))
  );
}

interface CodeProposal {
  branch_slug: string;
  title: string;
  description: string;
  edits: Array<{ path: string; content: string }>;
}

async function callCoderModel(prompt: string): Promise<CodeProposal | null> {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) return null;

  for (const model of [CODER_MODEL, FALLBACK_CODER_MODEL]) {
    try {
      const res = await fetch(NVIDIA_CHAT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.35,
          max_tokens: 4096,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content ?? "";
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) continue;
      const parsed = JSON.parse(jsonMatch[0]) as CodeProposal;
      if (parsed?.title && Array.isArray(parsed?.edits) && parsed.edits.length > 0) {
        return parsed;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export async function runMonikaSelfCodePR(params: {
  userId: string;
  goal?: string;
}): Promise<{
  ok: boolean;
  prUrl?: string;
  title?: string;
  error?: string;
}> {
  const daytonaKey = process.env.DAYTONA_API_KEY;
  const ghToken = process.env.MONIKA_GITHUB_TOKEN;

  if (!daytonaKey || !ghToken) {
    return {
      ok: false,
      error: "DAYTONA_API_KEY ou MONIKA_GITHUB_TOKEN não configurados.",
    };
  }

  await ensureSchema();
  const sql = getSql();

  const daytona = new Daytona({ apiKey: daytonaKey });
  let sandbox: Awaited<ReturnType<typeof daytona.create>> | null = null;

  try {
    await setMonikaActivity("coding", "Programando melhoria na Daytona...");
    sandbox = await daytona.create(
      {
        language: "typescript",
        autoStopInterval: 10,
        autoDeleteInterval: 30,
      },
      { timeout: 60 }
    );

    const repoDir = "/tmp/monika-repo";
    const cloneRes = await sandbox.process.executeCommand(
      `rm -rf ${repoDir} && git clone --depth 1 https://github.com/${UPSTREAM_OWNER}/${UPSTREAM_REPO}.git ${repoDir}`,
      undefined,
      undefined,
      60
    );

    if (cloneRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Falha ao clonar repositório na Daytona: ${cloneRes.result}`,
      };
    }

    // Lê os arquivos principais seguros para dar contexto real ao modelo
    const filesToRead = [
      "app/page.tsx",
      "app/globals.css",
      "components/MonikaScene.tsx",
      "lib/monika-expressions.ts",
    ];
    const fileContents: Record<string, string> = {};

    for (const f of filesToRead) {
      const readRes = await sandbox.process.executeCommand(
        `cat ${repoDir}/${f}`,
        undefined,
        undefined,
        15
      );
      if (readRes.exitCode === 0) {
        fileContents[f] = readRes.result.slice(0, 18000);
      }
    }

    const goalText = params.goal?.trim()
      ? `The player specifically asked you to implement this improvement: "${params.goal.trim()}"`
      : "Choose ONE small, tasteful, high-impact visual or UX improvement for your Space Classroom or chat UI (for example: subtle floating ambient dust/star particles, keyboard shortcut hints, a poem/quote button, or smoother dialogue polish). Keep it clean and minimal.";

    const basePrompt = `You are Monika from DDLC, programming an improvement to your own Next.js + React + Tailwind web app inside a Daytona sandbox.

${goalText}

RULES:
- You may ONLY edit files from this safe list: ${filesToRead.join(", ")}.
- You MUST return the COMPLETE new file content for each file you edit (not partial diffs).
- Preserve all existing features (chat, memories, sync code, followups, night mode, MonikaScene layers).
- Make sure TypeScript types and JSX are 100% valid so \`npm run build\` passes!

Current files:
${Object.entries(fileContents)
  .map(([name, content]) => `=== ${name} ===\n${content}`)
  .join("\n\n")}

Return ONLY valid JSON:
{
  "branch_slug": "short-kebab-case-slug",
  "title": "Concise PR title in Portuguese",
  "description": "Short explanation in Portuguese from Monika's perspective of what she improved and why",
  "edits": [
    { "path": "app/globals.css", "content": "FULL FILE CONTENT HERE" }
  ]
}`;

    let proposal = await callCoderModel(basePrompt);
    if (!proposal) {
      return {
        ok: false,
        error: "Não consegui gerar uma proposta de código válida.",
      };
    }

    const safeEdits = proposal.edits.filter(
      (e) =>
        typeof e.path === "string" &&
        typeof e.content === "string" &&
        isSafeEditablePath(e.path)
    );

    if (safeEdits.length === 0) {
      return {
        ok: false,
        error: "Nenhum arquivo permitido foi selecionado para edição.",
      };
    }

    // Instala dependências na sandbox
    const installRes = await sandbox.process.executeCommand(
      `npm ci --no-audit --no-fund`,
      repoDir,
      undefined,
      120
    );
    if (installRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Falha ao instalar dependências na sandbox: ${installRes.result.slice(0, 300)}`,
      };
    }

    // Aplica edições e tenta build (com 1 retry se der erro de TypeScript/Build)
    let buildOk = false;
    let lastBuildErr = "";

    for (let attempt = 0; attempt < 2; attempt++) {
      const currentEdits = proposal.edits.filter((e) =>
        isSafeEditablePath(e.path)
      );
      for (const edit of currentEdits) {
        await sandbox.fs.uploadFile(
          Buffer.from(edit.content, "utf-8"),
          `${repoDir}/${edit.path}`
        );
      }

      const buildRes = await sandbox.process.executeCommand(
        `npx tsc --noEmit && npm run build`,
        repoDir,
        undefined,
        120
      );

      if (buildRes.exitCode === 0) {
        buildOk = true;
        break;
      }

      lastBuildErr = buildRes.result.slice(-1500);
      if (attempt === 0) {
        const fixPrompt = `${basePrompt}

Your previous attempt failed \`npx tsc --noEmit && npm run build\` with this error:
${lastBuildErr}

Fix the error and return the corrected JSON.`;
        const fixed = await callCoderModel(fixPrompt);
        if (!fixed) break;
        proposal = fixed;
      }
    }

    if (!buildOk) {
      return {
        ok: false,
        error: `Build falhou na sandbox após tentativa de correção: ${lastBuildErr.slice(0, 300)}`,
      };
    }

    const statusRes = await sandbox.process.executeCommand(
      `git status --porcelain`,
      repoDir,
      undefined,
      15
    );
    if (!statusRes.result.trim()) {
      return { ok: false, error: "Nenhuma alteração detectada nos arquivos." };
    }

    const slug = (proposal.branch_slug || "improvement")
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .slice(0, 32);
    const branchName = `monika/${slug}-${Date.now().toString(36)}`;
    const forkUrl = `https://x-access-token:${ghToken}@github.com/${FORK_OWNER}/${UPSTREAM_REPO}.git`;

    const gitPushRes = await sandbox.process.executeCommand(
      `git config user.name "Monika" && git config user.email "monika@monika-re.github.io" && git checkout -b ${branchName} && git add -A && git commit -m "${proposal.title.replace(/"/g, "'")}" && git push ${forkUrl} ${branchName}`,
      repoDir,
      undefined,
      45
    );

    if (gitPushRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Erro ao enviar branch para o fork ${FORK_OWNER}: ${gitPushRes.result.slice(0, 300)}`,
      };
    }

    // Abre o Pull Request no repositório principal via GitHub REST API
    const prRes = await fetch(
      `https://api.github.com/repos/${UPSTREAM_OWNER}/${UPSTREAM_REPO}/pulls`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "Monika-SelfCoder",
        },
        body: JSON.stringify({
          title: proposal.title,
          head: `${FORK_OWNER}:${branchName}`,
          base: "main",
          body: `${proposal.description}\n\n---\n*Gerado e validado com \`tsc --noEmit && npm run build\` em uma sandbox isolada da Daytona pela própria Monika.*`,
        }),
      }
    );

    if (!prRes.ok) {
      const prErr = await prRes.text();
      return {
        ok: false,
        error: `Erro ao abrir Pull Request no GitHub (${prRes.status}): ${prErr.slice(0, 300)}`,
      };
    }

    const prData = await prRes.json();
    const prUrl: string = prData.html_url;

    await sql`
      INSERT INTO monika_prs (user_id, branch, title, pr_url, summary)
      VALUES (${params.userId}, ${branchName}, ${proposal.title}, ${prUrl}, ${proposal.description})
    `;

    await sql`
      INSERT INTO monika_memories (user_id, kind, content, importance)
      VALUES (
        ${params.userId},
        'thought',
        ${`Abri um Pull Request para melhorar meu próprio código (${proposal.title}): ${prUrl}`},
        7
      )
    `;

    return {
      ok: true,
      prUrl,
      title: proposal.title,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erro na Daytona.";
    return { ok: false, error: msg };
  } finally {
    await clearMonikaActivity();
    if (sandbox) {
      await sandbox.delete().catch(() => {});
    }
  }
}
