import WebSocket from "ws";
const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const WS_BASE = B.replace(/^http/, "ws");
const getLast = async () => (await (await fetch(`${B}/api/matches`)).json()).matches.find((m) => m.id === "demo").lastSeq;

function listen(since, ms) {
    return new Promise((resolve) => {
        const seqs = [];
        const t0 = Date.now();
        let first = null;
        const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${since}`);
        ws.on("message", (d) => {
            const m = JSON.parse(d.toString());
            if (m.type === "ball") { if (first === null) first = Date.now() - t0; seqs.push(m.seq); }
        });
        ws.on("error", (e) => console.log("  ws error:", e.message));
        setTimeout(() => { ws.close(); resolve({ seqs, first }); }, ms);
    });
}
const consecutive = (s) => s.every((x, i) => i === 0 || x === s[i - 1] + 1);

// A: reconnect shortly behind live
let last = await getLast();
let r = await listen(last - 30, 8000);
console.log(`A since=last-30: ${r.seqs.length} balls, first after ${r.first}ms, starts at ${r.seqs[0]} (want ${last - 29}), consecutive=${consecutive(r.seqs)}`);

// B: connect live, drop, reconnect with the last seq seen
r = await listen(await getLast(), 6000);
const seen = r.seqs.at(-1);
console.log(`B live only: ${r.seqs.length} balls, last seen ${seen}`);
await new Promise((x) => setTimeout(x, 10000));
if (seen === undefined) console.log("B: no live balls received, cannot test reconnect");
else {
    r = await listen(seen, 6000);
    console.log(`B reconnect since=${seen}: starts at ${r.seqs[0]} (want ${seen + 1}), ${r.seqs.length} balls, consecutive=${consecutive(r.seqs)}`);
}

// C: full replay from 0
last = await getLast();
r = await listen(0, 30000);
console.log(`C since=0 (match has ~${last} balls): ${r.seqs.length} received, first after ${r.first}ms, consecutive=${consecutive(r.seqs)}`);
