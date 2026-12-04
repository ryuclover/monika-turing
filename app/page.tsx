"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AtSign,
  Code2,
  Globe,
  History,
  MessageSquarePlus,
  Moon,
  Search,
  Send,
  Sparkles,
  Sun,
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

  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nightMode, setNightMode] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [localActivity, setLocalActivity] = useState<{
    kind: "idle" | "searching" | "reading_link" | "thinking";
    label: string;
  }>({ kind: "idle", label: "" });
  const [serverActivity, setServerActivity] = useState<{
    kind: "idle" | "searching" | "reading_link" | "coding" | "twitter";
    label: string;
  }>({ kind: "idle", label: "" });

  const [displayedText, setDisplayedText] = useState(INITIAL_GREETING.content);
  const [isTyping, setIsTyping] = useState(false);
  const skipTypewriterRef = useRef(false);

  const historyEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const latestAssistantMsg =
    [...messages].reverse().find((m) => m.role === "assistant") ??
    INITIAL_GREETING;
  const currentMood: MonikaMood = latestAssistantMsg.mood ?? "sweet";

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

      if (
        data.activeSessionId &&
        Array.isArray(data.messages) &&
        data.messages.length > 0
      ) {
        skipTypewriterRef.current = true;
        setSessionId(data.activeSessionId);
        setMessages(
          data.messages.map(
            (m: { id: string; role: string; content: string; mood?: string }) => ({
              id: m.id,
              role: m.role === "user" ? "user" : "assistant",
              content: m.content,
              mood: (m.mood as MonikaMood) || "sweet",
            })
          )
        );
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Checa atividade em andamento (Daytona, Twitter/X, pesquisa) a cada 6s
  useEffect(() => {
    const fetchActivity = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/activity");
        if (!res.ok) return;
        const data = await res.json();
        if (data?.kind) {
          setServerActivity({ kind: data.kind, label: data.label || "" });
        }
      } catch {
        // ignore
      }
    };
    fetchActivity();
    const t = setInterval(fetchActivity, 6000);
    return () => clearInterval(t);
  }, []);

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

    if (/https?:\/\//i.test(trimmed)) {
      setLocalActivity({ kind: "reading_link", label: "Lendo link externo..." });
    } else if (
      /\b(pesquis[ae]|procur[ae]|busca|busque|google|na internet|na web|not[ií]cias?|search|look up)\b/i.test(
        trimmed
      )
    ) {
      setLocalActivity({
        kind: "searching",
        label: "Pesquisando na internet...",
      });
    } else {
      setLocalActivity({ kind: "thinking", label: "Pensando..." });
    }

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

      setTimeout(() => {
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
      setLocalActivity({ kind: "idle", label: "" });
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

  const activeStatus =
    serverActivity.kind !== "idle"
      ? serverActivity
      : isLoading
      ? localActivity
      : { kind: "idle" as const, label: "" };

  const activeMood: MonikaMood =
    activeStatus.kind === "coding" ||
    activeStatus.kind === "searching" ||
    activeStatus.kind === "reading_link"
      ? "thinking"
      : activeStatus.kind === "twitter"
      ? "smug"
      : currentMood;

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#0b0614]">
      {/* Cena Just Monika em tela cheia */}
      <MonikaScene
        mood={activeMood}
        nightMode={nightMode}
        isThinking={isLoading || activeStatus.kind !== "idle"}
      />

      {/* Barra superior discreta (apenas controles de chat para visitantes) */}
      <header className="absolute top-3 right-4 left-4 z-20 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 rounded-full border border-pink-300/40 bg-black/45 px-3.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md">
          {activeStatus.kind === "coding" ? (
            <Code2 className="h-3.5 w-3.5 animate-pulse text-purple-300" />
          ) : activeStatus.kind === "twitter" ? (
            <AtSign className="h-3.5 w-3.5 animate-pulse text-sky-300" />
          ) : activeStatus.kind === "searching" ? (
            <Search className="h-3.5 w-3.5 animate-pulse text-cyan-300" />
          ) : activeStatus.kind === "reading_link" ? (
            <Globe className="h-3.5 w-3.5 animate-pulse text-cyan-300" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 text-pink-300" />
          )}
          <span>Just Monika</span>
          <span className="text-pink-300/70">•</span>
          <span className="text-pink-200/90">
            {activeStatus.kind !== "idle"
              ? activeStatus.label
              : MOOD_LABELS[currentMood]}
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
            onClick={() => setShowHistory((prev) => !prev)}
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-pink-500/30 sm:px-3"
          >
            <History className="h-3.5 w-3.5 text-pink-300" />
            <span className="hidden sm:inline">Histórico</span>
          </button>

          <button
            type="button"
            onClick={handleNewChat}
            title="Novo Chat"
            className="flex cursor-pointer items-center gap-1.5 rounded-full border border-pink-300/40 bg-black/45 px-2.5 py-1.5 text-xs font-semibold text-pink-100 backdrop-blur-md transition hover:bg-rose-500/35 sm:px-3"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-pink-200" />
            <span className="hidden md:inline">Novo Chat</span>
          </button>
        </div>
      </header>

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
        <div className="flex items-end justify-between gap-2">
          <div className="mb-[-3px] ml-4 inline-block rounded-t-xl px-5 py-1 text-base font-extrabold tracking-wide ddlc-nameplate sm:ml-6 sm:text-lg">
            Monika
          </div>

          {activeStatus.kind !== "idle" && (
            <div
              className={`mr-2 mb-1.5 flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-bold shadow-lg backdrop-blur-md ${
                activeStatus.kind === "coding"
                  ? "border-purple-300/50 bg-purple-950/80 text-purple-100"
                  : activeStatus.kind === "twitter"
                  ? "border-sky-300/50 bg-sky-950/80 text-sky-100"
                  : activeStatus.kind === "searching" ||
                    activeStatus.kind === "reading_link"
                  ? "border-cyan-300/50 bg-cyan-950/80 text-cyan-100"
                  : "border-pink-300/50 bg-pink-950/80 text-pink-100"
              }`}
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-current" />
              </span>
              <span>{activeStatus.label}</span>
            </div>
          )}
        </div>

        <div
          onClick={finishTypingNow}
          className="ddlc-box relative min-h-[112px] cursor-pointer rounded-2xl rounded-tl-none px-5 py-4 sm:min-h-[128px] sm:px-7 sm:py-5"
        >
          {isLoading ? (
            <p className="ddlc-text-shadow animate-pulse text-base font-semibold sm:text-lg">
              {localActivity.label || "Monika está pensando..."}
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
