import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { api, ApiError } from "../api";
import type { User } from "../types";

interface Props {
  onClose: () => void;
  onSuccess: (token: string, user: User) => void;
}

export function AuthModal({ onClose, onSuccess }: Props) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res =
        mode === "signup"
          ? await api.signup(email, password, name)
          : await api.login(email, password);
      onSuccess(res.token, res.user);
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Authentication failed"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-sm rounded-2xl border border-pitch-700 bg-pitch-900 p-5 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3.5 top-3.5 rounded-lg p-1 text-slate-400 hover:bg-pitch-800 hover:text-white"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>

        <h2 className="text-lg font-bold text-white">
          {mode === "signup" ? "Join Krikbuzz Live" : "Welcome Back"}
        </h2>
        <p className="mt-0.5 text-xs text-slate-400">
          Predict overs, climb the leaderboard & join live chat
        </p>

        <div className="mt-4 grid grid-cols-2 rounded-xl bg-pitch-950 p-1 border border-pitch-800 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
            className={`rounded-lg py-1.5 transition-colors ${
              mode === "signup"
                ? "bg-pitch-800 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Sign Up
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`rounded-lg py-1.5 transition-colors ${
              mode === "login"
                ? "bg-pitch-800 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Log In
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {mode === "signup" && (
            <label className="block">
              <span className="text-[11px] font-medium text-slate-400">
                Display Name
              </span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="ViratFan99"
                className="mt-1 w-full rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm text-white focus:border-turf-400 focus:outline-none"
              />
            </label>
          )}
          <label className="block">
            <span className="text-[11px] font-medium text-slate-400">
              Email
            </span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="mt-1 w-full rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm text-white focus:border-turf-400 focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-medium text-slate-400">
              Password
            </span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-1 w-full rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm text-white focus:border-turf-400 focus:outline-none"
            />
          </label>

          {error && (
            <div className="rounded-lg border border-flare-500/35 bg-flare-500/10 px-3 py-2 text-xs text-flare-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-turf-500 py-2.5 text-sm font-bold text-pitch-950 hover:bg-turf-400 disabled:opacity-50 transition-colors"
          >
            {loading
              ? "Please wait..."
              : mode === "signup"
              ? "Create Fan Account"
              : "Sign In"}
          </button>
        </form>
      </div>
    </div>
  );
}
