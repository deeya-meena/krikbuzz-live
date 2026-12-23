const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const m = (await (await fetch(`${B}/api/matches`)).json()).matches.find((x) => x.id === "demo");
const { balls } = await (await fetch(`${B}/api/matches/demo/balls?since=${m.lastSeq - 400}`)).json();
const byCycle = new Map();
for (const b of balls) {
    if (!byCycle.has(b.cycle)) byCycle.set(b.cycle, { 1: [], 2: [] });
    byCycle.get(b.cycle)[b.innings].push(b);
}
const sum = (a, f) => a.reduce((s, b) => s + f(b), 0);
for (const [c, inn] of byCycle) {
    const i1 = inn[1], i2 = inn[2];
    const r1 = sum(i1, (b) => b.totalRuns), r2 = sum(i2, (b) => b.totalRuns);
    const w1 = sum(i1, (b) => (b.isWicket ? 1 : 0)), w2 = sum(i2, (b) => (b.isWicket ? 1 : 0));
    const l1 = sum(i1, (b) => (b.isLegal ? 1 : 0)), l2 = sum(i2, (b) => (b.isLegal ? 1 : 0));
    let note;
    if (!i1.length || !i2.length) note = "partial window, skipped";
    else if (l1 !== 36 && w1 < 10) note = "CHECK: innings 1 ended early without all out";
    else if (l2 === 36) note = "full 6 overs";
    else if (r2 > r1) note = "chase won early (ok)";
    else if (w2 >= 10) note = "all out (ok)";
    else note = "CHECK: innings 2 ended early without a result";
    console.log(`cycle ${c}: inn1 ${r1}/${w1} (${l1} balls), inn2 ${r2}/${w2} (${l2} balls) -> ${note}`);
}
