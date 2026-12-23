import WebSocket from "ws";

const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const WS_BASE = B.replace(/^http/, "ws");
const url = (since) => `${WS_BASE}/ws?matchId=demo&since=${since}`;

function listen(since, ms) {
    return new Promise((resolve) => {
        const seqs = [];
        const ws = new WebSocket(url(since));
        ws.on("message", (d) => {
            const m = JSON.parse(d.toString());
            if (m.type === "ball") seqs.push(m.seq);
        });
        ws.on("error", (e) => console.log("ws error:", e.message));
        setTimeout(() => { ws.close(); resolve(seqs); }, ms);
    });
}

const a = await listen(0, 5000);
const last = a.at(-1);
console.log(`connect 1: ${a.length} balls, last seq ${last}`);

console.log("offline for 10s...");
await new Promise((r) => setTimeout(r, 10000));

const b = await listen(last, 5000);
console.log("reconnect seqs:", b.join(", "));
const ordered = b.every((s, i) => i === 0 || s === b[i - 1] + 1);
console.log("starts at last+1:", b[0] === last + 1);
console.log("consecutive, no gaps or duplicates:", ordered);
console.log("catch-up delivered missed balls:", b.length >= 3);
