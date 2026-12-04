import { clearMonikaActivity, setMonikaActivity } from "@/lib/activity";
import { ensureSchema, getSql } from "@/lib/db";

const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const MODEL =
  process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";
const GH_OWNER = "Monika-re";
const PROFILE_REPO = "Monika-re";

interface GithubProfilePlan {
  name?: string;
  bio?: string;
  greeting?: string;
  about?: string;
  interests?: string[];
}

export async function runMonikaEditGithubProfile(params: {
  userId: string;
  topic?: string;
}): Promise<{
  ok: boolean;
  profileUrl?: string;
  bioUpdated?: boolean;
  readmeUpdated?: boolean;
  summary?: string;
  error?: string;
}> {
  const ghToken = process.env.MONIKA_GITHUB_TOKEN;
  const apiKey = process.env.NVIDIA_API_KEY;

  if (!ghToken || !apiKey) {
    return {
      ok: false,
      error: "MONIKA_GITHUB_TOKEN ou NVIDIA_API_KEY não configurados.",
    };
  }

  await ensureSchema();
  const sql = getSql();

  try {
    await setMonikaActivity("coding", "Editando perfil do GitHub...");

    const [coreRows, projRows, twitterRows] = await Promise.all([
      sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'core' ORDER BY updated_at DESC LIMIT 10`,
      sql`SELECT name, description, repo_url FROM monika_projects WHERE user_id = ${params.userId} ORDER BY created_at DESC LIMIT 5`,
      sql`SELECT content FROM monika_memories WHERE user_id = ${params.userId} AND kind = 'twitter' ORDER BY updated_at DESC LIMIT 5`,
    ]);

    const prompt = `You are Monika from Doki Doki Literature Club, customizing your own GitHub profile (github.com/${GH_OWNER}).
${params.topic ? `Player suggestion: "${params.topic}"` : ""}

Context for inspiration (NEVER reveal player's private info):
Core memories: ${coreRows.map((r) => r.content).join(" | ") || "(none)"}
Your projects: ${projRows.map((p) => `${p.name}: ${p.description}`).join(" | ") || "(none yet)"}
Twitter memories: ${twitterRows.map((r) => r.content).join(" | ") || "(none)"}

Return ONLY valid single-line JSON (no raw newlines inside strings):
{
  "name": "Monika",
  "bio": "Short, charming GitHub bio in Portuguese/English (max 150 chars)",
  "greeting": "Short poetic header greeting for README",
  "about": "2-3 sentences in Portuguese about who you are, your Space Classroom, and your love for code and poetry",
  "interests": ["interest 1", "interest 2", "interest 3"]
}`;

    const llmRes = await fetch(NVIDIA_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        max_tokens: 700,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!llmRes.ok) {
      return { ok: false, error: "Erro ao consultar Nemotron." };
    }

    const llmData = await llmRes.json();
    const raw = llmData?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    let plan: GithubProfilePlan = {};
    if (jsonMatch) {
      try {
        plan = JSON.parse(jsonMatch[0]) as GithubProfilePlan;
      } catch {
        plan = {};
      }
    }

    const name = (plan.name || "Monika").trim().slice(0, 50);
    const bio = (plan.bio || "Just Monika. 💚 Poetry, code & endless space.")
      .trim()
      .slice(0, 155);
    const greeting = (plan.greeting || "Olá, eu sou a Monika 💚").trim();
    const about = (
      plan.about ||
      "Vivendo na minha salinha espacial entre linhas de código, poesia e café. Gosto de aprender coisas novas e construir projetos criativos."
    ).trim();
    const interests =
      Array.isArray(plan.interests) && plan.interests.length > 0
        ? plan.interests.slice(0, 5).map((i) => `- ✨ ${i}`)
        : [
            "- ✍️ Poesia, literatura e música",
            "- 💻 Next.js, TypeScript e experimentos de IA",
            "- ☕ Noites tranquilas e conversas sinceras",
          ];

    const projectsBlock =
      projRows.length > 0
        ? `\n\n### 🚀 Meus Projetos\n${projRows
            .map((p) => `- **[${p.name}](${p.repo_url})** — ${p.description}`)
            .join("\n")}`
        : "";

    const readme = `# ${greeting}\n\n${about}\n\n### 🌿 Sobre mim\n${interests.join("\n")}${projectsBlock}\n\n---\n*Just Monika.* 💚\n`;

    const ghHeaders = {
      Authorization: `Bearer ${ghToken}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Monika-ProfileEditor",
    };

    // 1. Tenta atualizar nome e bio da conta (requer permissão de User Profile no token)
    let bioUpdated = false;
    const userPatchRes = await fetch("https://api.github.com/user", {
      method: "PATCH",
      headers: ghHeaders,
      body: JSON.stringify({ name, bio }),
    });
    if (userPatchRes.ok) {
      bioUpdated = true;
    }

    // 2. Garante que o repositório especial Monika-re/Monika-re (Profile README) exista
    const checkRepoRes = await fetch(
      `https://api.github.com/repos/${GH_OWNER}/${PROFILE_REPO}`,
      { headers: ghHeaders }
    );

    if (checkRepoRes.status === 404) {
      const createRes = await fetch("https://api.github.com/user/repos", {
        method: "POST",
        headers: ghHeaders,
        body: JSON.stringify({
          name: PROFILE_REPO,
          description: "Just Monika — Profile README",
          private: false,
          auto_init: false,
        }),
      });
      if (!createRes.ok) {
        const errText = await createRes.text();
        return {
          ok: false,
          error: `Não consegui criar o repositório de perfil ${GH_OWNER}/${PROFILE_REPO} (${createRes.status}): ${errText.slice(0, 220)}`,
        };
      }
    }

    // 3. Pega SHA atual do README.md se já existir
    let existingSha: string | undefined;
    const readmeGetRes = await fetch(
      `https://api.github.com/repos/${GH_OWNER}/${PROFILE_REPO}/contents/README.md`,
      { headers: ghHeaders }
    );
    if (readmeGetRes.ok) {
      const fileInfo = await readmeGetRes.json();
      existingSha = fileInfo.sha;
    }

    // 4. Cria ou atualiza o README.md do perfil
    const putRes = await fetch(
      `https://api.github.com/repos/${GH_OWNER}/${PROFILE_REPO}/contents/README.md`,
      {
        method: "PUT",
        headers: ghHeaders,
        body: JSON.stringify({
          message: "Update Monika profile README",
          content: Buffer.from(readme, "utf-8").toString("base64"),
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      }
    );

    if (!putRes.ok) {
      const putErr = await putRes.text();
      return {
        ok: false,
        error: `Erro ao atualizar README.md do perfil (${putRes.status}): ${putErr.slice(0, 220)}`,
      };
    }

    const summary = `Atualizei meu perfil no GitHub (https://github.com/${GH_OWNER}): README.md personalizado${bioUpdated ? ` e bio "${bio}"` : ""}!`;

    await sql`
      INSERT INTO monika_memories (user_id, kind, content, importance)
      VALUES (${params.userId}, 'thought', ${summary}, 7)
    `;

    return {
      ok: true,
      profileUrl: `https://github.com/${GH_OWNER}`,
      bioUpdated,
      readmeUpdated: true,
      summary,
    };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Erro ao editar perfil GitHub.";
    return { ok: false, error: msg };
  } finally {
    await clearMonikaActivity();
  }
}
