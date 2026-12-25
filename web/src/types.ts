export type UserRole = "fan" | "admin";
export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface Ball {
  id: number;
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  overDisplay: string;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  extras: number;
  extraType: "wide" | "noball" | "bye" | "legbye" | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  commentary: string;
  aiCommentary: boolean;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal?: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
}

export interface InningsSummary {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
  };
  fours: number;
  sixes: number;
  currentOverNumber: number;
  currentOverBalls: Ball[];
  batters: BatterStats[];
  bowlers: BowlerStats[];
}

export interface Scoreboard {
  matchId: string;
  cycle: number;
  status: string;
  currentInnings: number;
  oversPerInnings: number;
  lastSeq: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  innings1: InningsSummary;
  innings2: InningsSummary | null;
  recentBalls: Ball[];
  currentStriker: string | null;
  currentNonStriker: string | null;
  currentBowler: string | null;
  partnershipRuns: number;
  partnershipBalls: number;
}

export interface MatchScoreLine {
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
}

export interface MatchSummary {
  id: string;
  title: string;
  shortTitle: string;
  teamA: string;
  teamAShort: string;
  teamB: string;
  teamBShort: string;
  format: string;
  oversPerInnings: number;
  venue: string;
  status: string;
  tossInfo: string;
  currentCycle: number;
  currentInnings: number;
  lastSeq: number;
  resultText: string | null;
  simulatorRunning: boolean;
  wsViewers: number;
  score: MatchScoreLine | null;
}

export interface Prediction {
  id: string;
  matchId: string;
  userId: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: "pending" | "won" | "partial" | "lost" | "void" | "late";
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  pointsAwarded: number;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correctPredictions: number;
  partialPredictions?: number;
  totalPredictions: number;
  accuracy: number;
}

export interface InningsHighlightSummary {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  headline: string;
  highlights: [string, string, string];
  source: "gemini" | "live-stats";
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}
