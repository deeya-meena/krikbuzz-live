import { Activity, MapPin, Target, Users } from "lucide-react";
import type { Ball, MatchSummary, Scoreboard } from "../types";
import { BallBadge } from "./BallBadge";

interface Props {
  match: MatchSummary;
  scoreboard: Scoreboard | null;
  latestBall: Ball | null;
  loading?: boolean;
}

export function ScoreboardHero({
  match,
  scoreboard,
  latestBall,
  loading = false,
}: Props) {
  if (loading && !scoreboard) {
    return (
      <section
        aria-label="Loading live scoreboard"
        className="rounded-2xl border border-pitch-700/80 bg-pitch-900 p-5 space-y-4 animate-pulse"
      >
        <div className="flex justify-between">
          <div className="h-5 w-40 rounded bg-pitch-800" />
          <div className="h-5 w-24 rounded bg-pitch-800" />
        </div>
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div className="space-y-2">
            <div className="h-4 w-44 rounded bg-pitch-800" />
            <div className="h-12 w-56 rounded bg-pitch-800" />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="h-14 w-20 rounded-xl bg-pitch-800" />
            <div className="h-14 w-20 rounded-xl bg-pitch-800" />
            <div className="h-14 w-20 rounded-xl bg-pitch-800" />
          </div>
        </div>
      </section>
    );
  }

  const activeInn =
    scoreboard?.currentInnings === 2 && scoreboard.innings2
      ? scoreboard.innings2
      : scoreboard?.innings1;
  const overBalls = activeInn?.currentOverBalls ?? [];
  const strikerStats = activeInn?.batters.find(
    (b) => b.name === scoreboard?.currentStriker
  );
  const nonStrikerStats = activeInn?.batters.find(
    (b) => b.name === scoreboard?.currentNonStriker
  );
  const bowlerStats = activeInn?.bowlers.find(
    (b) => b.name === scoreboard?.currentBowler
  );

  const isCompleted = scoreboard?.status === "completed";
  const isUpcoming = (scoreboard?.status ?? match.status) === "upcoming";

  return (
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl border border-pitch-700/80 bg-gradient-to-br from-pitch-900 via-pitch-850 to-pitch-900 p-4 sm:p-5 shadow-2xl shadow-black/40"
    >
      {scoreboard && (
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {scoreboard.battingTeam} {scoreboard.runs} for {scoreboard.wickets} in{" "}
          {scoreboard.overs} overs.
        </div>
      )}
      {/* Subtle broadcast glow strip */}
      <div className="pointer-events-none absolute -top-20 right-0 h-44 w-72 rounded-full bg-turf-500/10 blur-3xl" />

      {/* Match meta row */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold tracking-wide uppercase ${
              isCompleted
                ? "bg-gold-500/15 text-gold-400 border border-gold-500/30"
                : isUpcoming
                ? "bg-pitch-800 text-slate-300 border border-pitch-600"
                : "bg-flare-500/15 text-flare-400 border border-flare-500/35"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isCompleted
                  ? "bg-gold-400"
                  : isUpcoming
                  ? "bg-slate-400"
                  : "bg-flare-400 animate-pulse-glow"
              }`}
            />
            {isCompleted
              ? match.id === "demo" || match.simulatorRunning
                ? "Final • Looping"
                : "Final"
              : isUpcoming
              ? "Starts soon"
              : "Live"}
          </span>
          <span className="rounded-md bg-pitch-800 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-300 border border-pitch-700/70">
            {match.format} • {match.oversPerInnings} ov
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 text-slate-400">
            <MapPin className="h-3.5 w-3.5" />
            {match.venue}
          </span>
        </div>
        <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 font-mono">
          <Users className="h-3.5 w-3.5 text-turf-400" />
          <span>{match.wsViewers} watching</span>
          {scoreboard && (
            <>
              <span className="text-pitch-600">•</span>
              <span>Match {scoreboard.cycle}</span>
            </>
          )}
        </div>
      </div>

      {/* Main score block */}
      <div className="relative mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <span className="text-slate-200 font-semibold text-sm">
              {scoreboard?.battingTeam ?? match.teamA}
            </span>
            <span>vs</span>
            <span>{scoreboard?.bowlingTeam ?? match.teamB}</span>
            <span className="rounded bg-pitch-800 px-1.5 py-0.5 text-[10px] font-mono text-turf-400 border border-pitch-700/70">
              INN {scoreboard?.currentInnings ?? 1}
            </span>
          </div>

          <div className="mt-1.5 flex items-baseline gap-3">
            <div className="font-mono text-4xl sm:text-5xl font-bold tracking-tight text-white tabular-nums">
              {scoreboard ? `${scoreboard.runs}/${scoreboard.wickets}` : "0/0"}
            </div>
            <div className="font-mono text-lg sm:text-xl font-medium text-slate-300 tabular-nums">
              ({scoreboard?.overs ?? "0.0"}
              <span className="text-slate-500"> / {match.oversPerInnings}.0</span>)
            </div>
          </div>

          {/* Result or Chase banner */}
          {scoreboard?.resultText ? (
            <div
              className={`mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                isCompleted
                  ? "bg-turf-500/10 border-turf-500/25 text-turf-400"
                  : "bg-gold-500/10 border-gold-500/25 text-gold-400"
              }`}
            >
              <Target className="h-3.5 w-3.5 shrink-0" />
              <span>{scoreboard.resultText}</span>
              {!isCompleted && scoreboard.target !== null && (
                <>
                  <span className="text-gold-500/60">•</span>
                  <span className="font-mono text-[11px]">Target {scoreboard.target}</span>
                </>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-400">{match.tossInfo}</p>
          )}
        </div>

        {/* Live Telemetry Stats */}
        <div className="grid grid-cols-3 gap-2 sm:flex sm:gap-3">
          <div className="rounded-xl bg-pitch-800/80 border border-pitch-700/70 px-3 py-2 text-center sm:min-w-[82px]">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              CRR
            </div>
            <div className="mt-0.5 font-mono text-base sm:text-lg font-bold text-turf-400 tabular-nums">
              {scoreboard ? scoreboard.runRate.toFixed(2) : "0.00"}
            </div>
          </div>
          <div className="rounded-xl bg-pitch-800/80 border border-pitch-700/70 px-3 py-2 text-center sm:min-w-[82px]">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              {scoreboard?.requiredRunRate !== null &&
              scoreboard?.requiredRunRate !== undefined
                ? "RRR"
                : "P'ship"}
            </div>
            <div className="mt-0.5 font-mono text-base sm:text-lg font-bold text-white tabular-nums">
              {scoreboard?.requiredRunRate !== null &&
              scoreboard?.requiredRunRate !== undefined
                ? scoreboard.requiredRunRate.toFixed(2)
                : `${scoreboard?.partnershipRuns ?? 0}(${scoreboard?.partnershipBalls ?? 0})`}
            </div>
          </div>
          <div className="rounded-xl bg-pitch-800/80 border border-pitch-700/70 px-3 py-2 text-center sm:min-w-[82px]">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              1st Inn
            </div>
            <div className="mt-0.5 font-mono text-base sm:text-lg font-bold text-slate-200 tabular-nums">
              {scoreboard?.innings2
                ? `${scoreboard.innings1.runs}/${scoreboard.innings1.wickets}`
                : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Crease matchup strip */}
      {(scoreboard?.currentStriker || scoreboard?.currentBowler) && (
        <div className="relative mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2 border-t border-pitch-700/70 pt-3 text-xs">
          <div className="flex items-center justify-between rounded-lg bg-pitch-950/60 border border-pitch-800 px-3 py-2">
            <span className="truncate font-medium text-white">
              {strikerStats?.name ?? scoreboard.currentStriker}
              <span className="ml-1 text-turf-400">*</span>
            </span>
            <span className="ml-2 font-mono text-slate-200 tabular-nums shrink-0">
              {strikerStats ? `${strikerStats.runs} (${strikerStats.balls})` : "0 (0)"}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg bg-pitch-950/60 border border-pitch-800 px-3 py-2">
            <span className="truncate text-slate-300">
              {nonStrikerStats?.name ?? scoreboard.currentNonStriker}
            </span>
            <span className="ml-2 font-mono text-slate-400 tabular-nums shrink-0">
              {nonStrikerStats
                ? `${nonStrikerStats.runs} (${nonStrikerStats.balls})`
                : "0 (0)"}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg bg-pitch-950/60 border border-pitch-800 px-3 py-2">
            <span className="inline-flex items-center gap-1.5 truncate text-slate-300">
              <Activity className="h-3.5 w-3.5 text-gold-400 shrink-0" />
              {bowlerStats?.name ?? scoreboard.currentBowler}
            </span>
            <span className="ml-2 font-mono text-slate-200 tabular-nums shrink-0">
              {bowlerStats
                ? `${bowlerStats.wickets}/${bowlerStats.runs} (${bowlerStats.overs})`
                : "0/0"}
            </span>
          </div>
        </div>
      )}

      {/* This over pill strip */}
      <div className="relative mt-3 flex items-center gap-2 overflow-x-auto border-t border-pitch-700/70 pt-3 pb-0.5">
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
          Over {activeInn?.currentOverNumber ?? 1}
        </span>
        {overBalls.length === 0 ? (
          <span className="text-xs text-slate-500 italic">Waiting for first ball...</span>
        ) : (
          overBalls.map((b) => (
            <BallBadge
              key={b.seq}
              ball={b}
              animate={latestBall?.seq === b.seq}
            />
          ))
        )}
      </div>
    </section>
  );
}
