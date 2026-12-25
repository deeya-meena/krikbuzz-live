import type {
  Ball,
  ChatMessage,
  InningsHighlightSummary,
  LeaderboardEntry,
  MatchSummary,
  Prediction,
  PredictionBucket,
  Scoreboard,
  User,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "";

export function getWsUrl(matchId: string, since: number): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  const base =
    configured ||
    `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
  return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;

  constructor(status: number, message: string, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const raw = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    json = { error: raw || "Unexpected response" };
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(json.error ?? `Request failed (${res.status})`),
      json
    );
  }

  return json as T;
}

export const api = {
  signup: (email: string, password: string, name: string) =>
    apiFetch<{ token: string; user: User }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password, name }),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  me: (token: string) => apiFetch<{ user: User }>("/api/auth/me", {}, token),

  getMatches: () => apiFetch<{ matches: MatchSummary[] }>("/api/matches"),

  getMatch: (id: string) =>
    apiFetch<{
      match: MatchSummary;
      scoreboard: Scoreboard;
      inningsSummaries?: InningsHighlightSummary[];
    }>(`/api/matches/${encodeURIComponent(id)}`),

  getBalls: (id: string, since = 0) =>
    apiFetch<{ balls: Ball[]; lastSeq: number }>(
      `/api/matches/${encodeURIComponent(id)}/balls?since=${since}`
    ),

  submitPrediction: (
    id: string,
    payload: { innings: number; over: number; bucket: PredictionBucket },
    token: string
  ) =>
    apiFetch<{ prediction: Prediction; note?: string; updated?: boolean }>(
      `/api/matches/${encodeURIComponent(id)}/predictions`,
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  getMyPredictions: (id: string, token: string) =>
    apiFetch<{ predictions: Prediction[] }>(
      `/api/matches/${encodeURIComponent(id)}/predictions/me`,
      {},
      token
    ),

  getLeaderboard: (id: string) =>
    apiFetch<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(id)}/leaderboard`
    ),

  getChat: (id: string) =>
    apiFetch<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(id)}/chat`
    ),

  sendChat: (id: string, text: string, token: string) =>
    apiFetch<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(id)}/chat`,
      { method: "POST", body: JSON.stringify({ text }) },
      token
    ),

  askAi: (id: string, question: string) =>
    apiFetch<{ answer: string; source?: string }>(
      `/api/matches/${encodeURIComponent(id)}/ask`,
      { method: "POST", body: JSON.stringify({ question }) }
    ),

  simulate: (
    id: string,
    payload: Record<string, unknown>,
    token: string
  ) =>
    apiFetch<{
      ball?: Ball;
      scoreboard?: Scoreboard;
      simulatorRunning?: boolean;
      status?: string;
    }>(
      `/api/matches/${encodeURIComponent(id)}/simulate`,
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),
};
