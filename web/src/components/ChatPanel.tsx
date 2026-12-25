import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Send, ShieldCheck } from "lucide-react";
import { api, ApiError } from "../api";
import type { ChatMessage, User } from "../types";

interface Props {
  matchId: string;
  messages: ChatMessage[];
  loading?: boolean;
  token: string | null;
  user: User | null;
  onRequireAuth: () => void;
}

export function ChatPanel({
  matchId,
  messages,
  loading = false,
  token,
  user,
  onRequireAuth,
}: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{
    status: number;
    message: string;
    retryAfterSeconds?: number;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setErrorBanner(null);
    setText("");
  }, [matchId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!token) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setErrorBanner(null);
    try {
      await api.sendChat(matchId, trimmed, token);
      setText("");
    } catch (err) {
      if (err instanceof ApiError) {
        const retryAfter =
          typeof err.data?.retryAfterSeconds === "number"
            ? err.data.retryAfterSeconds
            : undefined;
        setErrorBanner({
          status: err.status,
          message: err.message,
          retryAfterSeconds: retryAfter,
        });
      } else {
        setErrorBanner({ status: 500, message: "Failed to send message" });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-[440px] flex-col rounded-xl border border-pitch-700/80 bg-pitch-900 overflow-hidden">
      <div className="flex items-center justify-between border-b border-pitch-800 bg-pitch-850 px-4 py-2.5">
        <span className="text-sm font-semibold text-white">Live Fan Chat</span>
        <span className="inline-flex items-center gap-1 rounded-full bg-turf-500/10 border border-turf-500/25 px-2 py-0.5 text-[10px] font-medium text-turf-400">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          AI Moderated • 5/10s
        </span>
      </div>

      {/* Message stream */}
      <div
        role="log"
        aria-live="polite"
        aria-label="Fan chat messages"
        className="flex-1 overflow-y-auto p-3 space-y-2"
      >
        {loading ? (
          <div className="py-12 text-center text-xs text-slate-400">
            Loading chat messages...
          </div>
        ) : messages.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No fan messages yet. Start the banter!
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = user?.id === msg.userId;
            return (
              <div
                key={msg.id}
                className={`rounded-lg px-3 py-2 text-xs ${
                  isMine
                    ? "bg-turf-500/10 border border-turf-500/25 ml-6"
                    : "bg-pitch-950/70 border border-pitch-800 mr-6"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-slate-100">
                      {msg.userName}
                    </span>
                    {msg.userRole === "admin" && (
                      <span className="rounded bg-gold-500/20 px-1 py-0.2 text-[9px] font-bold uppercase text-gold-400">
                        Admin
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-slate-500">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <p className="mt-1 text-slate-300 leading-relaxed break-words">
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Moderation / rate-limit alert */}
      {errorBanner && (
        <div
          role="alert"
          className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-flare-500/40 bg-flare-500/10 px-3 py-2 text-xs text-flare-300"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {errorBanner.status === 429
              ? `Slow down, max 5 messages per 10 seconds${
                  errorBanner.retryAfterSeconds
                    ? ` (retry in ${errorBanner.retryAfterSeconds}s)`
                    : ""
                }`
              : errorBanner.status === 422
              ? errorBanner.message || "That message was blocked by moderation"
              : errorBanner.message}
          </span>
        </div>
      )}

      {/* Input form */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-pitch-800 bg-pitch-950/70 p-2.5"
      >
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            user ? "Drop a reaction..." : "Sign in to join live chat..."
          }
          aria-label="Chat message"
          maxLength={500}
          className="flex-1 rounded-lg border border-pitch-700 bg-pitch-900 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-turf-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || (!!user && !text.trim())}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-turf-500 text-pitch-950 hover:bg-turf-400 disabled:opacity-40 transition-colors"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
