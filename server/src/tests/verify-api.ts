import assert from "node:assert/strict";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const BASE_URL = (process.env.BASE ?? process.env.TEST_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3001}`).replace(/\/+$/, "");
const WS_URL = BASE_URL.replace(/^http/, "ws");

async function request(
  endpoint: string,
  options: RequestInit = {}
): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

async function run() {
  console.log(`\nRunning Krikbuzz Live API verification against ${BASE_URL}\n`);

  // 1. Health check
  const health = await request("/api/health");
  assert.equal(health.status, 200, "Health should return 200");
  assert.equal(health.json.status, "ok", "Health status should be ok");
  console.log("[PASS] GET /api/health -> {status:'ok'}");

  // 2. Auth signup (attempt role escalation to verify server-side enforcement)
  const suffix = Date.now();
  const fanEmail = `fan_${suffix}@test.krikbuzz.live`;
  const fanPassword = "TestPassword123!";
  const signup = await request("/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      email: fanEmail,
      password: fanPassword,
      name: "Test Fan",
      role: "admin", // Must be ignored by server!
    }),
  });
  assert.equal(signup.status, 201, `Signup expected 201, got ${signup.status}`);
  const fanToken = String(signup.json.token);
  const fanUser = signup.json.user as { role: string; email: string };
  assert.ok(fanToken.length > 20, "JWT token should be returned");
  assert.equal(fanUser.role, "fan", "Public signup MUST enforce fan role");
  console.log("[PASS] POST /api/auth/signup enforces fan role & returns JWT");

  // Duplicate signup -> 409
  const dupSignup = await request("/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email: fanEmail, password: fanPassword, name: "Dup" }),
  });
  assert.equal(dupSignup.status, 409, "Duplicate email should return 409");
  console.log("[PASS] Duplicate signup returns 409");

  // Fan login
  const fanLogin = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: fanEmail, password: fanPassword }),
  });
  assert.equal(fanLogin.status, 200);
  assert.ok(fanLogin.json.token);

  // Invalid login -> 401
  const badLogin = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: fanEmail, password: "wrong-password" }),
  });
  assert.equal(badLogin.status, 401);
  console.log("[PASS] POST /api/auth/login (valid 200, invalid 401)");

  // Admin login
  const adminEmail = process.env.ADMIN_EMAIL ?? "admin@krikbuzz.live";
  const adminPassword = process.env.ADMIN_PASSWORD ?? "";
  assert.ok(adminPassword, "ADMIN_PASSWORD must be set in .env for test");
  const adminLogin = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  assert.equal(adminLogin.status, 200, "Admin login failed");
  const adminToken = String(adminLogin.json.token);
  const adminUser = adminLogin.json.user as { role: string };
  assert.equal(adminUser.role, "admin");
  console.log("[PASS] Admin login verified");

  // 3. GET /api/matches
  const matchesRes = await request("/api/matches");
  assert.equal(matchesRes.status, 200);
  const matchList = matchesRes.json.matches as Array<{ id: string }>;
  assert.ok(matchList.some((m) => m.id === "demo"), "Must include 'demo' match");
  console.log(`[PASS] GET /api/matches returned ${matchList.length} matches incl. 'demo'`);

  // 4. Simulate auth enforcement (401 unauth, 403 fan, 200 admin)
  const simUnauth = await request("/api/matches/demo/simulate", {
    method: "POST",
    body: "{}",
  });
  assert.equal(simUnauth.status, 401);

  const simFan = await request("/api/matches/demo/simulate", {
    method: "POST",
    headers: { Authorization: `Bearer ${fanToken}` },
    body: "{}",
  });
  assert.equal(simFan.status, 403);
  console.log("[PASS] /simulate enforces 401 unauth and 403 for fan");

  // Pause demo simulator briefly only for eng-sa-clash exact scoring check
  const beforeEng = await request("/api/matches/eng-sa-clash");
  const beforeBoard = beforeEng.json.scoreboard as {
    legalBalls: number;
    runs: number;
    lastSeq: number;
  };
  const simWide = await request("/api/matches/eng-sa-clash/simulate", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ outcome: { kind: "wide", extraRuns: 1 } }),
  });
  assert.equal(simWide.status, 200);
  const afterWide = simWide.json.scoreboard as {
    legalBalls: number;
    runs: number;
    overs: string;
    runRate: number;
  };
  assert.equal(
    afterWide.legalBalls,
    beforeBoard.legalBalls,
    "Wide must NOT increment legalBalls"
  );
  assert.equal(afterWide.runs, beforeBoard.runs + 1, "Wide must add 1 run");

  const simNoBall = await request("/api/matches/eng-sa-clash/simulate", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ outcome: { kind: "noball", batRuns: 4 } }),
  });
  assert.equal(simNoBall.status, 200);
  const afterNb = simNoBall.json.scoreboard as {
    legalBalls: number;
    runs: number;
  };
  assert.equal(
    afterNb.legalBalls,
    beforeBoard.legalBalls,
    "No-ball must NOT increment legalBalls"
  );
  assert.equal(afterNb.runs, beforeBoard.runs + 6, "No-ball + 4 bat runs = +5 (+1 wide = +6)");

  const simLegal = await request("/api/matches/eng-sa-clash/simulate", {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ outcome: { kind: "runs", runs: 2 } }),
  });
  assert.equal(simLegal.status, 200);
  const afterLegal = simLegal.json.scoreboard as {
    legalBalls: number;
    runs: number;
    overs: string;
    runRate: number;
  };
  assert.equal(afterLegal.legalBalls, beforeBoard.legalBalls + 1);
  assert.equal(afterLegal.runs, beforeBoard.runs + 8);
  const expectedOvers = `${Math.floor(afterLegal.legalBalls / 6)}.${afterLegal.legalBalls % 6}`;
  const expectedRR = Number(((afterLegal.runs * 6) / afterLegal.legalBalls).toFixed(2));
  assert.equal(afterLegal.overs, expectedOvers, "Overs string must match exact legalBalls");
  assert.equal(afterLegal.runRate, expectedRR, "Run rate must match exact math");
  console.log("[PASS] Exact cricket scoring (wides, no-balls, legal balls, overs, RR)");

  // 5. GET /api/matches/demo/balls?since=0
  const allDemoBalls = await request("/api/matches/demo/balls?since=0");
  assert.equal(allDemoBalls.status, 200);
  const ballList = allDemoBalls.json.balls as Array<{ seq: number }>;
  assert.ok(ballList.length >= 1, "Demo simulator should have bowled at least 1 ball");
  for (let i = 1; i < ballList.length; i++) {
    assert.ok(
      ballList[i].seq > ballList[i - 1].seq,
      "Balls must have strictly increasing seq"
    );
  }
  const midSince = Math.max(0, ballList[ballList.length - 1].seq - 1);
  const filteredBalls = await request(`/api/matches/demo/balls?since=${midSince}`);
  assert.equal(filteredBalls.status, 200);
  const filtered = filteredBalls.json.balls as Array<{ seq: number }>;
  assert.ok(filtered.every((b) => b.seq > midSince));
  console.log(`[PASS] GET /api/matches/demo/balls?since=${midSince} monotonic order`);

  // 6. WebSocket replay + live ball test on 'demo'
  const wsSince = Math.max(0, ballList[ballList.length - 1].seq - 2);
  const wsReceived: number[] = [];
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${wsSince}`);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error(`WS did not receive replay + live ball within 7s (got ${wsReceived.length})`));
    }, 7000);

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
      if (msg.type === "ball") {
        assert.equal(typeof msg.seq, "number");
        if (wsReceived.length > 0) {
          assert.ok(
            msg.seq! > wsReceived[wsReceived.length - 1],
            `WS seq must strictly increase: got ${msg.seq} after ${wsReceived[wsReceived.length - 1]}`
          );
        }
        assert.ok(msg.seq! > wsSince, "WS ball seq must be > since");
        wsReceived.push(msg.seq!);

        // Once we have replayed (>=2) plus at least 1 new live ball, we pass!
        if (wsReceived.length >= 3) {
          clearTimeout(timeout);
          ws.close();
          resolve();
        }
      }
    });

    ws.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
  console.log(`[PASS] WebSocket replay + live streaming verified (seqs: ${wsReceived.join(", ")})`);

  // 7. Predictions + leaderboard (dynamically pick an unstarted future over on 'demo')
  const badPred = await request("/api/matches/demo/predictions", {
    method: "POST",
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 2, bucket: "100+" }),
  });
  assert.equal(badPred.status, 400);

  let predTarget: { innings: number; over: number } | null = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    const demoState = await request("/api/matches/demo");
    const sb = demoState.json.scoreboard as {
      currentInnings: number;
      oversPerInnings: number;
      legalBalls: number;
      status: string;
    };
    const maxOvers = sb.oversPerInnings;
    const currentOver = Math.floor(sb.legalBalls / 6) + 1;

    if (sb.status === "completed") {
      predTarget = { innings: 1, over: 1 };
    } else if (sb.currentInnings === 1) {
      predTarget =
        currentOver >= maxOvers
          ? { innings: 2, over: 1 }
          : { innings: 1, over: currentOver + 1 };
    } else if (currentOver < maxOvers) {
      predTarget = { innings: 2, over: currentOver + 1 };
    }

    if (predTarget) break;
    // Demo is in the final over of Innings 2; wait briefly for cycle rollover
    await new Promise((r) => setTimeout(r, 2500));
  }
  assert.ok(predTarget, "Could not find an open future over on 'demo' to test prediction");

  const goodPred = await request("/api/matches/demo/predictions", {
    method: "POST",
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({
      innings: predTarget.innings,
      over: predTarget.over,
      bucket: "6-10",
    }),
  });
  assert.ok(
    goodPred.status === 201 || goodPred.status === 200,
    `Expected 201/200 for Inn ${predTarget.innings} Ov ${predTarget.over}, got ${goodPred.status}: ${JSON.stringify(goodPred.json)}`
  );

  const lb = await request("/api/matches/demo/leaderboard");
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.json.leaderboard));
  console.log(
    `[PASS] Predictions (validation 400, valid ${goodPred.status} for Inn ${predTarget.innings} Ov ${predTarget.over}) & leaderboard verified`
  );

  // 8. Chat moderation (422) + rate limit (5/10s -> 429)
  const abusiveChat = await request("/api/matches/demo/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: "You are a fucking idiot shut the fuck up" }),
  });
  assert.equal(abusiveChat.status, 422, `Expected 422 for abusive text, got ${abusiveChat.status}`);
  console.log("[PASS] Chat AI/local moderation rejects abusive text with HTTP 422");

  // Fire 6 messages concurrently so sequential Gemini/Neon round-trip latency
  // doesn't stretch the loop past the 10-second sliding window.
  const burst = await Promise.all(
    Array.from({ length: 6 }, (_, idx) =>
      request("/api/matches/demo/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Great bowling delivery #${idx + 1}!` }),
      })
    )
  );
  const statuses = burst.map((r) => r.status);
  assert.ok(statuses.includes(429), `Expected 429 in rate limit burst, got ${statuses.join(",")}`);
  console.log(`[PASS] Chat rate limit 5 msgs/10s enforced (statuses: ${statuses.join(", ")})`);

  // 9. Ask AI endpoint
  const askRes = await request("/api/matches/demo/ask", {
    method: "POST",
    body: JSON.stringify({ question: "What is the current score and run rate?" }),
  });
  assert.equal(askRes.status, 200);
  assert.equal(typeof askRes.json.answer, "string");
  assert.ok((askRes.json.answer as string).length > 10);
  console.log(`[PASS] POST /api/matches/demo/ask -> "${String(askRes.json.answer).slice(0, 80)}..."`);

  console.log("\nALL API & WEBSOCKET VERIFICATION CHECKS PASSED!\n");
}

run().catch((err) => {
  console.error("\n[FAIL]", err);
  process.exit(1);
});
