import { money } from "../../core/http";
import type { LatLng } from "../../infra/db";
import { routeLeg } from "../../infra/maps";

export interface Tariff {
  currency: string; baseFee: number; perKm: number; perKg: number; volumetricDivisor: number;
  serviceMultipliers: Record<"standard" | "express" | "same_day", number>; serviceHours: Record<"standard" | "express" | "same_day", number>;
  fuelSurchargePct: number; taxRate: number; minimumCharge: number;
}
export interface ItemDims { quantity: number; weightKg: number; lengthCm?: number; widthCm?: number; heightCm?: number }
export type ServiceLevel = "standard" | "express" | "same_day";

/** Chargeable weight: per item, the greater of actual and volumetric weight (L×W×H / divisor). */
export function chargeableWeight(items: ItemDims[], divisor: number) {
  let actual = 0, chargeable = 0, volume = 0;
  for (const i of items) {
    const vol = i.lengthCm && i.widthCm && i.heightCm ? (i.lengthCm * i.widthCm * i.heightCm) / divisor : 0;
    actual += i.weightKg * i.quantity;
    chargeable += Math.max(i.weightKg, vol) * i.quantity;
    volume += i.lengthCm && i.widthCm && i.heightCm ? (i.lengthCm * i.widthCm * i.heightCm * i.quantity) / 1e6 : 0;
  }
  return { actualKg: money(actual), chargeableKg: money(chargeable), volumeM3: Math.round(volume * 1000) / 1000 };
}

export function priceFor(t: Tariff, distanceKm: number, chargeableKg: number, level: ServiceLevel, discountPct = 0) {
  const base = t.baseFee, distance = distanceKm * t.perKm, weight = chargeableKg * t.perKg;
  const multiplier = t.serviceMultipliers[level] ?? 1;
  const beforeFuel = (base + distance + weight) * multiplier;
  const fuelSurcharge = beforeFuel * t.fuelSurchargePct;
  const gross = Math.max(beforeFuel + fuelSurcharge, t.minimumCharge);
  const discount = gross * (discountPct / 100);
  const net = money(gross - discount), tax = money(net * t.taxRate);
  return {
    currency: t.currency, distanceKm: money(distanceKm), chargeableKg, base: money(base), distance: money(distance), weight: money(weight),
    serviceMultiplier: multiplier, fuelSurcharge: money(fuelSurcharge), discount: money(discount), net, tax, total: money(net + tax),
  };
}

export async function quote(t: Tariff, pickup: LatLng, dropoff: LatLng, items: ItemDims[], level: ServiceLevel, discountPct = 0) {
  const leg = await routeLeg(pickup, dropoff);
  const w = chargeableWeight(items, t.volumetricDivisor);
  const price = priceFor(t, leg.distanceKm, w.chargeableKg, level, discountPct);
  const promisedBy = new Date(Date.now() + (t.serviceHours[level] ?? 72) * 3600_000);
  return { price, weightKg: w.actualKg, chargeableKg: w.chargeableKg, volumeM3: w.volumeM3, distanceKm: leg.distanceKm, durationMin: leg.durationMin, distanceSource: leg.source, promisedBy };
}
