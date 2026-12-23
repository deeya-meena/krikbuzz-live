import WebSocket from "ws";
const firstArgIsUrl = process.argv[2]?.startsWith("http");
const base = (
  process.env.BASE ||
  (firstArgIsUrl ? process.argv[2] : "") ||
  "http://localhost:3001"
).replace(/\/+$/, "");
const argOffset = firstArgIsUrl ? 3 : 2;
const N = Number(process.argv[argOffset] || 50), SECS = Number(process.argv[argOffset + 1] || 60);
const wsBase = base.replace(/^http/, "ws");
const m = (await (await fetch(`${base}/api/matches`)).json()).matches.find((x) => x.id === "demo");
const recv = new Map(), created = new Map();
let open = 0, errors = 0, closed = 0;
const socks = [];
for (let i = 0; i < N; i++) {
  const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${m.lastSeq}`);
  ws.on("open", () => open++);
  ws.on("error", () => errors++);
  ws.on("close", () => closed++);
  ws.on("message", (d) => {
    const t = Date.now();
    let msg; try { msg = JSON.parse(d.toString()); } catch { return; }
    if (msg.type !== "ball") return;
    if (!recv.has(msg.seq)) recv.set(msg.seq, []);
    recv.get(msg.seq).push(t);
    const ca = msg.createdAt ?? msg.ball?.createdAt;
    if (ca) created.set(msg.seq, new Date(ca).getTime());
  });
  socks.push(ws);
}
await new Promise((r) => setTimeout(r, 4000));
const startAt = Date.now();
console.log(`connected: ${open}/${N}, errors: ${errors}. measuring for ${SECS}s...`);
await new Promise((r) => setTimeout(r, SECS * 1000));
const alive = socks.filter((s) => s.readyState === 1).length;
const closedEarly = closed;
socks.forEach((s) => s.close());
const lat = []; let balls = 0, full = 0, worstSpread = 0;
for (const [seq, ts] of [...recv].sort((a, b) => a[0] - b[0])) {
  if (Math.min(...ts) < startAt) continue;
  balls++;
  if (ts.length === alive) full++;
  worstSpread = Math.max(worstSpread, Math.max(...ts) - Math.min(...ts));
  if (created.has(seq)) for (const t of ts) lat.push(t - created.get(seq));
}
lat.sort((a, b) => a - b);
const p = (q) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(q * lat.length))] : NaN);
console.log(`clients still connected: ${alive}/${N}, closed early: ${closedEarly}`);
console.log(`balls measured: ${balls}, delivered to ALL clients: ${full}/${balls}`);
console.log(`worst spread between first and last client: ${worstSpread}ms (want well under 1000)`);
console.log(`latency vs createdAt p50=${p(0.5)}ms p95=${p(0.95)}ms max=${lat.at(-1)}ms (clock skew affects this on a remote host)`);
