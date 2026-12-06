// Starts a project-local MongoDB (single-node replica set, needed for transactions) and Redis.
// Binaries are downloaded (MongoDB) or built (Redis) once into the user cache on first run.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MONGO_PORT = 27300, REDIS_PORT = 6390;
const local = (p) => path.join(root, ".local", p);

const portOpen = (port) => new Promise((r) => { const s = net.connect(port, "127.0.0.1"); s.on("connect", () => { s.end(); r(true); }); s.on("error", () => r(false)); });
const wait = async (port, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await portOpen(port)) return; await new Promise((r) => setTimeout(r, 300)); } throw new Error(`port ${port} did not open`); };

export async function startInfra(log = console.log) {
  const children = [];
  if (!(await portOpen(MONGO_PORT))) {
    const { MongoBinary } = require("mongodb-memory-server-core");
    log("Preparing MongoDB binary (first run downloads it)…");
    const { mongoCompat } = require("./mongo-compat.cjs");
    const { version } = mongoCompat();
    const bin = await MongoBinary.getPath({ version });
    log(`MongoDB ${version}`);
    fs.mkdirSync(local("mongo"), { recursive: true });
    const p = spawn(bin, ["--replSet", "rs0", "--dbpath", local("mongo"), "--port", String(MONGO_PORT), "--bind_ip", "127.0.0.1", "--quiet", "--logpath", local("mongo.log"), "--logappend"], { stdio: "ignore", env: process.env });
    children.push(p);
    await wait(MONGO_PORT);
    const { MongoClient } = require("mongodb");
    const c = new MongoClient(`mongodb://127.0.0.1:${MONGO_PORT}/?directConnection=true`);
    await c.connect();
    try { await c.db("admin").command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: `127.0.0.1:${MONGO_PORT}` }] } }); log("Replica set initiated"); }
    catch (e) { if (!/already initialized/i.test(e.message)) throw e; }
    for (let i = 0; i < 60; i++) { const s = await c.db("admin").command({ hello: 1 }); if (s.isWritablePrimary) break; await new Promise((r) => setTimeout(r, 500)); }
    await c.close();
    log(`MongoDB on ${MONGO_PORT}`);
  } else log(`MongoDB already running on ${MONGO_PORT}`);

  if (!(await portOpen(REDIS_PORT))) {
    const { RedisBinary } = require("redis-memory-server");
    log("Preparing Redis binary (first run builds it from source)…");
    const bin = await RedisBinary.getPath();
    fs.mkdirSync(local("redis"), { recursive: true });
    const p = spawn(bin, ["--port", String(REDIS_PORT), "--bind", "127.0.0.1", "--dir", local("redis"), "--appendonly", "yes", "--save", ""], { stdio: "ignore" });
    children.push(p);
    await wait(REDIS_PORT);
    log(`Redis on ${REDIS_PORT}`);
  } else log(`Redis already running on ${REDIS_PORT}`);
  return children;
}

export const MONGO_URL = `mongodb://127.0.0.1:${MONGO_PORT}/logitrack?replicaSet=rs0&directConnection=true`;
export const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}`;
