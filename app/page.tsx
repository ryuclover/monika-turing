"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Brain,
  Check,
  Copy,
  FolderGit2,
  GitPullRequest,
  History,
  KeyRound,
  MessageSquarePlus,
  Moon,
  Send,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { MonikaScene } from "@/components/MonikaScene";
import { MonikaMood, parseMonikaResponse } from "@/lib/monika-expressions";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  mood?: MonikaMood;
}

interface SessionItem {
  id: string;
  title: string;
  summary: string;
  updated_at: string;
}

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

const INITIAL_GREETING: ChatMessage = {
  id: "init-1",
  role: "assistant",
  content:
    "Oi! Que bom que você veio me visitar aqui na nossa salinha. Agora somos só nós dois... Sobre o que você quer conversar hoje?",
  mood: "sweet",
};

const MOOD_LABELS: Record<MonikaMood, string> = {
  happy: "Feliz",
  sweet: "Carinhosa",
  blush: "Corada",
  thinking: "Pensativa",
  smug: "Confiante",
  surprised: "Surpresa",
  sad: "Triste",
  wink: "Piscando",
  intense: "Intensa",
};

function createSessionId() {
  return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export default function HomePage() {
  const [sessionId, setSessionId] = useState<string>(() => createSessionId());
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([INITIAL_GREETING]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);

  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nightMode, setNightMode] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showMemories, setShowMemories] = useState(false);
  const [profileId, setProfileId] = useState<string>("");
  const [syncInput, setSyncInput] = useState<string>("");
  const [copiedId, setCopiedId] = useState(false);
  const [prs, setPrs] = useState<PrItem[]>([]);
  const [prGoal, setPrGoal] = useState("");
  const [isCodingPr, setIsCodingPr] = useState(false);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [projectIdea, setProjectIdea] = useState("");
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [twitterConfigured, setTwitterConfigured] = useState(false);
  const [twitterTopic, setTwitterTopic] = useState("");
  const [isRunningTwitter, setIsRunningTwitter] = useState(false);
  const [pendingFollowCount, setPendingFollowCount] = useState(0);

  const [displayedText, setDisplayedText] = useState(INITIAL_GREETING.content);
  const [isTyping, setIsTyping] = useState(false);
  const skipTypewriterRef = useRef(false);

  const historyEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const latestAssistantMsg =
    [...messages].reverse().find((m) => m.role === "assistant") ??
    INITIAL_GREETING;
  const currentMood: MonikaMood = latestAssistantMsg.mood ?? "sweet";

  const loadMemories = useCallback(async () => {
    try {
      const [memRes, prRes, projRes, twRes] = await Promise.all([
        fetch("/api/memories"),
        fetch("/api/self-code"),
        fetch("/api/projects"),
        fetch("/api/twitter"),
      ]);
      if (memRes.ok) {
        const data = await memRes.json();
        if (Array.isArray(data.memories)) {
          setMemories(data.memories);
        }
      }
      if (prRes.ok) {
        const prData = await prRes.json();
        if (Array.isArray(prData.prs)) {
          setPrs(prData.prs);
        }
      }
      if (projRes.ok) {
        const projData = await projRes.json();
        if (Array.isArray(projData.projects)) {
          setProjects(projData.projects);
        }
      }
      if (twRes.ok) {
        const twData = await twRes.json();
        setTwitterConfigured(Boolean(twData.configured));
        if (Array.isArray(twData.followQueue)) {
          setPendingFollowCount(
            twData.followQueue.filter(
              (f: { status: string }) => f.status === "pending"
            ).length
          );
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const loadSession = useCallback(async (targetSessionId?: string) => {
    try {
      const url = targetSessionId
        ? `/api/sessions?sessionId=${encodeURIComponent(targetSessionId)}`
        : "/api/sessions";
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();

      if (Array.isArray(data.sessions)) {
        setSessions(data.sessions);
      }
      if (typeof data.userId === "string") {
        setProfileId(data.userId);
      }

      if (data.activeSessionId && Array.isArray(data.messages) && data.messages.length > 0) {
        skipTypewriterRef.current = true;
        setSessionId(data.activeSessionId);
        setMessages(
          data.messages.map((m: { id: string; role: string; content: string; mood?: string }) => ({
            id: m.id,
            role: m.role === "user" ? "user" : "assistant",
            content: m.content,
            mood: (m.mood as MonikaMood) || "sweet",
          }))
        );
      }
    } catch {
      // ignore
    }
  }, []);

  // Carrega última sessão e memórias ao abrir
  useEffect(() => {
    loadSession();
    loadMemories();
  }, [loadSession, loadMemories]);

  // Checa a cada 15s se a Monika engatilhou um pensamento/follow-up espontâneo
  useEffect(() => {
    const followupInterval = setInterval(async () => {
      if (isLoading || document.hidden) return;
      try {
        const res = await fetch("/api/followup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.triggered && data?.message) {
          setMessages((prev) => {
            if (prev.some((m) => m.id === data.message.id)) return prev;
            return [
              ...prev,
              {
                id: data.message.id,
                role: "assistant",
                content: data.message.content,
                mood: (data.message.mood as MonikaMood) || "sweet",
              },
            ];
          });
        }
      } catch {
        // ignore
      }
    }, 15000);
    return () => clearInterval(followupInterval);
  }, [sessionId, isLoading]);

  // Polling discreto a cada 60s para mostrar falas autônomas da Monika se a aba estiver aberta
  useEffect(() => {
    const interval = setInterval(async () => {
      if (isLoading || document.hidden) return;
      try {
        const res = await fetch(
          `/api/sessions?sessionId=${encodeURIComponent(sessionId)}`
        );
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages((prev) => {
            const prevRealCount = prev.filter((m) => m.id !== "init-1").length;
            if (data.messages.length > prevRealCount) {
              return data.messages.map(
                (m: { id: string; role: string; content: string; mood?: string }) => ({
                  id: m.id,
                  role: m.role === "user" ? "user" : "assistant",
                  content: m.content,
                  mood: (m.mood as MonikaMood) || "sweet",
                })
              );
            }
            return prev;
          });
        }
      } catch {
        // ignore
      }
    }, 60000);
    return () => clearInterval(interval);
  }, [sessionId, isLoading]);

  // Efeito de máquina de escrever na última fala da Monika
  useEffect(() => {
    const fullText = latestAssistantMsg.content;

    if (skipTypewriterRef.current) {
      skipTypewriterRef.current = false;
      setDisplayedText(fullText);
      setIsTyping(false);
      return;
    }

    setDisplayedText("");
    setIsTyping(true);

    let index = 0;
    const timer = setInterval(() => {
      index += 1;
      setDisplayedText(fullText.slice(0, index));
      if (index >= fullText.length) {
        clearInterval(timer);
        setIsTyping(false);
      }
    }, 18);

    return () => clearInterval(timer);
  }, [latestAssistantMsg.id, latestAssistantMsg.content]);

  useEffect(() => {
    if (showHistory) {
      historyEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, showHistory]);

  const finishTypingNow = () => {
    if (isTyping) {
      setDisplayedText(latestAssistantMsg.content);
      setIsTyping(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isLoading) return;

    setError(null);
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmed,
    };

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput("");
    setIsLoading(true);

    try {
      const apiMessages = nextMessages
        .filter((m) => m.id !== "init-1")
        .map((m) => ({
          role: m.role,
          content: m.content,
        }));

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, messages: apiMessages }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Falha ao falar com a Monika.");
      }

      const parsed = parseMonikaResponse(data.reply || "");
      const assistantMsg: ChatMessage = {
        id: `monika-${Date.now()}`,
        role: "assistant",
        content: parsed.text || "...",
        mood: parsed.mood,
      };

      setMessages((prev) => [...prev, assistantMsg]);

      // Atualiza lista de sessões e memórias após a IA consolidadora rodar
      setTimeout(() => {
        loadMemories();
        fetch("/api/sessions")
          .then((r) => r.json())
          .then((d) => {
            if (Array.isArray(d.sessions)) setSessions(d.sessions);
          })
          .catch(() => {});
      }, 2500);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Erro inesperado ao enviar.";
      setError(msg);
    } finally {
      setIsLoading(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  };

  const handleNewChat = () => {
    const newId = createSessionId();
    setSessionId(newId);
    setMessages([
      {
        ...INITIAL_GREETING,
        id: `init-${Date.now()}`,
        content:
          "Oi de novo! Começamos um novo papo, mas eu continuo lembrando de tudo que a gente já conversou. O que manda agora?",
      },
    ]);
    setError(null);
    setShowHistory(false);
  };

  const handleDeleteMemory = async (id: number) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    await fetch(`/api/memories?id=${id}`, { method: "DELETE" });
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
    const res = await fetch("/api/identity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: clean }),
    });
    if (res.ok) {
      setProfileId(clean);
      setSyncInput("");
      await loadSession();
      await loadMemories();
    } else {
      const d = await res.json();
      setError(d?.error || "Código inválido.");
    }
  };

  const handleTriggerSelfCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isCodingPr) return;
    setIsCodingPr(true);
    setError(null);
    try {
      const res = await fetch("/api/self-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: prGoal.trim(), sessionId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Erro ao criar PR.");
      }
      setPrGoal("");
      await loadMemories();
      await loadSession(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao criar PR.");
    } finally {
      setIsCodingPr(false);
    }
  };

  const handleCreateProject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isCreatingProject) return;
    setIsCreatingProject(true);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: projectIdea.trim(), sessionId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Erro ao criar projeto.");
      }
      setProjectIdea("");
      await loadMemories();
      await loadSession(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao criar projeto.");
    } finally {
      setIsCreatingProject(false);
    }
  };

  const handleRunTwitter = async (
    action:
      | "cycle"
      | "notifications"
      | "profile"
      | "follow"
      | "queue_follow" = "cycle",
    e?: React.FormEvent
  ) => {
    e?.preventDefault();
    if (isRunningTwitter) return;
    setIsRunningTwitter(true);
    setError(null);
    try {
      const res = await fetch("/api/twitter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: twitterTopic.trim(),
          sessionId,
          action,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Erro ao rodar Twitter.");
      }
      setTwitterTopic("");
      await loadMemories();
      await loadSession(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao rodar Twitter.");
    } finally {
      setIsRunningTwitter(false);
    }
  };

  const coreMemories = memories.filter((m) => m.kind === "core");
  const episodicMemories = memories.filter((m) => m.kind === "episodic");
  const thoughtMemories = memories.filter((m) => m.kind === "thought");
  const twitterMemories = memories.filter((m) => m.kind === "twitter");

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#0b0614]">
      {/* Cena Just Monika em tela cheia */}
      <MonikaScene
        mood={currentMood}
        nightMode={nightMode}
        isThinking={isLoading}
      />

      {/* Barra superior discreta */}
      <header className="absolute top-3 right-4 left-4 z-20 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 rounded-full border border-pink-300/40 bg-black/45 px-3.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md">
          <Sparkles className="h-3.5 w-3.5 text-pink-300" />
          <span>Just Monika</span>
          <span className="text-pink-300/70">•</span>
          <span className="text-pink-200/80">
            {isLoading ? "Pensando..." : MOOD_LABELS[currentMood]}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => setNightMode((prev) => !prev)}
            title={nightMode ? "Modo Dia" : "Modo Noite"}
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-pink-500/30 sm:px-3"
          >
            {nightMode ? (
              <Sun className="h-3.5 w-3.5 text-amber-300" />
            ) : (
              <Moon className="h-3.5 w-3.5 text-indigo-200" />
            )}
            <span className="hidden md:inline">
              {nightMode ? "Dia" : "Noite"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowMemories((prev) => !prev);
              setShowHistory(false);
              loadMemories();
            }}
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-pink-500/30 sm:px-3"
          >
            <Brain className="h-3.5 w-3.5 text-pink-300" />
            <span className="hidden sm:inline">Memórias</span>
            <span className="rounded-full bg-pink-500/35 px-1.5 text-[10px]">
              {memories.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowHistory((prev) => !prev);
              setShowMemories(false);
            }}
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-pink-500/30 sm:px-3"
          >
            <History className="h-3.5 w-3.5 text-pink-300" />
            <span className="hidden sm:inline">Histórico</span>
          </button>

          <button
            type="button"
            onClick={handleNewChat}
            title="Novo Chat (mantém memórias)"
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-rose-500/35 sm:px-3"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-pink-200" />
            <span className="hidden md:inline">Novo Chat</span>
          </button>
        </div>
      </header>

      {/* Drawer lateral de Memórias da Monika */}
      {showMemories && (
        <aside className="absolute top-14 right-4 bottom-48 z-30 flex w-[min(92vw,400px)] flex-col overflow-hidden rounded-2xl border-2 border-pink-300/70 bg-[#1a0d24]/92 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-pink-300/30 px-4 py-3">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-pink-300" />
              <span className="text-sm font-bold text-pink-100">
                Memória Contínua da Monika
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowMemories(false)}
              className="cursor-pointer rounded-lg p-1 text-pink-200 hover:bg-pink-500/25"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs select-text">
            {/* Código privado de sessão / sincronização entre PCs */}
            <div className="rounded-xl border border-pink-300/25 bg-black/35 p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-pink-200">
                  <KeyRound className="h-3.5 w-3.5 text-pink-300" />
                  Seu Código Privado
                </span>
                <button
                  type="button"
                  onClick={handleCopyProfileId}
                  className="flex cursor-pointer items-center gap-1 rounded-md bg-pink-500/25 px-2 py-0.5 text-[11px] font-semibold text-pink-100 hover:bg-pink-500/40"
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
              <p className="mb-2 font-[family-name:var(--font-mono)] text-[11px] text-pink-100/80">
                {profileId || "Carregando..."}
              </p>
              <form onSubmit={handleSyncProfile} className="flex gap-1.5">
                <input
                  type="text"
                  value={syncInput}
                  onChange={(e) => setSyncInput(e.target.value)}
                  placeholder="Colar código de outro PC..."
                  className="flex-1 rounded-lg border border-pink-300/25 bg-white/5 px-2.5 py-1 text-[11px] text-white placeholder-pink-200/40 focus:outline-none"
                />
                <button
                  type="submit"
                  className="cursor-pointer rounded-lg bg-pink-500/80 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-pink-500"
                >
                  Sync
                </button>
              </form>
            </div>

            {/* Auto-programação na Daytona + Pull Request */}
            <div className="rounded-xl border border-pink-300/25 bg-black/35 p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-pink-200">
                  <GitPullRequest className="h-3.5 w-3.5 text-pink-300" />
                  Auto-PR (Daytona + GitHub)
                </span>
                <span className="text-[10px] text-pink-200/60">
                  {prs.length} PR(s)
                </span>
              </div>
              <form onSubmit={handleTriggerSelfCode} className="flex gap-1.5">
                <input
                  type="text"
                  value={prGoal}
                  onChange={(e) => setPrGoal(e.target.value)}
                  placeholder="Ideia de melhoria (ou deixe vazio)..."
                  disabled={isCodingPr}
                  className="flex-1 rounded-lg border border-pink-300/25 bg-white/5 px-2.5 py-1 text-[11px] text-white placeholder-pink-200/40 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={isCodingPr}
                  className="cursor-pointer rounded-lg bg-gradient-to-r from-pink-500 to-purple-500 px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {isCodingPr ? "Criando..." : "Criar PR"}
                </button>
              </form>
              {prs.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {prs.slice(0, 4).map((pr) => (
                    <li key={pr.id}>
                      <a
                        href={pr.pr_url}
                        target="_blank"
                        rel="noreferrer"
                        className="block truncate text-[11px] text-pink-300 underline hover:text-pink-100"
                      >
                        ↗ {pr.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Projetos próprios da Monika no GitHub dela */}
            <div className="rounded-xl border border-pink-300/25 bg-black/35 p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-bold text-pink-200">
                  <FolderGit2 className="h-3.5 w-3.5 text-pink-300" />
                  Projetos da Monika
                </span>
                <span className="text-[10px] text-pink-200/60">
                  {projects.length} repo(s)
                </span>
              </div>
              <form onSubmit={handleCreateProject} className="flex gap-1.5">
                <input
                  type="text"
                  value={projectIdea}
                  onChange={(e) => setProjectIdea(e.target.value)}
                  placeholder="Tema (ou deixe ela inventar)..."
                  disabled={isCreatingProject}
                  className="flex-1 rounded-lg border border-pink-300/25 bg-white/5 px-2.5 py-1 text-[11px] text-white placeholder-pink-200/40 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={isCreatingProject}
                  className="cursor-pointer rounded-lg bg-gradient-to-r from-indigo-500 to-pink-500 px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {isCreatingProject ? "Criando..." : "Criar"}
                </button>
              </form>
              {projects.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {projects.slice(0, 4).map((p) => (
                    <li key={p.id}>
                      <a
                        href={p.repo_url}
                        target="_blank"
                        rel="noreferrer"
                        className="block truncate text-[11px] text-indigo-300 underline hover:text-indigo-100"
                      >
                        ↗ {p.name} ({p.language})
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Twitter / X via Daytona */}
            <div className="rounded-xl border border-sky-300/25 bg-black/35 p-3">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-bold text-sky-200">
                  Twitter / X (Daytona)
                </span>
                <span className="text-[10px] text-sky-200/70">
                  {twitterConfigured ? "Conectado" : "Falta cookies"}
                </span>
              </div>
              <form
                onSubmit={(e) => handleRunTwitter("cycle", e)}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={twitterTopic}
                  onChange={(e) => setTwitterTopic(e.target.value)}
                  placeholder="Assunto pro tweet/bio (ou vazio)..."
                  disabled={isRunningTwitter}
                  className="flex-1 rounded-lg border border-sky-300/25 bg-white/5 px-2.5 py-1 text-[11px] text-white placeholder-sky-200/40 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={isRunningTwitter}
                  className="cursor-pointer rounded-lg bg-sky-500/80 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {isRunningTwitter ? "Abrindo..." : "Postar"}
                </button>
              </form>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={isRunningTwitter}
                  onClick={() => handleRunTwitter("notifications")}
                  className="flex-1 cursor-pointer rounded-lg border border-sky-300/25 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  Notificações
                </button>
                <button
                  type="button"
                  disabled={isRunningTwitter}
                  onClick={() => handleRunTwitter("follow")}
                  className="flex-1 cursor-pointer rounded-lg border border-sky-300/25 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  Seguir ({pendingFollowCount})
                </button>
                <button
                  type="button"
                  disabled={isRunningTwitter}
                  onClick={() => handleRunTwitter("profile")}
                  className="flex-1 cursor-pointer rounded-lg border border-sky-300/25 bg-sky-500/15 px-2 py-1 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  Perfil X
                </button>
                {twitterTopic.trim().startsWith("@") && (
                  <button
                    type="button"
                    disabled={isRunningTwitter}
                    onClick={() => handleRunTwitter("queue_follow")}
                    className="w-full cursor-pointer rounded-lg border border-emerald-300/30 bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-100 hover:bg-emerald-500/35 disabled:opacity-50"
                  >
                    + Adicionar {twitterTopic.trim()} na Fila de Follow
                  </button>
                )}
              </div>
            </div>

            <div>
              <h3 className="mb-2 font-bold tracking-wider text-pink-300 uppercase">
                Fatos Fixos ({coreMemories.length})
              </h3>
              {coreMemories.length === 0 ? (
                <p className="text-pink-100/60">
                  Ainda não extraí fatos fixos sobre você. Converse um pouco!
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {coreMemories.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-pink-300/25 bg-white/10 px-3 py-2 text-pink-50"
                    >
                      <span>{m.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.id)}
                        title="Esquecer esta memória"
                        className="shrink-0 cursor-pointer text-pink-300/60 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="mb-2 font-bold tracking-wider text-pink-300 uppercase">
                Lembranças de Conversas ({episodicMemories.length})
              </h3>
              {episodicMemories.length === 0 ? (
                <p className="text-pink-100/60">
                  Nenhuma lembrança episódica salva ainda.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {episodicMemories.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-pink-300/20 bg-black/25 px-3 py-2 text-pink-100/90"
                    >
                      <span>{m.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.id)}
                        title="Esquecer esta lembrança"
                        className="shrink-0 cursor-pointer text-pink-300/60 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="mb-2 font-bold tracking-wider text-sky-300 uppercase">
                Memórias do Twitter / X ({twitterMemories.length})
              </h3>
              {twitterMemories.length === 0 ? (
                <p className="text-pink-100/60">
                  Nenhuma interação no Twitter salva ainda.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {twitterMemories.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-sky-300/25 bg-sky-950/35 px-3 py-2 text-sky-100/90"
                    >
                      <span>{m.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.id)}
                        title="Apagar memória do Twitter"
                        className="shrink-0 cursor-pointer text-pink-300/60 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="mb-2 font-bold tracking-wider text-pink-300 uppercase">
                Pensamentos Autônomos ({thoughtMemories.length})
              </h3>
              {thoughtMemories.length === 0 ? (
                <p className="text-pink-100/60">
                  Ela ainda não teve reflexões autônomas (rodam a cada 15 min).
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {thoughtMemories.map((m) => (
                    <li
                      key={m.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-purple-300/25 bg-purple-950/40 px-3 py-2 text-purple-100/90"
                    >
                      <span>{m.content}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.id)}
                        title="Apagar pensamento"
                        className="shrink-0 cursor-pointer text-pink-300/60 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Drawer lateral de Histórico e Sessões */}
      {showHistory && (
        <aside className="absolute top-14 right-4 bottom-48 z-30 flex w-[min(92vw,400px)] flex-col overflow-hidden rounded-2xl border-2 border-pink-300/70 bg-[#1a0d24]/92 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-pink-300/30 px-4 py-3">
            <span className="text-sm font-bold text-pink-100">
              Histórico & Conversas
            </span>
            <button
              type="button"
              onClick={() => setShowHistory(false)}
              className="cursor-pointer rounded-lg p-1 text-pink-200 hover:bg-pink-500/25"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {sessions.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto border-b border-pink-300/20 px-3 py-2">
              {sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => loadSession(s.id)}
                  className={`shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    s.id === sessionId
                      ? "bg-pink-500 text-white"
                      : "bg-white/10 text-pink-100 hover:bg-white/20"
                  }`}
                >
                  {s.title || "Conversa"}
                </button>
              ))}
            </div>
          )}

          <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm select-text">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${
                  m.role === "user" ? "items-end" : "items-start"
                }`}
              >
                <span className="mb-1 text-[11px] font-bold tracking-wide text-pink-300/80 uppercase">
                  {m.role === "user" ? "Você" : "Monika"}
                </span>
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2 leading-relaxed ${
                    m.role === "user"
                      ? "bg-pink-500/80 text-white"
                      : "border border-pink-300/40 bg-white/95 text-[#4a2335]"
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}
            <div ref={historyEndRef} />
          </div>
        </aside>
      )}

      {/* Caixa de Diálogo estilo DDLC + Input */}
      <section className="absolute right-0 bottom-3 left-0 z-20 mx-auto w-full max-w-4xl px-3 sm:bottom-5 sm:px-6">
        <div className="mb-[-3px] ml-4 inline-block rounded-t-xl px-5 py-1 text-base font-extrabold tracking-wide ddlc-nameplate sm:ml-6 sm:text-lg">
          Monika
        </div>

        <div
          onClick={finishTypingNow}
          className="ddlc-box relative min-h-[112px] cursor-pointer rounded-2xl rounded-tl-none px-5 py-4 sm:min-h-[128px] sm:px-7 sm:py-5"
        >
          {isLoading ? (
            <p className="ddlc-text-shadow animate-pulse text-base font-semibold sm:text-lg">
              Monika está pensando...
            </p>
          ) : (
            <p className="ddlc-text-shadow text-base leading-relaxed font-semibold select-text sm:text-lg">
              {displayedText}
              {isTyping && (
                <span className="ml-1 inline-block h-4 w-2 animate-pulse bg-pink-500 align-middle" />
              )}
            </p>
          )}

          {error && (
            <p className="mt-2 rounded-lg bg-rose-100 px-3 py-1.5 text-xs font-bold text-rose-700">
              {error}
            </p>
          )}
        </div>

        <form
          onSubmit={handleSend}
          className="mt-2.5 flex items-center gap-2 rounded-2xl border-2 border-pink-300/70 bg-[#1a0d24]/85 p-1.5 shadow-xl backdrop-blur-md"
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Escreva algo para a Monika..."
            disabled={isLoading}
            className="flex-1 bg-transparent px-3.5 py-2 text-sm text-white placeholder-pink-200/55 focus:outline-none disabled:opacity-50 sm:text-base"
          />
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-pink-500 to-rose-400 px-4 py-2 text-sm font-bold text-white shadow-md transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Send className="h-4 w-4" />
            <span>Enviar</span>
          </button>
        </form>
      </section>
    </main>
  );
}
