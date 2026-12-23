const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const seqNow = async () => (await (await fetch(`${B}/api/matches`)).json()).matches.find((m) => m.id === "demo").lastSeq;
let prev = await seqNow(), stalls = 0;
console.log("start seq", prev);
for (let i = 1; i <= 20; i++) {
    await new Promise((r) => setTimeout(r, 30000));
    let s;
    try { s = await seqNow(); } catch (e) { console.log(`${i * 30}s: API DOWN`, e.cause?.code || e.message); stalls++; continue; }
    const d = s - prev;
    if (d < 8) stalls++;
    console.log(`${i * 30}s: seq ${s} (+${d} in 30s)`, d < 8 ? "<-- slow or stalled" : "");
    prev = s;
}
console.log("done, stalled intervals:", stalls);
