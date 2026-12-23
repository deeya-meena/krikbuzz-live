import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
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
import { PredictPanel } from "./components/PredictPanel";
import { ScoreboardHero } from "./components/ScoreboardHero";
import { ScorecardPanel } from "./components/ScorecardPanel";
import type {
  Ball,
  ChatMessage,
  LeaderboardEntry,
  MatchSummary,
  Scoreboard,
  User,
} from "./types";

type MainTab = "commentary" | "scorecard" | "predict" | "chat" | "ask";

const TOKEN_KEY = "krikbuzz_jwt";
const USER_KEY = "krikbuzz_user";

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

  const [wsStatus, setWsStatus] = useState<"connecting" | "live" | "reconnecting">(
    "connecting"
  );
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [tab, setTab] = useState<MainTab>("commentary");
  const [sideTab, setSideTab] = useState<"predict" | "chat" | "ask">("predict");
  const [loadError, setLoadError] = useState<string | null>(null);

  const lastSeqRef = useRef<number>(0);
  lastSeqRef.current = lastSeq;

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
    setScoreboard(null);
    setLastSeq(0);
    lastSeqRef.current = 0;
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
        setScoreboard(matchData.scoreboard);
        setLeaderboard(lbData.leaderboard);
        setChatMessages(chatData.messages);

        // Fetch recent balls starting from tail for fast initial render, then stream live
        const startSince = Math.max(0, matchData.scoreboard.lastSeq - 30);
        connectWs(startSince);
      } catch {
        if (!cancelled) {
          connectWs(0);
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
  }, [activeMatchId, refreshLeaderboard, refreshScoreboard]);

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
                >
                  <LogOut className="h-3.5 w-3.5" />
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
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-4 space-y-4 pb-20 lg:pb-8">
        {loadError && (
          <div className="rounded-xl border border-flare-500/40 bg-flare-500/10 px-4 py-3 text-xs text-flare-300">
            {loadError}
          </div>
        )}

        {/* Match Selector Strip */}
        {matches.length > 0 && (
          <div className="flex gap-2.5 overflow-x-auto pb-1">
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
            <div className="hidden lg:inline-flex rounded-xl border border-pitch-800 bg-pitch-900 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setTab("commentary")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition-colors ${
                  tab === "commentary" || (tab !== "scorecard")
                    ? "bg-pitch-800 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Radio className="h-3.5 w-3.5 text-turf-400" />
                Live Commentary
              </button>
              <button
                type="button"
                onClick={() => setTab("scorecard")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition-colors ${
                  tab === "scorecard"
                    ? "bg-pitch-800 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5 text-gold-400" />
                Scorecard
              </button>
            </div>

            {/* Mobile panel content */}
            <div className="lg:hidden">
              {tab === "commentary" && (
                <CommentaryFeed balls={balls} latestSeq={latestBall?.seq ?? null} />
              )}
              {tab === "scorecard" && <ScorecardPanel scoreboard={scoreboard} />}
              {tab === "predict" && (
                <PredictPanel
                  matchId={activeMatchId}
                  scoreboard={scoreboard}
                  token={token}
                  user={user}
                  leaderboard={leaderboard}
                  onRefreshLeaderboard={() => void refreshLeaderboard(activeMatchId)}
                  onRequireAuth={() => setShowAuth(true)}
                />
              )}
              {tab === "chat" && (
                <ChatPanel
                  matchId={activeMatchId}
                  messages={chatMessages}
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
                <ScorecardPanel scoreboard={scoreboard} />
              ) : (
                <CommentaryFeed balls={balls} latestSeq={latestBall?.seq ?? null} />
              )}
            </div>
          </div>

          {/* Desktop Right Engagement Rail */}
          <aside className="hidden lg:block lg:col-span-5 space-y-3 sticky top-20">
            <div className="grid grid-cols-3 rounded-xl border border-pitch-800 bg-pitch-900 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSideTab("predict")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "predict"
                    ? "bg-pitch-800 text-turf-400"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Trophy className="h-3.5 w-3.5" />
                Predict
              </button>
              <button
                type="button"
                onClick={() => setSideTab("chat")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "chat"
                    ? "bg-pitch-800 text-turf-400"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Chat
              </button>
              <button
                type="button"
                onClick={() => setSideTab("ask")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 transition-colors ${
                  sideTab === "ask"
                    ? "bg-pitch-800 text-indigo-300"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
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
                onRefreshLeaderboard={() => void refreshLeaderboard(activeMatchId)}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
            {sideTab === "chat" && (
              <ChatPanel
                matchId={activeMatchId}
                messages={chatMessages}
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
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-pitch-800 bg-pitch-950/95 backdrop-blur-xl">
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
                onClick={() => setTab(id)}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-semibold transition-colors ${
                  active ? "text-turf-400" : "text-slate-400"
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? "scale-110" : ""}`} />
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
