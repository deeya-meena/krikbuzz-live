import { Sparkles, ListChecks } from "lucide-react";
import type { InningsHighlightSummary } from "../types";

export function InningsSummaryCard({
  summary,
}: {
  summary: InningsHighlightSummary;
}) {
  return (
    <article
      aria-label={`Innings ${summary.innings} summary`}
      className="rounded-xl border border-indigo-500/35 bg-gradient-to-br from-indigo-950/40 via-pitch-900 to-pitch-900 p-4 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <span className="text-xs font-bold uppercase tracking-wider text-indigo-200">
            Innings {summary.innings} Summary
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] font-mono">
          <span className="font-bold text-turf-400">
            {summary.battingTeam} {summary.runs}/{summary.wickets} ({summary.overs} ov)
          </span>
          <span className="inline-flex items-center gap-0.5 rounded-full border border-indigo-500/30 bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
            <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
            {summary.source === "gemini" ? "AI" : "Stats"}
          </span>
        </div>
      </div>

      <p className="text-xs font-semibold text-white leading-relaxed">
        {summary.headline}
      </p>

      <ol className="space-y-1.5 text-xs text-slate-300">
        {summary.highlights.map((item, idx) => (
          <li key={idx} className="flex items-start gap-2 leading-relaxed">
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[10px] font-bold text-indigo-300">
              {idx + 1}
            </span>
            <span>{item}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}
