const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const m = (await (await fetch(`${B}/api/matches`)).json()).matches.find((x) => x.id === "demo");
const { balls } = await (await fetch(`${B}/api/matches/demo/balls?since=${m.lastSeq - 400}`)).json();
let gaps = 0, dup = 0;
for (let i = 1; i < balls.length; i++) {
    if (balls[i].seq === balls[i - 1].seq) dup++;
    else if (balls[i].seq !== balls[i - 1].seq + 1) gaps++;
}
console.log(`balls checked: ${balls.length}, seq gaps: ${gaps}, duplicates: ${dup}`);
const overs = new Map();
const innTotals = new Map();
for (const b of balls) {
    const k = `${b.cycle}-${b.innings}-${b.over}`;
    overs.set(k, (overs.get(k) || 0) + (b.isLegal ? 1 : 0));

    const ik = `${b.cycle}-${b.innings}`;
    const prev = innTotals.get(ik) || {
        runs: 0,
        wickets: 0,
        legal: 0,
        minOver: b.over,
        maxOver: b.over,
    };
    innTotals.set(ik, {
        runs: prev.runs + b.totalRuns,
        wickets: prev.wickets + (b.isWicket ? 1 : 0),
        legal: prev.legal + (b.isLegal ? 1 : 0),
        minOver: Math.min(prev.minOver, b.over),
        maxOver: Math.max(prev.maxOver, b.over),
    });
}
const keys = [...overs.keys()];
const earliestCycle = balls.length ? balls[0].cycle : null;
const earlyFinish = [];
const bad = [];
for (const k of keys.slice(1, -1)) {
    if (overs.get(k) === 6) continue;
    const [cycle, innings, over] = k.split("-").map(Number);
    const inn = innTotals.get(`${cycle}-${innings}`);
    const isLastOverOfInn = inn && over === inn.maxOver;
    const allOut = inn && inn.wickets >= 10;
    const inn1 = innTotals.get(`${cycle}-1`);
    const inn1Complete = inn1 && inn1.minOver === 1 && (inn1.legal >= 36 || inn1.wickets >= 10);
    const chaseWon = innings === 2 && inn && inn1Complete && inn.runs > inn1.runs;

    if (isLastOverOfInn && (allOut || chaseWon || (cycle === earliestCycle && !inn1Complete))) {
        earlyFinish.push(k);
    } else {
        bad.push(k);
    }
}
console.log("complete overs without exactly 6 legal balls:", bad.length ? bad.join(", ") : "none");
if (earlyFinish.length) {
    console.log("early-finish / edge-cycle final overs (ok):", earlyFinish.join(", "));
}
