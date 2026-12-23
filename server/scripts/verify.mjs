const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const J = async (path, opt) => { const r = await fetch(B + path, opt); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, bytes: t.length, j }; };
const find = (o, k) => { if (o && typeof o === "object") { if (k in o) return o[k]; for (const v of Object.values(o)) { const r = find(v, k); if (r !== undefined) return r; } } };
const post = (path, body, tok) => J(path, { method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });

// items 1 + 2: match list
const list = await J("/api/matches");
console.log("[2] /api/matches size:", list.bytes, "bytes (it was tens of KB before; want a few KB)");
for (const m of list.j.matches) console.log("[1]", m.id, "status=" + m.status, "lastSeq=" + m.lastSeq, "fields=" + Object.keys(m).length);
const e1 = list.j.matches.find((m) => m.id === "eng-sa-clash");
await new Promise((r) => setTimeout(r, 6000));
const e2 = (await J("/api/matches")).j.matches.find((m) => m.id === "eng-sa-clash");
console.log("[1] eng-sa-clash seq", e1?.lastSeq, "->", e2?.lastSeq, e2?.status === "live" && e1?.lastSeq === e2?.lastSeq ? "FAIL (live but frozen)" : "ok");

// item 3: chase banner
const full = await J("/api/matches/demo");
console.log("[3] resultText:", find(full.j, "resultText"), "| runsNeeded:", find(full.j, "runsNeeded"), "| ballsRemaining:", find(full.j, "ballsRemaining"));

// item 4: template commentary (only balls bowled since the restart count)
const last = list.j.matches.find((m) => m.id === "demo").lastSeq;
const balls = (await J(`/api/matches/demo/balls?since=${last - 40}`)).j.balls;
const bad = /tight line|defends|mid-off|good length|beaten|driven firmly|solidly/i;
const hits = balls.filter((b) => !b.aiCommentary && bad.test(b.commentary));
console.log("[4] template lines with banned phrases:", hits.length, hits.slice(0, 3).map((b) => b.commentary));

// item 6: Ask chips
const login = await post("/api/auth/login", { email: "a@b.com", password: "Pass1234" });
const tok = login.j.token;
for (const q of ["What is the current score and run rate?", "Who is the top scorer right now?", "Who is the best bowler so far?", "What do they need to win?", "Who will win the IPL next year?"]) {
    const r = await post("/api/matches/demo/ask", { question: q }, tok);
    console.log("[6]", r.j.source, "|", q, "->", String(r.j.answer).slice(0, 110));
}

// item 8: role escalation with a new email
const s = await post("/api/auth/signup", { email: `esc${Date.now()}@test.com`, password: "Pass1234", name: "Esc", role: "admin" });
console.log("[8] signup role:", s.j.user?.role, s.j.user?.role === "fan" ? "ok" : "FAIL");
