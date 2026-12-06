import { Queue, UnrecoverableError, Worker, type JobsOptions } from "bullmq";
import { env } from "../config/env";
import { logger } from "./logger";
import { redis } from "./redis";

/**
 * Background work: shipment event fan-out (notifications, sockets, webhooks), invoicing,
 * payment processing, webhook delivery and scheduled sweeps.
 * bullmq mode: Redis-backed, retried with exponential backoff, deduplicated by jobId.
 * inline mode (tests / no Redis): runs in-process; flushJobs() awaits everything pending.
 */
type Handler = (data: any, meta: { attempt: number; jobId?: string }) => Promise<unknown>;
const handlers = new Map<string, Handler>();
const repeatables: { name: string; everyMs: number }[] = [];
let queue: Queue | null = null;
let worker: Worker | null = null;
const inflight = new Set<Promise<unknown>>();
const seen = new Set<string>();

export function registerJob(name: string, fn: Handler) { handlers.set(name, fn); }
export function every(name: string, everyMs: number) { repeatables.push({ name, everyMs }); }

const DEFAULTS: JobsOptions = { attempts: 5, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 };

export async function enqueue(name: string, data: Record<string, unknown> = {}, opts: JobsOptions = {}) {
  if (env.queueMode === "bullmq") {
    queue ??= new Queue("logitrack", { connection: redis()! });
    await queue.add(name, data, { ...DEFAULTS, ...opts });
    return;
  }
  if (opts.jobId) { if (seen.has(opts.jobId)) return; seen.add(opts.jobId); }
  const run = async () => {
    const h = handlers.get(name);
    if (!h) throw new Error(`No job handler for ${name}`);
    const attempts = opts.attempts ?? DEFAULTS.attempts!;
    for (let attempt = 1; ; attempt++) {
      try { return await h(data, { attempt, jobId: opts.jobId }); } catch (e) {
        if (attempt >= attempts || (e as any)?.permanent) { logger.warn({ name, err: (e as Error).message }, "job failed"); return; }
      }
    }
  };
  const p = new Promise((r) => setImmediate(r)).then(run).finally(() => inflight.delete(p));
  inflight.add(p);
}

/** Inline mode: wait until no jobs are pending (jobs may enqueue further jobs). */
export async function flushJobs() {
  while (inflight.size) await Promise.all([...inflight]);
}

export async function runJobNow(name: string, data: Record<string, unknown> = {}) {
  const h = handlers.get(name);
  if (!h) throw new Error(`No job handler for ${name}`);
  return h(data, { attempt: 1 });
}

export const jobNames = () => [...handlers.keys()];
export const scheduled = () => [...repeatables];

/** A failure that retrying cannot fix (e.g. card declined). */
export class PermanentJobError extends Error { permanent = true; }

export async function startWorker() {
  if (env.queueMode !== "bullmq") {
    if (env.isTest) return;
    for (const r of repeatables) setInterval(() => void enqueue(r.name), r.everyMs).unref();
    logger.info("Jobs run in-process (no Redis configured)");
    return;
  }
  queue ??= new Queue("logitrack", { connection: redis()! });
  for (const r of repeatables) await queue.upsertJobScheduler(`every:${r.name}`, { every: r.everyMs }, { name: r.name, opts: { attempts: 1 } });
  worker = new Worker("logitrack", async (job) => {
    const h = handlers.get(job.name);
    if (!h) throw new Error(`No job handler for ${job.name}`);
    try {
      return await h(job.data, { attempt: job.attemptsMade + 1, jobId: job.id });
    } catch (e) {
      // Permanent failures (e.g. card declined) are not retried.
      if ((e as any)?.permanent) throw new UnrecoverableError((e as Error).message);
      throw e;
    }
  }, { connection: redis()!, concurrency: 8 });
  worker.on("failed", (job, err) => logger.warn({ job: job?.name, attempt: job?.attemptsMade, err: err.message }, "job failed"));
  logger.info({ jobs: handlers.size, scheduled: repeatables.length }, "BullMQ worker started");
}

export async function stopWorker() {
  await worker?.close();
  await queue?.close();
  worker = null; queue = null;
}

export async function queueStats() {
  if (env.queueMode !== "bullmq") return { mode: "inline" as const, pending: inflight.size };
  queue ??= new Queue("logitrack", { connection: redis()! });
  return { mode: "bullmq" as const, ...(await queue.getJobCounts("waiting", "active", "delayed", "failed", "completed")) };
}

export async function recentJobs(limit = 50) {
  if (env.queueMode !== "bullmq") return [];
  queue ??= new Queue("logitrack", { connection: redis()! });
  const jobs = await queue.getJobs(["failed", "completed", "active", "delayed", "waiting"], 0, limit - 1);
  return Promise.all(jobs.filter(Boolean).map(async (j) => ({ id: j.id, name: j.name, state: await j.getState(), attempts: j.attemptsMade, failedReason: j.failedReason || null, finishedOn: j.finishedOn ?? null, timestamp: j.timestamp })));
}

export async function retryJob(id: string) {
  queue ??= new Queue("logitrack", { connection: redis()! });
  const j = await queue.getJob(id);
  if (j) await j.retry();
}
