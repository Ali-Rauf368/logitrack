import { Router } from "express";
import { z } from "zod";
import { cid, requirePerm } from "../../core/auth";
import { notFound, unprocessable } from "../../core/errors";
import { body, idParam } from "../../core/http";
import { Driver } from "../drivers/models";
import { Vehicle } from "../fleet/models";
import { Route } from "./models";
import { createRoute, planRoute, routeDetail, zPlan } from "./service";

export const routingRoutes = Router();

routingRoutes.get("/", requirePerm("routes.manage", "tracking.read"), async (req, res) => {
  const companyId = cid(req);
  const routes = await Route.find({ companyId, ...(req.query.status ? { status: String(req.query.status) } : {}) }).sort({ departAt: -1 }).limit(100);
  const [drivers, vehicles] = await Promise.all([Driver.find({ companyId }, { name: 1 }), Vehicle.find({ companyId }, { plate: 1 })]);
  res.json({ routes: routes.map((r) => ({ ...r.toJSON(), driver: drivers.find((d) => String(d._id) === String(r.driverId))?.name, plate: vehicles.find((v) => String(v._id) === String(r.vehicleId))?.plate })) });
});

/** Preview: optimised order, timings, distance, fuel; nothing is saved or assigned. */
routingRoutes.post("/preview", requirePerm("routes.manage"), async (req, res) => {
  res.json(await planRoute(cid(req), body(req, zPlan)));
});

routingRoutes.post("/", requirePerm("routes.manage"), async (req, res) => {
  res.status(201).json(await createRoute(req.ctx, body(req, zPlan)));
});

routingRoutes.get("/:id", requirePerm("routes.manage", "tracking.read"), async (req, res) => {
  res.json(await routeDetail(cid(req), idParam(req)));
});

routingRoutes.post("/:id/status", requirePerm("routes.manage"), async (req, res) => {
  const b = body(req, z.object({ status: z.enum(["in_progress", "completed", "cancelled"]) }));
  const r = await Route.findOne({ companyId: cid(req), _id: idParam(req) });
  if (!r) throw notFound("Route");
  if (["completed", "cancelled"].includes(r.status)) throw unprocessable("Route is closed", "closed");
  r.status = b.status;
  await r.save();
  res.json(r);
});
