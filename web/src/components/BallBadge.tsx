import type { Ball } from "../types";

export function getBallLabel(ball: Ball): string {
  if (ball.isWicket) return "W";
  if (ball.extraType === "wide") return ball.extras > 1 ? `${ball.extras}wd` : "WD";
  if (ball.extraType === "noball") return ball.runs > 0 ? `${ball.runs}nb` : "NB";
  if (ball.extraType === "bye") return `${ball.extras}B`;
  if (ball.extraType === "legbye") return `${ball.extras}LB`;
  return String(ball.runs);
}

export function getBallTone(ball: Ball): string {
  if (ball.isWicket) {
    return "bg-flare-500/20 text-flare-400 border-flare-500/50 shadow-[0_0_12px_rgba(244,63,94,0.22)]";
  }
  if (ball.runs === 6) {
    return "bg-gold-500/25 text-gold-400 border-gold-400/60 shadow-[0_0_14px_rgba(251,191,36,0.24)]";
  }
  if (ball.runs === 4) {
    return "bg-turf-500/20 text-turf-400 border-turf-400/50 shadow-[0_0_12px_rgba(46,229,157,0.2)]";
  }
  if (ball.extraType === "wide" || ball.extraType === "noball") {
    return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  }
  if (ball.extraType === "bye" || ball.extraType === "legbye") {
    return "bg-sky-500/15 text-sky-300 border-sky-500/40";
  }
  if (ball.runs === 0) {
    return "bg-pitch-800 text-slate-400 border-pitch-700";
  }
  return "bg-sky-500/15 text-sky-200 border-sky-500/35";
}

export function BallBadge({
  ball,
  size = "md",
  animate = false,
}: {
  ball: Ball;
  size?: "sm" | "md" | "lg";
  animate?: boolean;
}) {
  const dims =
    size === "sm"
      ? "min-w-[28px] h-7 text-[11px] px-1.5"
      : size === "lg"
      ? "min-w-[40px] h-10 text-sm px-2"
      : "min-w-[34px] h-8 text-xs px-2";

  return (
    <span
      className={`inline-flex items-center justify-center rounded-full border font-mono font-bold tracking-tight tabular-nums select-none ${dims} ${getBallTone(
        ball
      )} ${animate ? "animate-pop-in" : ""}`}
      title={`Over ${ball.overDisplay} • seq #${ball.seq}`}
    >
      {getBallLabel(ball)}
    </span>
  );
}
