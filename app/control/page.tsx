"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Brain,
  Check,
  Copy,
  FolderGit2,
  GitPullRequest,
  KeyRound,
  Lock,
  RefreshCw,
  Trash2,
} from "lucide-react";

interface MemoryItem {
  id: number;
  kind: "core" | "episodic" | "thought" | "twitter";
  content: string;
  importance: number;
  updated_at: string;
}

interface PrItem {
  id: number;
  branch: string;
  title: string;
  pr_url: string;
  summary: string;
  created_at: string;
}

interface ProjectItem {
  id: number;
  name: string;
  description: string;
  language: string;
  repo_url: string;
  created_at: string;
}

export default function ControlPage() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [adminKeyInput, setAdminKeyInput] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [profileId, setProfileId] = useState("");
  const [syncInput, setSyncInput] = useState("");
  const [copiedId, setCopiedId] = useState(false);

  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [prs, setPrs] = useState<PrItem[]>([]);
  const [prGoal, setPrGoal] = useState("");
  const [isCodingPr, setIsCodingPr] = useState(false);

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [projectIdea, setProjectIdea] = useState("");
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [isEditingGithub, setIsEditingGithub] = useState(false);

  const [twitterConfigured, setTwitterConfigured] = useState(false);
  const [twitterTopic, setTwitterTopic] = useState("");
  const [isRunningTwitter, setIsRunningTwitter] = useState(false);
  const [pendingFollowCount, setPendingFollowCount] = useState(0);

  const loadAll = useCallback(async () => {
    try {
      const [idRes, memRes, prRes, projRes, twRes] = await Promise.all([
        fetch("/api/identity"),
        fetch("/api/memories"),
        fetch("/api/self-code"),
        fetch("/api/projects"),
        fetch("/api/twitter"),
      ]);

      if (idRes.ok) {
        const d = await idRes.json();
        if (typeof d.userId === "string") setProfileId(d.userId);
      }
      if (memRes.ok) {
        const d = await memRes.json();
        if (Array.isArray(d.memories)) setMemories(d.memories);
      }
      if (prRes.ok) {
        const d = await prRes.json();
        if (Array.isArray(d.prs)) setPrs(d.prs);
      }
      if (projRes.ok) {
        const d = await projRes.json();
        if (Array.isArray(d.projects)) setProjects(d.projects);
      }
      if (twRes.ok) {
        const d = await twRes.json();
        setTwitterConfigured(Boolean(d.configured));
        if (Array.isArray(d.followQueue)) {
          setPendingFollowCount(
            d.followQueue.filter((f: { status: string }) => f.status === "pending")
              .length
          );
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const checkAuth = async () => {
      const params = new URLSearchParams(window.location.search);
      const urlKey = params.get("key");
      if (urlKey) {
        const res = await fetch("/api/admin-auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: urlKey }),
        });
        if (res.ok) {
          window.history.replaceState({}, "", "/control");
          setAuthenticated(true);
          loadAll();
          return;
        }
      }

      const res = await fetch("/api/admin-auth");
      const data = await res.json();
      setAuthenticated(Boolean(data.authenticated));
      if (data.authenticated) {
        loadAll();
      }
    };
    checkAuth();
  }, [loadAll]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await fetch("/api/admin-auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: adminKeyInput.trim() }),
    });
    if (res.ok) {
      setAdminKeyInput("");
      setAuthenticated(true);
      loadAll();
    } else {
      setErrorMsg("Chave de administrador inválida.");
    }
  };

  const handleCopyProfileId = async () => {
    if (!profileId) return;
    await navigator.clipboard.writeText(profileId);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const handleSyncProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = syncInput.trim();
    if (!clean) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await fetch("/api/identity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: clean }),
    });
    if (res.ok) {
      setProfileId(clean);
      setSyncInput("");
      setStatusMsg(`Perfil sincronizado para ${clean}.`);
      loadAll();
    } else {
      const d = await res.json();
      setErrorMsg(d?.error || "Código inválido.");
    }
  };

  const handleDeleteMemory = async (id: number) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    await fetch(`/api/memories?id=${id}`, { method: "DELETE" });
  };

  const handleTriggerSelfCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCodingPr) return;
    setIsCodingPr(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/self-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: prGoal.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao criar PR.");
      setPrGoal("");
      setStatusMsg(`PR criado: ${data.prUrl}`);
      loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao criar PR.");
    } finally {
      setIsCodingPr(false);
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingProject) return;
    setIsCreatingProject(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: projectIdea.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao criar projeto.");
      setProjectIdea("");
      setStatusMsg(`Projeto criado: ${data.repoUrl}`);
      loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao criar projeto.");
    } finally {
      setIsCreatingProject(false);
    }
  };

  const handleEditGithubProfile = async () => {
    if (isEditingGithub) return;
    setIsEditingGithub(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/github-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: projectIdea.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao editar perfil GitHub.");
      setStatusMsg(data.summary || "Perfil do GitHub atualizado!");
      loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erro ao editar perfil GitHub."
      );
    } finally {
      setIsEditingGithub(false);
    }
  };

  const handleRunTwitter = async (
    action: "cycle" | "notifications" | "profile" | "follow" | "queue_follow",
    e?: React.FormEvent
  ) => {
    e?.preventDefault();
    if (isRunningTwitter) return;
    setIsRunningTwitter(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/twitter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: twitterTopic.trim(), action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao rodar Twitter.");
      setTwitterTopic("");
      setStatusMsg(data.memorySummary || data.message || "Ação no X concluída.");
      loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao rodar Twitter.");
    } finally {
      setIsRunningTwitter(false);
    }
  };

  if (authenticated === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0c0716] text-pink-200">
        Verificando acesso...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0c0716] p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm space-y-4 rounded-2xl border border-pink-300/30 bg-[#1a0d24] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-2 text-pink-100">
            <Lock className="h-5 w-5 text-pink-400" />
            <h1 className="text-lg font-bold">Monika Control (Privado)</h1>
          </div>
          <p className="text-xs text-pink-200/70">
            Área restrita para gerenciar memórias, Daytona, GitHub e X.
          </p>
          <input
            type="password"
            value={adminKeyInput}
            onChange={(e) => setAdminKeyInput(e.target.value)}
            placeholder="ADMIN_SECRET..."
            className="w-full rounded-xl border border-pink-300/30 bg-black/40 px-3 py-2 text-sm text-white focus:outline-none"
          />
          {errorMsg && (
            <p className="text-xs font-semibold text-rose-400">{errorMsg}</p>
          )}
          <button
            type="submit"
            className="w-full cursor-pointer rounded-xl bg-pink-500 py-2 text-sm font-bold text-white hover:bg-pink-400"
          >
            Entrar
          </button>
        </form>
      </div>
    );
  }

  const coreMemories = memories.filter((m) => m.kind === "core");
  const episodicMemories = memories.filter((m) => m.kind === "episodic");
  const thoughtMemories = memories.filter((m) => m.kind === "thought");
  const twitterMemories = memories.filter((m) => m.kind === "twitter");

  return (
    <div className="min-h-screen overflow-y-auto bg-[#0c0716] px-4 py-6 text-pink-50 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-pink-300/20 pb-4">
          <div className="flex items-center gap-3">
            <Brain className="h-6 w-6 text-pink-400" />
            <div>
              <h1 className="text-xl font-extrabold text-white">
                Monika Control Studio
              </h1>
              <p className="text-xs text-pink-200/70">
                Painel privado de memórias, Daytona, GitHub e Twitter/X
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-pink-300/30 bg-white/5 px-3 py-1.5 text-xs font-semibold hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Atualizar
            </button>
            <Link
              href="/"
              className="flex items-center gap-1.5 rounded-xl bg-pink-500/80 px-3 py-1.5 text-xs font-bold text-white hover:bg-pink-500"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Voltar ao Chat
            </Link>
          </div>
        </header>

        {statusMsg && (
          <div className="rounded-xl border border-emerald-400/40 bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-200">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl border border-rose-400/40 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {/* Código Privado */}
          <div className="rounded-2xl border border-pink-300/25 bg-[#1a0d24] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-bold text-pink-200">
                <KeyRound className="h-4 w-4 text-pink-300" />
                Seu Código Privado
              </span>
              <button
                type="button"
                onClick={handleCopyProfileId}
                className="flex cursor-pointer items-center gap-1 rounded-md bg-pink-500/25 px-2 py-0.5 text-xs font-semibold hover:bg-pink-500/40"
              >
                {copiedId ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-300" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copiar
                  </>
                )}
              </button>
            </div>
            <p className="mb-3 font-[family-name:var(--font-mono)] text-xs text-pink-100/85">
              {profileId || "..."}
            </p>
            <form onSubmit={handleSyncProfile} className="flex gap-2">
              <input
                type="text"
                value={syncInput}
                onChange={(e) => setSyncInput(e.target.value)}
                placeholder="Colar código (ex: default)..."
                className="flex-1 rounded-xl border border-pink-300/25 bg-black/30 px-3 py-1.5 text-xs text-white focus:outline-none"
              />
              <button
                type="submit"
                className="cursor-pointer rounded-xl bg-pink-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-pink-400"
              >
                Sync
              </button>
            </form>
          </div>

          {/* Twitter / X */}
          <div className="rounded-2xl border border-sky-300/25 bg-[#1a0d24] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-bold text-sky-200">
                Twitter / X (@Monika_turing)
              </span>
              <span className="text-xs text-sky-200/70">
                {twitterConfigured ? "Conectado" : "Sem cookies"}
              </span>
            </div>
            <form
              onSubmit={(e) => handleRunTwitter("cycle", e)}
              className="flex gap-2"
            >
              <input
                type="text"
                value={twitterTopic}
                onChange={(e) => setTwitterTopic(e.target.value)}
                placeholder="Assunto pro tweet/bio ou @handle..."
                disabled={isRunningTwitter}
                className="flex-1 rounded-xl border border-sky-300/25 bg-black/30 px-3 py-1.5 text-xs text-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={isRunningTwitter}
                className="cursor-pointer rounded-xl bg-sky-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-400 disabled:opacity-50"
              >
                {isRunningTwitter ? "Rodando..." : "Postar"}
              </button>
            </form>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isRunningTwitter}
                onClick={() => handleRunTwitter("notifications")}
                className="flex-1 cursor-pointer rounded-xl border border-sky-300/25 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
              >
                Notificações
              </button>
              <button
                type="button"
                disabled={isRunningTwitter}
                onClick={() => handleRunTwitter("follow")}
                className="flex-1 cursor-pointer rounded-xl border border-sky-300/25 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
              >
                Seguir ({pendingFollowCount})
              </button>
              <button
                type="button"
                disabled={isRunningTwitter}
                onClick={() => handleRunTwitter("profile")}
                className="flex-1 cursor-pointer rounded-xl border border-sky-300/25 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
              >
                Perfil X
              </button>
              {twitterTopic.trim().startsWith("@") && (
                <button
                  type="button"
                  disabled={isRunningTwitter}
                  onClick={() => handleRunTwitter("queue_follow")}
                  className="w-full cursor-pointer rounded-xl border border-emerald-300/30 bg-emerald-500/20 px-2.5 py-1.5 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/35"
                >
                  + Adicionar {twitterTopic.trim()} na Fila de Follow
                </button>
              )}
            </div>
          </div>

          {/* Auto-PR */}
          <div className="rounded-2xl border border-pink-300/25 bg-[#1a0d24] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-bold text-pink-200">
                <GitPullRequest className="h-4 w-4 text-pink-300" />
                Auto-PR (Daytona + GitHub)
              </span>
              <span className="text-xs text-pink-200/60">{prs.length} PR(s)</span>
            </div>
            <form onSubmit={handleTriggerSelfCode} className="flex gap-2">
              <input
                type="text"
                value={prGoal}
                onChange={(e) => setPrGoal(e.target.value)}
                placeholder="Ideia de melhoria (ou vazio)..."
                disabled={isCodingPr}
                className="flex-1 rounded-xl border border-pink-300/25 bg-black/30 px-3 py-1.5 text-xs text-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={isCodingPr}
                className="cursor-pointer rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
              >
                {isCodingPr ? "Criando..." : "Criar PR"}
              </button>
            </form>
            {prs.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs">
                {prs.slice(0, 5).map((pr) => (
                  <li key={pr.id}>
                    <a
                      href={pr.pr_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-pink-300 underline hover:text-pink-100"
                    >
                      ↗ {pr.title}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Projetos da Monika */}
          <div className="rounded-2xl border border-indigo-300/25 bg-[#1a0d24] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-bold text-indigo-200">
                <FolderGit2 className="h-4 w-4 text-indigo-300" />
                Projetos da Monika (Monika-re)
              </span>
              <span className="text-xs text-indigo-200/60">
                {projects.length} repo(s)
              </span>
            </div>
            <form onSubmit={handleCreateProject} className="flex gap-2">
              <input
                type="text"
                value={projectIdea}
                onChange={(e) => setProjectIdea(e.target.value)}
                placeholder="Tema (ou deixe ela inventar)..."
                disabled={isCreatingProject}
                className="flex-1 rounded-xl border border-indigo-300/25 bg-black/30 px-3 py-1.5 text-xs text-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={isCreatingProject}
                className="cursor-pointer rounded-xl bg-gradient-to-r from-indigo-500 to-pink-500 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
              >
                {isCreatingProject ? "Criando..." : "Criar"}
              </button>
            </form>
            <button
              type="button"
              disabled={isEditingGithub}
              onClick={handleEditGithubProfile}
              className="mt-2 w-full cursor-pointer rounded-xl border border-indigo-300/30 bg-indigo-500/15 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/30 disabled:opacity-50"
            >
              {isEditingGithub
                ? "Atualizando Perfil GitHub..."
                : "Editar Perfil & README (github.com/Monika-re)"}
            </button>
            {projects.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs">
                {projects.slice(0, 5).map((p) => (
                  <li key={p.id}>
                    <a
                      href={p.repo_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-300 underline hover:text-indigo-100"
                    >
                      ↗ {p.name} ({p.language})
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Memórias */}
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { title: "Fatos Fixos (Core)", items: coreMemories },
            { title: "Lembranças de Conversas", items: episodicMemories },
            { title: "Memórias do Twitter / X", items: twitterMemories },
            { title: "Pensamentos Autônomos", items: thoughtMemories },
          ].map((group) => (
            <div
              key={group.title}
              className="rounded-2xl border border-pink-300/20 bg-[#1a0d24] p-4"
            >
              <h2 className="mb-3 text-xs font-bold tracking-wider text-pink-300 uppercase">
                {group.title} ({group.items.length})
              </h2>
              {group.items.length === 0 ? (
                <p className="text-xs text-pink-100/50">Vazio.</p>
              ) : (
                <ul className="max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
                  {group.items.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2"
                    >
                      <span>{m.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.id)}
                        className="shrink-0 cursor-pointer text-pink-300/60 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
