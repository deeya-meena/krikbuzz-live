import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Bell,
  BellOff,
  LogOut,
  MessageSquare,
  Radio,
  Sparkles,
  Trophy,
  User as UserIcon,
  Wifi,
  WifiOff,
} from "lucide-react";
import { ApiError, api, getWsUrl } from "./api";
import { AdminBar } from "./components/AdminBar";
import { AskAiPanel } from "./components/AskAiPanel";
import { AuthModal } from "./components/AuthModal";
import { ChatPanel } from "./components/ChatPanel";
import { CommentaryFeed } from "./components/CommentaryFeed";
import { InningsSummaryCard } from "./components/InningsSummaryCard";
import { PredictPanel } from "./components/PredictPanel";
import { ScoreboardHero } from "./components/ScoreboardHero";
import { ScorecardPanel } from "./components/ScorecardPanel";
import type {
  Ball,
  ChatMessage,
  InningsHighlightSummary,
  LeaderboardEntry,
  MatchSummary,
  Scoreboard,
  User,
} from "./types";

type MainTab = "commentary" | "scorecard" | "predict" | "chat" | "ask";

const TOKEN_KEY = "krikbuzz_jwt";
const USER_KEY = "krikbuzz_user";
const NOTIFY_KEY = "krikbuzz_notify_wickets";

interface OfflineSnapshot {
  scoreboard: Scoreboard;
  inningsSummaries: InningsHighlightSummary[];
  savedAt: string;
}

function offlineCacheKey(matchId: string): string {
  return `krikbuzz_offline_sb_${matchId}`;
}

function saveOfflineSnapshot(
  matchId: string,
  scoreboard: Scoreboard,
  inningsSummaries: InningsHighlightSummary[]
): void {
  try {
    const snap: OfflineSnapshot = {
      scoreboard,
      inningsSummaries,
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(offlineCacheKey(matchId), JSON.stringify(snap));
  } catch {
    // ignore storage quota errors
  }
}

function loadOfflineSnapshot(matchId: string): OfflineSnapshot | null {
  try {
    const raw = localStorage.getItem(offlineCacheKey(matchId));
    return raw ? (JSON.parse(raw) as OfflineSnapshot) : null;
  } catch {
    return null;
  }
}

function readNotifyPref(): boolean {
  try {
    return (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted" &&
      localStorage.getItem(NOTIFY_KEY) === "true"
    );
  } catch {
    return false;
  }
}

async function triggerWicketNotification(
  matchTitle: string,
  ball: Ball,
  scoreboard: Scoreboard
): Promise<void> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return;
  }
  const title = `WICKET! ${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs})`;
  const body = `${ball.dismissedBatter ?? ball.batter} out (${ball.wicketType ?? "wicket"}) off ${ball.bowler} — ${matchTitle}`;

  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, {
        body,
        icon: "/icon.svg",
        tag: `wicket-${ball.matchId}-${ball.seq}`,
      });
      return;
    }
  } catch {
    // fall back to window Notification below
  }

  try {
    new Notification(title, {
      body,
      icon: "/icon.svg",
      tag: `wicket-${ball.matchId}-${ball.seq}`,
    });
  } catch {
    // ignore notification errors in restricted contexts
  }
}

function readStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [user, setUser] = useState<User | null>(() =>
    readStoredToken() ? readStoredUser() : null
  );
  const [showAuth, setShowAuth] = useState(false);

  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [activeMatchId, setActiveMatchId] = useState<string>("demo");
  const [scoreboard, setScoreboard] = useState<Scoreboard | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [latestBall, setLatestBall] = useState<Ball | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [inningsSummaries, setInningsSummaries] = useState<
    InningsHighlightSummary[]
  >([]);

  const [wsStatus, setWsStatus] = useState<"connecting" | "live" | "reconnecting">(
    "connecting"
  );
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(null);
  const [notifyWickets, setNotifyWickets] = useState<boolean>(() => readNotifyPref());
  const [notifyHint, setNotifyHint] = useState<string | null>(null);
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [tab, setTab] = useState<MainTab>("commentary");
  const [sideTab, setSideTab] = useState<"predict" | "chat" | "ask">("predict");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [matchLoading, setMatchLoading] = useState<boolean>(true);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const lastSeqRef = useRef<number>(0);
  lastSeqRef.current = lastSeq;
  const notifyWicketsRef = useRef<boolean>(notifyWickets);
  notifyWicketsRef.current = notifyWickets;
  const lastNotifiedWicketSeqRef = useRef<number>(0);
  const summariesRef = useRef<InningsHighlightSummary[]>(inningsSummaries);
  summariesRef.current = inningsSummaries;
  const activeMatchTitleRef = useRef<string>("Krikbuzz Live");

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Restore and verify authenticated session from localStorage on load
  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    let cancelled = false;
    api
      .me(token)
      .then((res) => {
        if (cancelled) return;
        setUser(res.user);
        try {
          localStorage.setItem(USER_KEY, JSON.stringify(res.user));
        } catch {
          // ignore storage errors
        }
      })
      .catch((err) => {
        if (cancelled) return;
        // Only clear saved credentials when the token/user is rejected by the server
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
          try {
            localStorage.removeItem(TOKEN_KEY);
            localStorage.removeItem(USER_KEY);
          } catch {
            // ignore storage errors
          }
          setToken(null);
          setUser(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const refreshMatches = useCallback(async () => {
    try {
      const res = await api.getMatches();
      setMatches(res.matches);
      setLoadError(null);
    } catch {
      setLoadError("Unable to reach Krikbuzz Live API. Make sure the server is running.");
    }
  }, []);

  const refreshScoreboard = useCallback(async (matchId: string) => {
    try {
      const res = await api.getMatch(matchId);
      const sb = res.scoreboard;
      setScoreboard(sb);
      setMatches((prev) =>
        prev.map((m) =>
          m.id === matchId
            ? {
                ...m,
                status: sb.status,
                lastSeq: sb.lastSeq,
                resultText: sb.resultText,
                wsViewers: res.match.wsViewers,
                score: {
                  battingTeam: sb.battingTeam,
                  bowlingTeam: sb.bowlingTeam,
                  runs: sb.runs,
                  wickets: sb.wickets,
                  overs: sb.overs,
                  runRate: sb.runRate,
                  target: sb.target,
                  runsNeeded: sb.runsNeeded,
                  ballsRemaining: sb.ballsRemaining,
                },
              }
            : m
        )
      );
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshLeaderboard = useCallback(async (matchId: string) => {
    try {
      const res = await api.getLeaderboard(matchId);
      setLeaderboard(res.leaderboard);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshMatches();
    const timer = setInterval(() => void refreshMatches(), 15_000);
    return () => clearInterval(timer);
  }, [refreshMatches]);

  // Load initial match state + connect WebSocket with auto-reconnect & since=<lastSeq>
  useEffect(() => {
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let replayRefreshTimer: number | null = null;
    let retryDelay = 1000;

    const scheduleScoreboardRefresh = (matchId: string) => {
      if (replayRefreshTimer !== null) window.clearTimeout(replayRefreshTimer);
      replayRefreshTimer = window.setTimeout(() => {
        replayRefreshTimer = null;
        if (!cancelled) void refreshScoreboard(matchId);
      }, 300);
    };

    setBalls([]);
    setLatestBall(null);
    setChatMessages([]);
    setLeaderboard([]);
    setInningsSummaries([]);
    setScoreboard(null);
    setOfflineSavedAt(null);
    setMatchError(null);
    setMatchLoading(true);
    setLastSeq(0);
    lastSeqRef.current = 0;
    lastNotifiedWicketSeqRef.current = 0;
    setWsStatus("connecting");

    const connectWs = (since: number) => {
      if (cancelled) return;
      const url = getWsUrl(activeMatchId, since);
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (cancelled) return;
        setWsStatus("live");
        retryDelay = 1000;
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(event.data)) as {
            type: string;
            seq?: number;
            ball?: Ball;
            scoreboard?: Scoreboard;
            commentary?: string;
            aiCommentary?: boolean;
            message?: ChatMessage;
            summary?: InningsHighlightSummary;
          };

          if (msg.type === "ball" && msg.ball) {
            const incoming = msg.ball;
            setBalls((prev) => {
              if (prev.some((b) => b.seq === incoming.seq)) return prev;
              const next = [...prev, incoming];
              return next.length > 80 ? next.slice(-80) : next;
            });
            setLatestBall(incoming);
            if (incoming.seq > lastSeqRef.current) {
              lastSeqRef.current = incoming.seq;
              setLastSeq(incoming.seq);
            }
            if (msg.scoreboard) {
              const sb = msg.scoreboard;
              setScoreboard(sb);
              setOfflineSavedAt(null);
              const nextSummaries = summariesRef.current.filter(
                (s) => s.cycle === sb.cycle
              );
              if (nextSummaries.length !== summariesRef.current.length) {
                setInningsSummaries(nextSummaries);
              }
              saveOfflineSnapshot(activeMatchId, sb, nextSummaries);

              if (
                notifyWicketsRef.current &&
                incoming.isWicket &&
                incoming.seq > lastNotifiedWicketSeqRef.current
              ) {
                lastNotifiedWicketSeqRef.current = incoming.seq;
                void triggerWicketNotification(
                  activeMatchTitleRef.current,
                  incoming,
                  sb
                );
              }
              setMatches((prev) =>
                prev.map((m) =>
                  m.id === activeMatchId
                    ? {
                        ...m,
                        status: sb.status,
                        lastSeq: incoming.seq,
                        resultText: sb.resultText,
                        score: {
                          battingTeam: sb.battingTeam,
                          bowlingTeam: sb.bowlingTeam,
                          runs: sb.runs,
                          wickets: sb.wickets,
                          overs: sb.overs,
                          runRate: sb.runRate,
                          target: sb.target,
                          runsNeeded: sb.runsNeeded,
                          ballsRemaining: sb.ballsRemaining,
                        },
                      }
                    : m
                )
              );
            } else {
              // During initial replay, debounce scoreboard refresh once after the burst settles
              scheduleScoreboardRefresh(activeMatchId);
            }
          } else if (msg.type === "commentary" && typeof msg.seq === "number") {
            const seqNum = msg.seq;
            const newText = msg.commentary ?? "";
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seqNum
                  ? { ...b, commentary: newText, aiCommentary: true }
                  : b
              )
            );
          } else if (msg.type === "chat" && msg.message) {
            const incomingChat = msg.message;
            setChatMessages((prev) => {
              if (prev.some((c) => c.id === incomingChat.id)) return prev;
              return [...prev, incomingChat];
            });
          } else if (msg.type === "innings_summary" && msg.summary) {
            const summary = msg.summary;
            setInningsSummaries((prev) => {
              const filtered = prev.filter(
                (s) => !(s.cycle === summary.cycle && s.innings === summary.innings)
              );
              const next = [...filtered, summary];
              return next;
            });
          } else if (msg.type === "leaderboard_updated") {
            void refreshLeaderboard(activeMatchId);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setWsStatus("reconnecting");
        reconnectTimer = window.setTimeout(() => {
          connectWs(lastSeqRef.current);
        }, retryDelay);
        retryDelay = Math.min(8000, Math.round(retryDelay * 1.5));
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const init = async () => {
      try {
        const [matchData, lbData, chatData] = await Promise.all([
          api.getMatch(activeMatchId),
          api.getLeaderboard(activeMatchId),
          api.getChat(activeMatchId),
        ]);
        if (cancelled) return;
        const summaries = matchData.inningsSummaries ?? [];
        setScoreboard(matchData.scoreboard);
        setInningsSummaries(summaries);
        setOfflineSavedAt(null);
        saveOfflineSnapshot(activeMatchId, matchData.scoreboard, summaries);
        setLeaderboard(lbData.leaderboard);
        setChatMessages(chatData.messages);
        setMatchError(null);

        // Fetch recent balls starting from tail for fast initial render, then stream live
        const startSince = Math.max(0, matchData.scoreboard.lastSeq - 30);
        connectWs(startSince);
      } catch (err) {
        if (!cancelled) {
          const cached = loadOfflineSnapshot(activeMatchId);
          if (cached) {
            setScoreboard(cached.scoreboard);
            setInningsSummaries(cached.inningsSummaries);
            setOfflineSavedAt(cached.savedAt);
          }
          setMatchError(
            cached
              ? "Offline — showing your saved scorecard snapshot."
              : err instanceof ApiError
              ? err.message
              : "Failed to load match details. Retrying via live stream..."
          );
          connectWs(0);
        }
      } finally {
        if (!cancelled) {
          setMatchLoading(false);
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (replayRefreshTimer !== null) window.clearTimeout(replayRefreshTimer);
      ws?.close();
    };
  }, [activeMatchId, reloadNonce, refreshLeaderboard, refreshScoreboard]);

  const activeMatch =
    matches.find((m) => m.id === activeMatchId) ??
    ({
      id: activeMatchId,
      title: "Loading match...",
      shortTitle: activeMatchId.toUpperCase(),
      teamA: scoreboard?.battingTeam ?? "Team A",
      teamAShort: scoreboard?.battingTeam?.slice(0, 3).toUpperCase() ?? "TMA",
      teamB: scoreboard?.bowlingTeam ?? "Team B",
      teamBShort: scoreboard?.bowlingTeam?.slice(0, 3).toUpperCase() ?? "TMB",
      format: "T6",
      oversPerInnings: scoreboard?.oversPerInnings ?? 6,
      venue: "",
      status: scoreboard?.status ?? "live",
      tossInfo: "",
      currentCycle: scoreboard?.cycle ?? 1,
      currentInnings: scoreboard?.currentInnings ?? 1,
      lastSeq: lastSeq,
      resultText: scoreboard?.resultText ?? null,
      simulatorRunning: false,
      wsViewers: 0,
      score: scoreboard
        ? {
            battingTeam: scoreboard.battingTeam,
            bowlingTeam: scoreboard.bowlingTeam,
            runs: scoreboard.runs,
            wickets: scoreboard.wickets,
            overs: scoreboard.overs,
            runRate: scoreboard.runRate,
            target: scoreboard.target,
            runsNeeded: scoreboard.runsNeeded,
            ballsRemaining: scoreboard.ballsRemaining,
          }
        : null,
    } as MatchSummary);

  activeMatchTitleRef.current = activeMatch.title;

  async function handleToggleWicketNotifications() {
    setNotifyHint(null);
    if (typeof Notification === "undefined") {
      setNotifyHint("Browser notifications are not supported on this device.");
      return;
    }

    if (notifyWickets) {
      setNotifyWickets(false);
      try {
        localStorage.setItem(NOTIFY_KEY, "false");
      } catch {
        // ignore
      }
      return;
    }

    let perm = Notification.permission;
    if (perm === "default") {
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = "denied";
      }
    }

    if (perm === "granted") {
      setNotifyWickets(true);
      lastNotifiedWicketSeqRef.current = lastSeqRef.current;
      try {
        localStorage.setItem(NOTIFY_KEY, "true");
      } catch {
        // ignore
      }
    } else {
      setNotifyWickets(false);
      setNotifyHint("Notification permission blocked in browser settings.");
    }
  }

  function handleAuthSuccess(newToken: string, newUser: User) {
    try {
      localStorage.setItem(TOKEN_KEY, newToken);
      localStorage.setItem(USER_KEY, JSON.stringify(newUser));
    } catch {
      // ignore storage errors
    }
    setToken(newToken);
    setUser(newUser);
  }

  function handleLogout() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch {
      // ignore storage errors
    }
    setToken(null);
    setUser(null);
  }

  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-turf-500 focus:px-3 focus:py-2 focus:text-xs focus:font-bold focus:text-pitch-950"
      >
        Skip to match centre
      </a>
      {/* Top Broadcast Header */}
      <header className="sticky top-0 z-30 border-b border-pitch-800/90 bg-pitch-950/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-turf-400 to-turf-600 text-pitch-950 font-black text-base shadow-[0_0_20px_rgba(16,199,127,0.3)]">
              KB
            </div>
            <div className="hidden sm:block min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-base font-extrabold tracking-tight text-white">
                  Krikbuzz <span className="text-turf-400">Live</span>
                </h1>
              </div>
              <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">
                Real-Time Cricket Match Centre
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* WS Live status pill */}
            <div
              role="status"
              aria-label={
                wsStatus === "live"
                  ? "Live, connected"
                  : wsStatus === "connecting"
                  ? "Connecting"
                  : "Reconnecting"
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-mono font-semibold ${
                wsStatus === "live"
                  ? "border-turf-500/35 bg-turf-500/10 text-turf-400"
                  : "border-gold-500/35 bg-gold-500/10 text-gold-400"
              }`}
            >
              {wsStatus === "live" ? (
                <Wifi className="h-3 w-3" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3 w-3 animate-pulse" aria-hidden="true" />
              )}
              <span className={wsStatus === "live" ? "hidden sm:inline" : "inline"}>
                {wsStatus === "live"
                  ? "WS Live"
                  : wsStatus === "connecting"
                  ? "Connecting"
                  : "Reconnecting"}
              </span>
              {lastSeq > 0 && <span className="opacity-80">#{lastSeq}</span>}
            </div>

            <button
              type="button"
              onClick={() => void handleToggleWicketNotifications()}
              aria-pressed={notifyWickets}
              aria-label={
                notifyWickets
                  ? "Disable wicket notifications"
                  : "Enable wicket notifications"
              }
              title={
                notifyWickets
                  ? "Wicket alerts ON (click to mute)"
                  : "Get browser alerts for wickets"
              }
              className={`rounded-lg border p-1.5 transition-colors ${
                notifyWickets
                  ? "border-turf-500/45 bg-turf-500/15 text-turf-400"
                  : "border-pitch-700 bg-pitch-900 text-slate-400 hover:text-white hover:border-pitch-600"
              }`}
            >
              {notifyWickets ? (
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>

            {user ? (
              <div className="flex items-center gap-1.5">
                <div className="flex items-center gap-1.5 rounded-full border border-pitch-700 bg-pitch-900 px-2.5 py-1 text-xs">
                  <UserIcon className="h-3.5 w-3.5 text-turf-400" />
                  <span className="hidden sm:inline font-medium text-slate-100 max-w-[110px] truncate">
                    {user.name}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                      user.role === "admin"
                        ? "bg-gold-500/20 text-gold-400"
                        : "bg-pitch-800 text-slate-400"
                    }`}
                  >
                    {user.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="rounded-lg border border-pitch-700 bg-pitch-900 p-1.5 text-slate-400 hover:text-white hover:border-pitch-600 transition-colors"
                  title="Log out"
                  aria-label="Log out"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowAuth(true)}
                className="rounded-full bg-turf-500 px-3.5 py-1.5 text-xs font-bold text-pitch-950 hover:bg-turf-400 transition-colors"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-4 space-y-4 pb-20 lg:pb-8">
        {(isOffline || offlineSavedAt) && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-gold-500/35 bg-gold-500/10 px-4 py-2 text-xs text-gold-300"
          >
            <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {offlineSavedAt
                ? `Offline mode — showing saved scorecard from ${new Date(
                    offlineSavedAt
                  ).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}.`
                : "You are offline — showing cached scorecard until connection returns."}
            </span>
          </div>
        )}

        {notifyHint && (
          <div
            role="status"
            className="rounded-xl border border-pitch-700 bg-pitch-900 px-4 py-2 text-xs text-slate-300"
          >
            {notifyHint}
          </div>
        )}

        {(loadError || matchError) && !offlineSavedAt && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-flare-500/40 bg-flare-500/10 px-4 py-3 text-xs text-flare-300"
          >
            <span>{loadError ?? matchError}</span>
            <button
              type="button"
              onClick={() => {
                void refreshMatches();
                setReloadNonce((n) => n + 1);
              }}
              className="rounded-lg border border-flare-500/40 bg-flare-500/15 px-2.5 py-1 font-semibold text-flare-200 hover:bg-flare-500/25 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {/* Match Selector Strip */}
        {matches.length > 0 && (
          <div
            role="group"
            aria-label="Select match"
            className="flex gap-2.5 overflow-x-auto pb-1"
          >
            {matches.map((m) => {
              const selected = m.id === activeMatchId;
              const isUpcoming = m.status === "upcoming";
              const sc =
                m.id === activeMatchId && scoreboard
                  ? {
                      battingTeam: scoreboard.battingTeam,
                      runs: scoreboard.runs,
                      wickets: scoreboard.wickets,
                      overs: scoreboard.overs,
                    }
                  : m.score;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveMatchId(m.id)}
                  className={`flex items-center gap-3 shrink-0 rounded-xl border px-3.5 py-2 text-left transition-all ${
                    selected
                      ? "border-turf-400/70 bg-turf-500/10 shadow-[0_0_20px_rgba(46,229,157,0.1)]"
                      : "border-pitch-800 bg-pitch-900/70 hover:border-pitch-700"
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isUpcoming
                            ? "bg-slate-400"
                            : "bg-flare-400 animate-pulse-glow"
                        }`}
                      />
                      <span className="text-xs font-bold text-white">
                        {m.shortTitle}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {isUpcoming ? "UPCOMING" : m.id === "demo" ? "DEMO" : m.format}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
                      {isUpcoming
                        ? "Starts soon"
                        : sc
                        ? `${sc.battingTeam.slice(0, 3).toUpperCase()} ${sc.runs}/${sc.wickets} (${sc.overs})`
                        : "Starting soon"}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Hero Scoreboard */}
        <ScoreboardHero
          match={activeMatch}
          scoreboard={scoreboard}
          latestBall={latestBall}
          loading={matchLoading}
        />

        {/* Admin Simulator Bar (only for admin role) */}
        {user?.role === "admin" && token && (
          <AdminBar
            matchId={activeMatchId}
            token={token}
            simulatorRunning={activeMatch.simulatorRunning}
            onUpdated={() => {
              void refreshMatches();
              void refreshScoreboard(activeMatchId);
            }}
          />
        )}

        {/* Desktop 2-column Match Centre / Mobile Tabbed */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Primary Column (Commentary / Scorecard on desktop, all tabs on mobile) */}
          <div className="lg:col-span-7 space-y-3">
            {/* Desktop primary switcher */}
            <div
              role="tablist"
              aria-label="Match view"
              className="hidden lg:inline-flex rounded-xl border border-pitch-800 bg-pitch-900 p-1 text-xs font-semibold"
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  setTab((prev) => (prev === "scorecard" ? "commentary" : "scorecard"));
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab !== "scorecard"}
                onClick={() => setTab("commentary")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition-colors ${
                  tab === "commentary" || tab !== "scorecard"
                    ? "bg-pitch-800 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Radio className="h-3.5 w-3.5 text-turf-400" aria-hidden="true" />
                Live Commentary
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "scorecard"}
                onClick={() => setTab("scorecard")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition-colors ${
                  tab === "scorecard"
                    ? "bg-pitch-800 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5 text-gold-400" aria-hidden="true" />
                Scorecard
              </button>
            </div>

            {/* Mobile panel content */}
            <div className="lg:hidden">
              {tab === "commentary" && (
                <div className="space-y-3">
                  {inningsSummaries.length > 0 && (
                    <InningsSummaryCard
                      summary={inningsSummaries[inningsSummaries.length - 1]}
                    />
                  )}
                  <CommentaryFeed
                    balls={balls}
                    latestSeq={latestBall?.seq ?? null}
                    loading={matchLoading}
                  />
                </div>
              )}
              {tab === "scorecard" && (
                <ScorecardPanel
                  scoreboard={scoreboard}
                  inningsSummaries={inningsSummaries}
                />
              )}
              {tab === "predict" && (
                <PredictPanel
                  matchId={activeMatchId}
                  scoreboard={scoreboard}
                  token={token}
                  user={user}
                  leaderboard={leaderboard}
                  leaderboardLoading={matchLoading}
                  onRefreshLeaderboard={() => void refreshLeaderboard(activeMatchId)}
                  onRequireAuth={() => setShowAuth(true)}
                />
              )}
              {tab === "chat" && (
                <ChatPanel
                  matchId={activeMatchId}
                  messages={chatMessages}
                  loading={matchLoading}
                  token={token}
                  user={user}
                  onRequireAuth={() => setShowAuth(true)}
                />
              )}
              {tab === "ask" && <AskAiPanel matchId={activeMatchId} />}
            </div>

            {/* Desktop primary content */}
            <div className="hidden lg:block">
              {tab === "scorecard" ? (
                <ScorecardPanel
                  scoreboard={scoreboard}
                  inningsSummaries={inningsSummaries}
                />
              ) : (
                <div className="space-y-3">
                  {inningsSummaries.length > 0 && (
                    <InningsSummaryCard
                      summary={inningsSummaries[inningsSummaries.length - 1]}
                    />
                  )}
                  <CommentaryFeed
                    balls={balls}
                    latestSeq={latestBall?.seq ?? null}
                    loading={matchLoading}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Desktop Right Engagement Rail */}
          <aside
            aria-label="Predictions, chat and AI"
            className="hidden lg:block lg:col-span-5 space-y-3 sticky top-20"
          >
            <div
              role="tablist"
              aria-label="Engagement panels"
              className="grid grid-cols-3 rounded-xl border border-pitch-800 bg-pitch-900 p-1 text-xs font-semibold"
              onKeyDown={(e) => {
                const order = ["predict", "chat", "ask"] as const;
                const idx = order.indexOf(sideTab);
                if (e.key === "ArrowRight") {
                  e.preventDefault();
                  setSideTab(order[(idx + 1) % order.length]);
                } else if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  setSideTab(order[(idx - 1 + order.length) % order.length]);
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={sideTab === "predict"}
                onClick={() => setSideTab("predict")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "predict"
                    ? "bg-pitch-800 text-turf-400"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                Predict
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sideTab === "chat"}
                onClick={() => setSideTab("chat")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "chat"
                    ? "bg-pitch-800 text-turf-400"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                Chat
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sideTab === "ask"}
                onClick={() => setSideTab("ask")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "ask"
                    ? "bg-pitch-800 text-indigo-300"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Ask AI
              </button>
            </div>

            {sideTab === "predict" && (
              <PredictPanel
                matchId={activeMatchId}
                scoreboard={scoreboard}
                token={token}
                user={user}
                leaderboard={leaderboard}
                leaderboardLoading={matchLoading}
                onRefreshLeaderboard={() => void refreshLeaderboard(activeMatchId)}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
            {sideTab === "chat" && (
              <ChatPanel
                matchId={activeMatchId}
                messages={chatMessages}
                loading={matchLoading}
                token={token}
                user={user}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
            {sideTab === "ask" && <AskAiPanel matchId={activeMatchId} />}
          </aside>
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Match centre navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-pitch-800 bg-pitch-950/95 backdrop-blur-xl"
      >
        <div className="grid grid-cols-5 px-1 py-1.5">
          {(
            [
              { id: "commentary", label: "Live", Icon: Radio },
              { id: "scorecard", label: "Card", Icon: BarChart3 },
              { id: "predict", label: "Predict", Icon: Trophy },
              { id: "chat", label: "Chat", Icon: MessageSquare },
              { id: "ask", label: "Ask AI", Icon: Sparkles },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setTab(id)}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-semibold transition-colors ${
                  active ? "text-turf-400" : "text-slate-400"
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? "scale-110" : ""}`} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onSuccess={handleAuthSuccess}
        />
      )}
    </div>
  );
}
