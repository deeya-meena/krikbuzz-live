const B = (process.env.BASE || "http://localhost:3001").replace(/\/+$/, "");
const m = (await (await fetch(`${B}/api/matches`)).json()).matches.find((x) => x.id === "demo");
const { balls } = await (await fetch(`${B}/api/matches/demo/balls?since=${m.lastSeq - 60}`)).json();
const t = balls.map((b) => new Date(b.createdAt).getTime());
const gaps = t.slice(1).map((x, i) => (x - t[i]) / 1000);
console.log("balls:", balls.length, "max gap:", Math.max(...gaps).toFixed(2) + "s",
    "avg:", (gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(2) + "s");
console.log("gaps over 3s:", gaps.filter((g) => g > 3).map((g) => g.toFixed(2)).join(", ") || "none");
