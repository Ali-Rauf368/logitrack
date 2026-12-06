// npm run dev: local MongoDB + Redis, then the API (with BullMQ worker, Socket.IO and the GPS simulator) and the web app.
import { spawn } from "node:child_process";
import { MONGO_URL, REDIS_URL, startInfra } from "./infra.mjs";

const color = { infra: 90, api: 36, web: 35 };
const say = (name, line) => process.stdout.write(`\x1b[${color[name]}m[${name}]\x1b[0m ${line}\n`);
const infra = await startInfra((l) => say("infra", l));

const env = { ...process.env, MONGO_URL: process.env.MONGO_URL ?? MONGO_URL, REDIS_URL: process.env.REDIS_URL ?? REDIS_URL, SIMULATOR: process.env.SIMULATOR ?? "demo" };
const procs = [
  ["api", spawn("npm", ["-w", "apps/api", "run", "dev"], { env })],
  ["web", spawn("npm", ["-w", "apps/web", "run", "dev"], { env })],
];
for (const [name, p] of procs) {
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => String(d).split("\n").filter(Boolean).forEach((l) => say(name, l)));
  p.on("exit", (code) => { say(name, `exited (${code})`); stop(); });
}
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const [, p] of procs) p.kill("SIGTERM");
  setTimeout(() => { for (const p of infra) p.kill("SIGTERM"); process.exit(0); }, 1500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
