import { useState } from "react";
import { Play, Shield, Square, Zap } from "lucide-react";
import { api, ApiError } from "../api";

interface Props {
  matchId: string;
  token: string;
  simulatorRunning: boolean;
  onUpdated: () => void;
}

export function AdminBar({
  matchId,
  token,
  simulatorRunning,
  onUpdated,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function trigger(payload: Record<string, unknown>, label: string) {
    setBusy(true);
    setMsg(null);
    try {
      await api.simulate(matchId, payload, token);
      setMsg(`${label} executed`);
      onUpdated();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  const quickButtons: Array<{ label: string; payload: Record<string, unknown>; cls: string }> = [
    { label: "Dot", payload: { outcome: { kind: "runs", runs: 0 } }, cls: "text-slate-300 border-pitch-700" },
    { label: "+1", payload: { outcome: { kind: "runs", runs: 1 } }, cls: "text-sky-300 border-sky-500/40" },
    { label: "4!", payload: { outcome: { kind: "runs", runs: 4 } }, cls: "text-turf-400 border-turf-500/40" },
    { label: "6!", payload: { outcome: { kind: "runs", runs: 6 } }, cls: "text-gold-400 border-gold-500/40" },
    { label: "W", payload: { outcome: { kind: "wicket", wicketType: "caught" } }, cls: "text-flare-400 border-flare-500/40" },
    { label: "WD", payload: { outcome: { kind: "wide", extraRuns: 1 } }, cls: "text-amber-300 border-amber-500/40" },
    { label: "NB", payload: { outcome: { kind: "noball", batRuns: 0 } }, cls: "text-amber-300 border-amber-500/40" },
  ];

  return (
    <div className="rounded-xl border border-gold-500/35 bg-gold-500/[0.05] px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-gold-400">
          <Shield className="h-3.5 w-3.5" />
          Admin Umpire Console
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void trigger({ action: "ball" }, "Random ball")}
            className="inline-flex items-center gap-1 rounded-lg bg-turf-500 px-2.5 py-1 text-[11px] font-bold text-pitch-950 hover:bg-turf-400 disabled:opacity-50"
          >
            <Zap className="h-3 w-3" />
            Bowl
          </button>
          {quickButtons.map((b) => (
            <button
              key={b.label}
              type="button"
              disabled={busy}
              onClick={() => void trigger(b.payload, b.label)}
              className={`rounded-lg border bg-pitch-900 px-2 py-1 font-mono text-[11px] font-bold hover:bg-pitch-800 disabled:opacity-50 ${b.cls}`}
            >
              {b.label}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void trigger(
                { action: simulatorRunning ? "stop" : "start" },
                simulatorRunning ? "Stop loop" : "Start loop"
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-pitch-600 bg-pitch-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-pitch-800 disabled:opacity-50"
          >
            {simulatorRunning ? (
              <>
                <Square className="h-3 w-3 text-flare-400" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3 w-3 text-turf-400" />
                Auto
              </>
            )}
          </button>
        </div>
      </div>
      {msg && (
        <div className="mt-1.5 text-[11px] font-mono text-slate-400">{msg}</div>
      )}
    </div>
  );
}
