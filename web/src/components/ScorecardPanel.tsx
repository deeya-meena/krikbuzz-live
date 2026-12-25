import type { InningsHighlightSummary, InningsSummary, Scoreboard } from "../types";
import { InningsSummaryCard } from "./InningsSummaryCard";

function InningsTable({ inn }: { inn: InningsSummary }) {
  return (
    <div className="overflow-hidden rounded-xl border border-pitch-700/70 bg-pitch-900/90">
      <div className="flex items-center justify-between bg-pitch-850 px-4 py-2.5 border-b border-pitch-700/70">
        <div className="font-semibold text-sm text-white">
          {inn.battingTeam}{" "}
          <span className="text-xs font-normal text-slate-400">
            Innings {inn.innings}
          </span>
        </div>
        <div className="font-mono text-sm font-bold text-turf-400 tabular-nums">
          {inn.runs}/{inn.wickets}{" "}
          <span className="text-xs font-medium text-slate-400">
            ({inn.overs} ov • RR {inn.runRate.toFixed(2)})
          </span>
        </div>
      </div>

      {/* Batting */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-pitch-800 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="py-2 pl-4 pr-2 font-semibold">Batter</th>
              <th className="py-2 px-2 text-right font-semibold">R</th>
              <th className="py-2 px-2 text-right font-semibold">B</th>
              <th className="py-2 px-2 text-right font-semibold">4s</th>
              <th className="py-2 px-2 text-right font-semibold">6s</th>
              <th className="py-2 pl-2 pr-4 text-right font-semibold">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-pitch-800/70">
            {inn.batters.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-4 text-center text-slate-500">
                  No batting entries yet
                </td>
              </tr>
            ) : (
              inn.batters.map((b) => (
                <tr key={b.name} className="hover:bg-pitch-800/40">
                  <td className="py-2 pl-4 pr-2">
                    <div className="font-medium text-slate-100">
                      {b.name}
                      {!b.isOut && <span className="ml-1 text-turf-400">*</span>}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {b.isOut ? b.dismissal ?? "out" : "not out"}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-bold text-white tabular-nums">
                    {b.runs}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-400 tabular-nums">
                    {b.balls}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-300 tabular-nums">
                    {b.fours}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-300 tabular-nums">
                    {b.sixes}
                  </td>
                  <td className="py-2 pl-2 pr-4 text-right font-mono text-slate-400 tabular-nums">
                    {b.strikeRate.toFixed(1)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Extras footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-pitch-800 bg-pitch-950/50 px-4 py-2 text-[11px] text-slate-400">
        <span>Extras</span>
        <span className="font-mono text-slate-300">
          {inn.extras.total} (wd {inn.extras.wides}, nb {inn.extras.noBalls}, b{" "}
          {inn.extras.byes}, lb {inn.extras.legByes})
        </span>
      </div>

      {/* Bowling */}
      <div className="overflow-x-auto border-t border-pitch-700/70">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-pitch-800 bg-pitch-850/60 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="py-2 pl-4 pr-2 font-semibold">Bowler</th>
              <th className="py-2 px-2 text-right font-semibold">O</th>
              <th className="py-2 px-2 text-right font-semibold">R</th>
              <th className="py-2 px-2 text-right font-semibold">W</th>
              <th className="py-2 pl-2 pr-4 text-right font-semibold">Econ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-pitch-800/70">
            {inn.bowlers.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-4 text-center text-slate-500">
                  No bowling entries yet
                </td>
              </tr>
            ) : (
              inn.bowlers.map((bw) => (
                <tr key={bw.name} className="hover:bg-pitch-800/40">
                  <td className="py-2 pl-4 pr-2 font-medium text-slate-200">
                    {bw.name}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-300 tabular-nums">
                    {bw.overs}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-300 tabular-nums">
                    {bw.runs}
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-bold text-flare-400 tabular-nums">
                    {bw.wickets}
                  </td>
                  <td className="py-2 pl-2 pr-4 text-right font-mono text-slate-400 tabular-nums">
                    {bw.economy.toFixed(2)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScorecardPanel({
  scoreboard,
  inningsSummaries = [],
}: {
  scoreboard: Scoreboard | null;
  inningsSummaries?: InningsHighlightSummary[];
}) {
  if (!scoreboard) {
    return (
      <div className="rounded-xl border border-pitch-800 bg-pitch-900 p-6 text-center text-sm text-slate-400">
        Loading scorecard...
      </div>
    );
  }

  const orderedSummaries = [...inningsSummaries].sort(
    (a, b) => b.innings - a.innings
  );

  return (
    <div className="space-y-4">
      {orderedSummaries.map((summary) => (
        <InningsSummaryCard
          key={`${summary.cycle}-${summary.innings}`}
          summary={summary}
        />
      ))}
      {scoreboard.innings2 && <InningsTable inn={scoreboard.innings2} />}
      <InningsTable inn={scoreboard.innings1} />
    </div>
  );
}
