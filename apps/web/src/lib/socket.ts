import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { getToken, onSession } from "./api";

let socket: Socket | null = null;
let connectedToken: string | null = null;

function ensure() {
  const t = getToken();
  if (!t) return null;
  if (socket && connectedToken === t) return socket;
  socket?.disconnect();
  connectedToken = t;
  socket = io({ path: "/socket.io", auth: { token: t }, transports: ["websocket", "polling"] });
  return socket;
}
onSession((s) => { if (!s) { socket?.disconnect(); socket = null; connectedToken = null; } else if (socket) ensure(); });

/** Subscribes to a Socket.IO event for the lifetime of the component. */
export function useSocketEvent<T = any>(event: string, handler: (payload: T) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const s = ensure();
    if (!s) return;
    const fn = (p: T) => ref.current(p);
    s.on(event, fn);
    return () => { s.off(event, fn); };
  }, [event]);
}

/** Joins a shipment's live-tracking room. */
export function useWatchShipment(id: string | null | undefined) {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    const s = ensure();
    if (!s || !id) return;
    const join = () => s.emit("shipment:watch", id, (r: boolean) => setOk(r));
    join();
    s.on("connect", join);
    return () => { s.off("connect", join); s.emit("shipment:unwatch", id); };
  }, [id]);
  return ok;
}

export function useSocketStatus() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const s = ensure();
    if (!s) return;
    const on = () => setUp(true), off = () => setUp(false);
    setUp(s.connected);
    s.on("connect", on); s.on("disconnect", off);
    return () => { s.off("connect", on); s.off("disconnect", off); };
  }, []);
  return up;
}
