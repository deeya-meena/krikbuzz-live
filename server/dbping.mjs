import fs from "fs";
import pg from "pg";
const url = fs.readFileSync("../.env", "utf8").match(/^DATABASE_URL=(.*)$/m)[1].trim();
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
