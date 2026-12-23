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
for (const b of balls) {
    const k = `${b.cycle}-${b.innings}-${b.over}`;
    overs.set(k, (overs.get(k) || 0) + (b.isLegal ? 1 : 0));
}
const keys = [...overs.keys()];
const bad = keys.slice(1, -1).filter((k) => overs.get(k) !== 6);
console.log("complete overs without exactly 6 legal balls:", bad.length ? bad.join(", ") : "none");
