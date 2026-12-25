import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Mic, MicOff, Send, Sparkles } from "lucide-react";
import { api, ApiError } from "../api";

interface QaEntry {
  id: string;
  question: string;
  answer: string;
  source?: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const QUICK_PROMPTS = [
  "What is the current score and run rate?",
  "Who is the top scorer right now?",
  "Who is the best bowler so far?",
  "What do they need to win?",
];

export function AskAiPanel({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaEntry[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = getSpeechRecognitionCtor() !== null;

  useEffect(() => {
    setHistory([]);
    setError(null);
    setQuestion("");
    recognitionRef.current?.stop();
    setListening(false);
  }, [matchId]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  async function ask(rawQuestion: string) {
    const q = rawQuestion.trim();
    if (!q || loading) return;
    setLoading(true);
    setError(null);
    setQuestion("");

    try {
      const res = await api.askAi(matchId, q);
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          question: q,
          answer: res.answer,
          source: res.source,
        },
        ...prev,
      ]);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not get an AI answer"
      );
    } finally {
      setLoading(false);
    }
  }

  function handleVoiceToggle() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError("Voice input is not supported in this browser.");
      return;
    }

    setError(null);
    try {
      const recognition = new Ctor();
      recognition.lang = "en-IN";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? "";
        if (transcript) {
          setQuestion(transcript);
          void ask(transcript);
        }
      };

      recognition.onerror = (event) => {
        setListening(false);
        const code = event?.error ?? "";
        if (code === "not-allowed" || code === "service-not-allowed") {
          setError("Microphone permission denied. Please allow mic access to use voice.");
        } else if (code !== "aborted") {
          setError("Could not capture voice question. Please try again.");
        }
      };

      recognition.onend = () => {
        setListening(false);
      };

      recognitionRef.current = recognition;
      setListening(true);
      recognition.start();
    } catch {
      setListening(false);
      setError("Unable to start voice recognition.");
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  return (
    <div className="rounded-xl border border-pitch-700/80 bg-pitch-900 p-4 space-y-3.5">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-white">Ask Krikbuzz AI</h3>
          <p className="text-[11px] text-slate-400">
            Instant answers grounded in exact live ball data
          </p>
        </div>
      </div>

      {/* Quick prompt chips */}
      <div className="flex flex-wrap gap-1.5">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            disabled={loading}
            onClick={() => void ask(prompt)}
            className="rounded-full border border-pitch-700 bg-pitch-950 px-2.5 py-1 text-[11px] text-slate-300 hover:border-indigo-400/60 hover:text-indigo-200 transition-colors disabled:opacity-50"
          >
            {prompt}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={listening ? "Listening..." : "Ask about this match"}
          aria-label="Ask AI about this match"
          className="flex-1 rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleVoiceToggle}
          disabled={loading}
          aria-pressed={listening}
          aria-label={listening ? "Stop voice input" : "Ask with voice"}
          title={
            speechSupported
              ? listening
                ? "Stop listening"
                : "Ask with your voice"
              : "Voice input not supported in this browser"
          }
          className={`inline-flex items-center justify-center rounded-lg border px-3 py-2 text-sm transition-colors disabled:opacity-40 ${
            listening
              ? "border-flare-400 bg-flare-500/20 text-flare-300 animate-pulse"
              : "border-pitch-700 bg-pitch-950 text-slate-300 hover:border-indigo-400/60 hover:text-indigo-200"
          }`}
        >
          {listening ? (
            <MicOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Mic className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <button
          type="submit"
          disabled={loading || question.trim().length < 2}
          aria-label={loading ? "Getting answer" : "Submit question"}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-400 disabled:opacity-40 transition-colors"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </form>

      {listening && (
        <div role="status" aria-live="polite" className="text-[11px] font-medium text-indigo-300">
          Listening... speak your match question.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-flare-500/30 bg-flare-500/10 px-3 py-2 text-xs text-flare-300"
        >
          {error}
        </div>
      )}

      {history.length > 0 && (
        <div
          aria-live="polite"
          aria-label="AI answers"
          className="space-y-2.5 max-h-[320px] overflow-y-auto pr-1"
        >
          {history.map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-pitch-800 bg-pitch-950/70 p-3 text-xs space-y-1.5"
            >
              <div className="font-semibold text-indigo-300">
                Q: {item.question}
              </div>
              <p className="text-slate-200 leading-relaxed">{item.answer}</p>
              {item.source && (
                <div className="text-[10px] font-mono text-slate-500">
                  Source: {item.source}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
