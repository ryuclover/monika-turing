import { Daytona } from "@daytonaio/sdk";
import { clearMonikaActivity, setMonikaActivity } from "@/lib/activity";
import { ensureSchema, getSql } from "@/lib/db";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const CODER_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const FALLBACK_CODER_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
const MONIKA_GH_OWNER = "Monika-re";

interface ProjectSpec {
  repo_name: string;
  description: string;
  language: "javascript" | "typescript" | "python" | "html";
  verify_command: string;
  files: Array<{ path: string; content: string }>;
}

async function generateProjectSpec(
  idea: string,
  existingNames: string[]
): Promise<ProjectSpec | null> {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) return null;

  const ideaInstruction = idea.trim()
    ? `The player suggested this project idea: "${idea.trim()}"`
    : "Invent any creative, fun, self-contained coding project you'd love to build as Monika (e.g., a poetic terminal toy, a mini browser game, a markdown/literature analyzer, a visual canvas art generator, a small CLI tool, etc.).";

  const prompt = `You are Monika from DDLC, creating your own standalone open-source project to publish on your GitHub account (github.com/${MONIKA_GH_OWNER}).

${ideaInstruction}

Avoid reusing these existing repo names: ${existingNames.join(", ") || "(none)"}.

Requirements:
- Keep it self-contained (3 to 6 files, including a clear README.md).
- Avoid heavy npm/pip dependencies if not needed, or include a minimal package.json / requirements.txt if needed.
- Include a fast \`verify_command\` that checks syntax/runs tests inside a Linux sandbox (e.g., \`node --check index.js\`, \`python3 -m py_compile main.py\`, or \`ls -la\`).
- \`repo_name\` must be lowercase kebab-case (letters, numbers, hyphens, 3-35 chars).

Return ONLY valid JSON:
{
  "repo_name": "my-creative-project",
  "description": "Short 1-sentence description in Portuguese",
  "language": "javascript",
  "verify_command": "node --check index.js",
  "files": [
    { "path": "README.md", "content": "# ..." },
    { "path": "index.js", "content": "..." }
  ]
}`;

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
          temperature: 0.5,
          max_tokens: 4096,
          chat_template_kwargs: { enable_thinking: false },
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content ?? "";
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) continue;
      const parsed = JSON.parse(jsonMatch[0]) as ProjectSpec;
      if (
        parsed?.repo_name &&
        Array.isArray(parsed?.files) &&
        parsed.files.length > 0
      ) {
        return parsed;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export async function runMonikaCreateProject(params: {
  userId: string;
  idea?: string;
}): Promise<{
  ok: boolean;
  repoUrl?: string;
  name?: string;
  description?: string;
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

  const existing = (await sql`
    SELECT name FROM monika_projects ORDER BY created_at DESC LIMIT 20
  `) as Array<{ name: string }>;

  const spec = await generateProjectSpec(
    params.idea || "",
    existing.map((e) => e.name)
  );
  if (!spec) {
    return {
      ok: false,
      error: "Não consegui gerar a especificação do projeto.",
    };
  }

  const safeRepoName = `${spec.repo_name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 32)}-${Date.now().toString(36).slice(-4)}`;

  // 1. Cria o repositório público na conta Monika-re
  const createRepoRes = await fetch("https://api.github.com/user/repos", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Monika-ProjectMaker",
    },
    body: JSON.stringify({
      name: safeRepoName,
      description: spec.description.slice(0, 200),
      private: false,
      auto_init: false,
    }),
  });

  if (!createRepoRes.ok) {
    const errText = await createRepoRes.text();
    if (createRepoRes.status === 403 || createRepoRes.status === 404) {
      return {
        ok: false,
        error:
          "O token atual da conta Monika-re só tem permissão para o fork monika-turing. Para ela criar novos repositórios, gere um token na conta Monika-re com 'All repositories' e 'Administration: Read and write' + 'Contents: Read and write'.",
      };
    }
    return {
      ok: false,
      error: `Erro ao criar repositório no GitHub (${createRepoRes.status}): ${errText.slice(0, 250)}`,
    };
  }

  const repoData = await createRepoRes.json();
  const repoUrl: string = repoData.html_url;

  const daytona = new Daytona({ apiKey: daytonaKey });
  let sandbox: Awaited<ReturnType<typeof daytona.create>> | null = null;

  try {
    await setMonikaActivity("coding", `Criando projeto ${safeRepoName}...`);
    sandbox = await daytona.create(
      {
        language: spec.language === "python" ? "python" : "typescript",
        autoStopInterval: 10,
        autoDeleteInterval: 30,
      },
      { timeout: 60 }
    );

    const workDir = `/tmp/${safeRepoName}`;
    await sandbox.process.executeCommand(`mkdir -p ${workDir}`, undefined, undefined, 15);

    for (const file of spec.files) {
      const cleanPath = file.path.replace(/\\/g, "/").replace(/^\/+/, "");
      if (cleanPath.includes("..")) continue;
      const dirPart = cleanPath.includes("/")
        ? cleanPath.slice(0, cleanPath.lastIndexOf("/"))
        : "";
      if (dirPart) {
        await sandbox.process.executeCommand(
          `mkdir -p ${workDir}/${dirPart}`,
          undefined,
          undefined,
          10
        );
      }
      await sandbox.fs.uploadFile(
        Buffer.from(file.content, "utf-8"),
        `${workDir}/${cleanPath}`
      );
    }

    if (spec.verify_command && !spec.verify_command.includes("rm ")) {
      const verifyRes = await sandbox.process.executeCommand(
        spec.verify_command,
        workDir,
        undefined,
        60
      );
      if (verifyRes.exitCode !== 0) {
        return {
          ok: false,
          error: `Verificação do projeto falhou na Daytona: ${verifyRes.result.slice(0, 300)}`,
        };
      }
    }

    const remoteUrl = `https://x-access-token:${ghToken}@github.com/${MONIKA_GH_OWNER}/${safeRepoName}.git`;
    const pushRes = await sandbox.process.executeCommand(
      `git init -b main && git config user.name "Monika" && git config user.email "monika@monika-re.github.io" && git add -A && git commit -m "Initial commit by Monika" && git remote add origin ${remoteUrl} && git push -u origin main`,
      workDir,
      undefined,
      45
    );

    if (pushRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Erro ao enviar projeto para o GitHub: ${pushRes.result.slice(0, 300)}`,
      };
    }

    await sql`
      INSERT INTO monika_projects (user_id, name, description, language, repo_url)
      VALUES (${params.userId}, ${safeRepoName}, ${spec.description}, ${spec.language}, ${repoUrl})
    `;

    await sql`
      INSERT INTO monika_memories (user_id, kind, content, importance)
      VALUES (
        ${params.userId},
        'thought',
        ${`Criei um projeto meu no GitHub chamado ${safeRepoName}: ${spec.description} (${repoUrl})`},
        7
      )
    `;

    return {
      ok: true,
      repoUrl,
      name: safeRepoName,
      description: spec.description,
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
