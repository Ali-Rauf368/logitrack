import type { Server as HttpServer } from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server } from "socket.io";
import { buildCtx, can, verifyAccess, type Ctx } from "../core/auth";
import { env } from "../config/env";
import { logger } from "./logger";
import { redis } from "./redis";

/**
 * Rooms: company:<id> (staff with tracking.read), user:<id> (personal notifications),
 * shipment:<id> (live tracking; customers and drivers may join only their own shipments).
 * With Redis, the adapter lets any API or worker process emit to all connected clients.
 */
let io: Server | null = null;
type Joiner = (ctx: Ctx, shipmentId: string) => Promise<boolean>;
let canJoinShipment: Joiner = async () => false;
export const setShipmentAccess = (fn: Joiner) => { canJoinShipment = fn; };

export function initSocket(server: HttpServer) {
  io = new Server(server, { cors: { origin: env.webOrigin, credentials: true }, path: "/socket.io" });
  const r = redis();
  if (r) io.adapter(createAdapter(r.duplicate(), r.duplicate()));
  io.use(async (socket, next) => {
    try {
      const { userId, companyId } = await verifyAccess(String(socket.handshake.auth?.token ?? ""));
      socket.data.ctx = await buildCtx(userId, companyId);
      next();
    } catch { next(new Error("unauthorized")); }
  });
  io.on("connection", (socket) => {
    const ctx = socket.data.ctx as Ctx;
    socket.join(`user:${ctx.userId}`);
    if (ctx.companyId && can(ctx, "tracking.read") && !ctx.customerId) socket.join(`company:${ctx.companyId}`);
    socket.on("shipment:watch", async (id: string, ack?: (ok: boolean) => void) => {
      const ok = typeof id === "string" && (await canJoinShipment(ctx, id).catch(() => false));
      if (ok) socket.join(`shipment:${id}`);
      ack?.(ok);
    });
    socket.on("shipment:unwatch", (id: string) => socket.leave(`shipment:${id}`));
  });
  logger.info("Socket.IO ready");
  return io;
}

/** Socket.IO can only emit from a process with a server or a Redis emitter; otherwise this is a no-op. */
export function emit(room: string, event: string, payload: unknown) {
  io?.to(room).emit(event, payload);
}
export const closeSocket = () => new Promise<void>((r) => (io ? io.close(() => r()) : r()));
