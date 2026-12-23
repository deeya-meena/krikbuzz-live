import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function readDatabaseUrl() {
    if (process.env.DATABASE_URL) return process.env.DATABASE_URL.trim();
    for (const candidate of [
        path.resolve(__dirname, "../../.env"),
        path.resolve(__dirname, "../.env"),
    ]) {
        if (fs.existsSync(candidate)) {
            const match = fs.readFileSync(candidate, "utf8").match(/^DATABASE_URL=(.*)$/m);
            if (match?.[1]) return match[1].trim();
        }
    }
    throw new Error("DATABASE_URL not found in environment or .env");
}

const url = readDatabaseUrl();
const c = new pg.Client({ connectionString: url });
let t = performance.now();
await c.connect();
console.log("connect:", Math.round(performance.now() - t), "ms");
for (let i = 0; i < 6; i++) {
    t = performance.now();
    await c.query("SELECT 1");
    console.log("SELECT 1:", Math.round(performance.now() - t), "ms");
}
await c.end();
