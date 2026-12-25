import { Sparkles, Radio } from "lucide-react";
import type { Ball } from "../types";
import { BallBadge } from "./BallBadge";

export function CommentaryFeed({
  balls,
  latestSeq,
  loading = false,
}: {
  balls: Ball[];
  latestSeq: number | null;
  loading?: boolean;
}) {
  const ordered = [...balls].sort((a, b) => b.seq - a.seq);
  const newest = ordered[0] ?? null;

  if (loading && ordered.length === 0) {
    return (
      <div
        aria-label="Loading ball-by-ball commentary"
        className="space-y-2.5"
      >
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-20 rounded-xl border border-pitch-800 bg-pitch-900/70 animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (ordered.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-pitch-700 bg-pitch-900/50 py-14 text-center">
        <Radio className="h-7 w-7 text-turf-400 animate-pulse-glow" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-slate-200">
          Waiting for live deliveries...
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Balls stream in real time over WebSocket
        </p>
      </div>
    );
  }

  return (
    <section aria-label="Ball-by-ball commentary" className="space-y-2.5">
      {newest && (
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          Over {newest.overDisplay}: {newest.commentary}
        </div>
      )}
      {ordered.map((ball) => {
        const isFresh = latestSeq === ball.seq;
        const isHighlight = ball.isWicket || ball.runs === 6 || ball.runs === 4;

        return (
          <article
            key={ball.seq}
            className={`group rounded-xl border p-3.5 transition-all ${
              isFresh ? "animate-pop-in" : ""
            } ${
              ball.isWicket
                ? "border-flare-500/40 bg-flare-500/[0.06]"
                : ball.runs === 6
                ? "border-gold-500/35 bg-gold-500/[0.05]"
                : ball.runs === 4
                ? "border-turf-500/30 bg-turf-500/[0.04]"
                : "border-pitch-800 bg-pitch-900/80 hover:border-pitch-700"
            }`}
          >
            <div className="flex items-start gap-3">
              <div className="flex flex-col items-center gap-1 shrink-0 pt-0.5">
                <BallBadge ball={ball} size="md" />
                <span className="font-mono text-[10px] font-medium text-slate-400 tabular-nums">
                  {ball.overDisplay}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-200">
                    {ball.bowler}{" "}
                    <span className="font-normal text-slate-500">to</span>{" "}
                    {ball.batter}
                    {!ball.isLegal && (
                      <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-mono text-amber-300 border border-amber-500/30">
                        {ball.extraType?.toUpperCase()}
                      </span>
                    )}
                    {isHighlight && ball.isWicket && (
                      <span className="ml-2 rounded bg-flare-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-flare-400">
                        Wicket
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-500">
                    {ball.aiCommentary && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300 border border-indigo-500/30">
                        <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                        AI
                      </span>
                    )}
                    <span>#{ball.seq}</span>
                  </div>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-slate-300">
                  {ball.commentary}
                </p>
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
}
