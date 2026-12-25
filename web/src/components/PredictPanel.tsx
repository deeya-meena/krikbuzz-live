import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock, Trophy, XCircle, Zap } from "lucide-react";
import { api, ApiError } from "../api";
import type {
  LeaderboardEntry,
  Prediction,
  PredictionBucket,
  Scoreboard,
  User,
} from "../types";

const BUCKETS: Array<{ value: PredictionBucket; label: string; desc: string }> = [
  { value: "0-5", label: "0–5", desc: "Tight over" },
  { value: "6-10", label: "6–10", desc: "Par over" },
  { value: "11+", label: "11+", desc: "Big over!" },
];

interface Props {
  matchId: string;
  scoreboard: Scoreboard | null;
  token: string | null;
  user: User | null;
  leaderboard: LeaderboardEntry[];
  leaderboardLoading?: boolean;
  onRefreshLeaderboard: () => void;
  onRequireAuth: () => void;
}

function getSuggestedTarget(scoreboard: Scoreboard | null): {
  innings: number;
  over: number;
} {
  if (!scoreboard) return { innings: 1, over: 1 };
  const maxOvers = scoreboard.oversPerInnings;

  if (scoreboard.status === "completed") {
    return { innings: 1, over: 1 };
  }

  const currentInnings = scoreboard.currentInnings;
  const currentLegal = scoreboard.legalBalls;

  if (currentLegal === 0) {
    return { innings: currentInnings, over: 1 };
  }

  // Exact over break (e.g. 6 legal balls): next over (over 2) has NOT started yet.
  if (currentLegal % 6 === 0) {
    const completedOvers = currentLegal / 6;
    if (completedOvers >= maxOvers) {
      return currentInnings === 1
        ? { innings: 2, over: 1 }
        : { innings: 2, over: maxOvers };
    }
    return { innings: currentInnings, over: completedOvers + 1 };
  }

  // Mid-over: suggest the next unstarted over (or Inn 2 Ov 1 if in final over of Inn 1).
  const activeOver = Math.floor(currentLegal / 6) + 1;
  if (activeOver >= maxOvers) {
    return currentInnings === 1
      ? { innings: 2, over: 1 }
      : { innings: 2, over: maxOvers };
  }
  return { innings: currentInnings, over: activeOver + 1 };
}

export function PredictPanel({
  matchId,
  scoreboard,
  token,
  user,
  leaderboard,
  leaderboardLoading = false,
  onRefreshLeaderboard,
  onRequireAuth,
}: Props) {
  const maxOvers = scoreboard?.oversPerInnings ?? 6;
  const { innings: suggestedInnings, over: suggestedOver } =
    getSuggestedTarget(scoreboard);

  const [innings, setInnings] = useState(suggestedInnings);
  const [over, setOver] = useState(suggestedOver);
  const [bucket, setBucket] = useState<PredictionBucket>("6-10");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const userTouchedRef = useRef(false);

  useEffect(() => {
    userTouchedRef.current = false;
    setFeedback(null);
  }, [matchId]);

  useEffect(() => {
    if (userTouchedRef.current) return;
    setInnings(suggestedInnings);
    setOver(suggestedOver);
  }, [matchId, suggestedInnings, suggestedOver]);

  useEffect(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(matchId, token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
  }, [matchId, token, leaderboard]);

  async function handleSubmit() {
    if (!token) {
      onRequireAuth();
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(
        matchId,
        { innings, over, bucket },
        token
      );
      setFeedback({
        kind: "ok",
        text:
          res.note ??
          `Locked in ${bucket} runs for Innings ${innings}, Over ${over}!`,
      });
      userTouchedRef.current = false;
      const mine = await api.getMyPredictions(matchId, token);
      setMyPredictions(mine.predictions);
      onRefreshLeaderboard();
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : "Failed to save prediction";
      setFeedback({ kind: "err", text: msg });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Prediction Card */}
      <div className="rounded-xl border border-pitch-700/80 bg-pitch-900 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-turf-500/15 text-turf-400">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                Over Run Predictor
              </h3>
              <p className="text-[11px] text-slate-400">
                Exact bucket: +10 pts • Adjacent: +3 pts
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Innings
            </span>
            <select
              value={innings}
              onChange={(e) => {
                userTouchedRef.current = true;
                setInnings(Number(e.target.value));
              }}
              className="mt-1 w-full rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm font-mono text-white focus:border-turf-400 focus:outline-none"
            >
              <option value={1}>Innings 1</option>
              <option value={2}>Innings 2</option>
            </select>
          </label>
          <label className="block">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Over Number
            </span>
            <select
              value={over}
              onChange={(e) => {
                userTouchedRef.current = true;
                setOver(Number(e.target.value));
              }}
              className="mt-1 w-full rounded-lg border border-pitch-700 bg-pitch-950 px-3 py-2 text-sm font-mono text-white focus:border-turf-400 focus:outline-none"
            >
              {Array.from({ length: maxOvers }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  Over {n}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div role="group" aria-label="Runs bucket" className="mt-3 grid grid-cols-3 gap-2">
          {BUCKETS.map((b) => {
            const active = bucket === b.value;
            return (
              <button
                key={b.value}
                type="button"
                aria-pressed={active}
                onClick={() => setBucket(b.value)}
                className={`rounded-xl border px-2 py-2.5 text-center transition-all ${
                  active
                    ? "border-turf-400 bg-turf-500/15 text-turf-400 shadow-[0_0_16px_rgba(46,229,157,0.15)]"
                    : "border-pitch-700 bg-pitch-950/70 text-slate-300 hover:border-pitch-600"
                }`}
              >
                <div className="font-mono text-base font-bold">{b.label}</div>
                <div className="text-[10px] text-slate-400">{b.desc}</div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleSubmit}
          disabled={submitting}
          className="mt-3.5 w-full rounded-xl bg-turf-500 py-2.5 text-sm font-semibold text-pitch-950 hover:bg-turf-400 active:scale-[0.99] disabled:opacity-50 transition-all"
        >
          {!user
            ? "Sign in to lock prediction"
            : submitting
            ? "Locking in..."
            : `Predict ${bucket} runs • Inn ${innings} Ov ${over}`}
        </button>

        {feedback && (
          <div
            role={feedback.kind === "err" ? "alert" : "status"}
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === "ok"
                ? "border-turf-500/30 bg-turf-500/10 text-turf-300"
                : "border-flare-500/30 bg-flare-500/10 text-flare-300"
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* My recent predictions */}
      {user && myPredictions.length > 0 && (
        <div className="rounded-xl border border-pitch-700/70 bg-pitch-900 p-4">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Your Picks
          </h4>
          <div className="mt-2.5 space-y-1.5">
            {myPredictions.slice(0, 20).map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-lg bg-pitch-950/70 border border-pitch-800 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {p.status === "won" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-turf-400" />
                  ) : p.status === "partial" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-gold-400" />
                  ) : p.status === "lost" ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-flare-400" />
                  ) : p.status === "void" ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 shrink-0 text-gold-400" />
                  )}
                  <span className="font-mono text-slate-200 whitespace-nowrap">
                    M{p.cycle}&nbsp;&nbsp;Inn {p.innings}&nbsp;&nbsp;Ov {p.over}
                  </span>
                  <span className="rounded bg-pitch-800 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white shrink-0">
                    {p.bucket}
                  </span>
                </div>
                <span
                  className={`font-mono font-semibold shrink-0 ${
                    p.status === "won"
                      ? "text-turf-400"
                      : p.status === "partial"
                      ? "text-gold-400"
                      : p.status === "lost"
                      ? "text-flare-400"
                      : p.status === "void"
                      ? "text-slate-500"
                      : "text-slate-400"
                  }`}
                >
                  {p.status === "won"
                    ? `+${p.pointsAwarded} pts (${p.actualRuns}r)`
                    : p.status === "partial"
                    ? `+${p.pointsAwarded} pts (${p.actualRuns}r)`
                    : p.status === "lost"
                    ? `0 pts (${p.actualRuns}r)`
                    : p.status === "void"
                    ? "Void"
                    : "Pending"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Leaderboard */}
      <div className="rounded-xl border border-pitch-700/70 bg-pitch-900 p-4">
        <div className="flex items-center gap-2">
          <Trophy className="h-4 w-4 text-gold-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-white">Live Leaderboard</h3>
        </div>
        {leaderboardLoading && leaderboard.length === 0 ? (
          <p className="mt-3 text-center text-xs text-slate-400 py-4">
            Loading leaderboard...
          </p>
        ) : leaderboard.length === 0 ? (
          <p className="mt-3 text-center text-xs text-slate-500 py-4">
            No predictions yet — be the first to climb the board!
          </p>
        ) : (
          <div className="mt-3 space-y-1.5">
            {leaderboard.map((entry) => {
              const isMe = user?.id === entry.userId;
              return (
                <div
                  key={entry.userId}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                    isMe
                      ? "border-turf-500/40 bg-turf-500/10"
                      : "border-pitch-800 bg-pitch-950/60"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold ${
                        entry.rank === 1
                          ? "bg-gold-400 text-pitch-950"
                          : entry.rank === 2
                          ? "bg-slate-300 text-pitch-950"
                          : entry.rank === 3
                          ? "bg-amber-700 text-white"
                          : "bg-pitch-800 text-slate-400"
                      }`}
                    >
                      {entry.rank}
                    </span>
                    <span className="truncate font-medium text-slate-100">
                      {entry.name}
                      {isMe && (
                        <span className="ml-1 text-[10px] text-turf-400">(you)</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                    <span
                      className="text-[11px] text-slate-400"
                      title={
                        entry.partialPredictions
                          ? `${entry.correctPredictions} exact, ${entry.partialPredictions} adjacent out of ${entry.totalPredictions}`
                          : `${entry.correctPredictions} exact out of ${entry.totalPredictions}`
                      }
                    >
                      {entry.correctPredictions}/{entry.totalPredictions}
                    </span>
                    <span className="font-bold text-turf-400">
                      {entry.points} pts
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
