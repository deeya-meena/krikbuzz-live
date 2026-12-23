const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const j = (r) => r.json().catch(() => ({}));
const find = (o, k) => { if (o && typeof o === "object") { if (k in o) return o[k]; for (const v of Object.values(o)) { const r = find(v, k); if (r !== undefined) return r; } } };

const login = await j(await fetch(`${B}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "a@b.com", password: "Pass1234" }),
}));
const H = { "Content-Type": "application/json", Authorization: `Bearer ${login.token}` };
const uid = login.user.id;

const post = async (body) => {
    const r = await fetch(`${B}/api/matches/demo/predictions`, { method: "POST", headers: H, body: JSON.stringify(body) });
    return `${r.status} ${JSON.stringify(await j(r)).slice(0, 110)}`;
};
const myPoints = async () => {
    const lb = (await j(await fetch(`${B}/api/matches/demo/leaderboard`))).leaderboard;
    return lb.find((x) => x.userId === uid)?.points ?? 0;
};

// wait for a safe moment: early in an over, early in an innings
let sb, inn, cur, cycle;
for (; ;) {
    const det = await j(await fetch(`${B}/api/matches/demo`));
    sb = find(det, "scoreboard") ?? det;
    inn = sb.currentInnings; cycle = sb.cycle;
    const cin = inn === 1 ? sb.innings1 : sb.innings2;
    cur = cin.currentOverNumber;
    const legalSoFar = (cin.currentOverBalls || []).filter((b) => b.isLegal).length;
    if (cur <= 4 && legalSoFar <= 2) break;
    console.log("waiting for a safe point...", { inn, cur, legalSoFar });
    await new Promise((r) => setTimeout(r, 2000));
}
const target = cur + 1;
const baseSeq = sb.lastSeq;
const before = await myPoints();
console.log({ cycle, inn, currentOver: cur, target, pointsBefore: before });

console.log("started over (expect 409):", await post({ innings: inn, over: cur, bucket: "6-10" }));
console.log("next over (expect 201):   ", await post({ innings: inn, over: target, bucket: "6-10" }));
console.log("duplicate (expect 409):   ", await post({ innings: inn, over: target, bucket: "0-5" }));
console.log("bad bucket (expect 400):  ", await post({ innings: inn, over: target, bucket: "7-10" }));

// wait for the target over to finish, computing its actual runs from stored balls
let runs = null;
for (let i = 0; i < 40 && runs === null; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const { balls } = await j(await fetch(`${B}/api/matches/demo/balls?since=${baseSeq}`));
    const ob = balls.filter((b) => b.cycle === cycle && b.innings === inn && b.over === target);
    if (ob.filter((b) => b.isLegal).length >= 6) runs = ob.reduce((s, b) => s + b.totalRuns, 0);
}
if (runs === null) { console.log("over never completed (innings may have ended); rerun"); process.exit(0); }

const idx = (r) => (r <= 5 ? 0 : r <= 10 ? 1 : 2);
const diff = Math.abs(idx(runs) - 1); // predicted "6-10" = index 1
const expected = diff === 0 ? 10 : diff === 1 ? 3 : 0;
console.log(`over ${target} actual runs=${runs}, expected points=${expected}`);

let after = before;
for (let i = 0; i < 10; i++) { // scoring is asynchronous, so allow up to ~20s
    await new Promise((r) => setTimeout(r, 2000));
    after = await myPoints();
    if (after !== before || expected === 0) break;
}
console.log(`points ${before} -> ${after} (delta ${after - before}, expected ${expected})`, after - before === expected ? "PASS" : "FAIL");
