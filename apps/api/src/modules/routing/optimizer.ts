/**
 * Pickup-and-delivery route optimisation for one vehicle.
 * Node 0 is the start (depot). Each shipment has a delivery node and, unless it's already on
 * board, a pickup node that must come before it. The cost is travel time from the matrix.
 *  1. Construction: nearest feasible neighbour (only pickups, or deliveries whose pickup is done).
 *  2. Improvement: 2-opt segment reversal and or-opt (move one stop), keeping only feasible
 *     orders, until no move improves the route.
 * Exact solutions are NP-hard; this is the usual practical heuristic and stays fast for the
 * 2–60 stops a single vehicle handles in a day.
 */
export interface Task { pickup: number | null; delivery: number }

export function routeCost(order: number[], cost: number[][], returnTo: number | null) {
  let c = 0, prev = 0;
  for (const n of order) { c += cost[prev][n]; prev = n; }
  if (returnTo !== null) c += cost[prev][returnTo];
  return c;
}

export function feasible(order: number[], tasks: Task[]) {
  const pos = new Map(order.map((n, i) => [n, i]));
  return tasks.every((t) => t.pickup === null || (pos.get(t.pickup)! < pos.get(t.delivery)!));
}

export function nearestNeighbour(tasks: Task[], cost: number[][]) {
  const done = new Set<number>([0]);
  const pickupOf = new Map(tasks.map((t) => [t.delivery, t.pickup]));
  const all = tasks.flatMap((t) => (t.pickup === null ? [t.delivery] : [t.pickup, t.delivery]));
  const order: number[] = [];
  let at = 0;
  while (order.length < all.length) {
    let best = -1, bestCost = Infinity;
    for (const n of all) {
      if (done.has(n)) continue;
      const p = pickupOf.get(n);
      if (p !== undefined && p !== null && !done.has(p)) continue;
      if (cost[at][n] < bestCost) { best = n; bestCost = cost[at][n]; }
    }
    order.push(best); done.add(best); at = best;
  }
  return order;
}

export function improve(order: number[], tasks: Task[], cost: number[][], returnTo: number | null, maxRounds = 50) {
  let best = [...order], bestCost = routeCost(best, cost, returnTo);
  for (let round = 0; round < maxRounds; round++) {
    let improved = false;
    // 2-opt: reverse best[i..k]
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        const c = routeCost(cand, cost, returnTo);
        if (c + 1e-9 < bestCost && feasible(cand, tasks)) { best = cand; bestCost = c; improved = true; }
      }
    }
    // or-opt: move one stop elsewhere
    for (let i = 0; i < best.length; i++) {
      for (let j = 0; j < best.length; j++) {
        if (i === j) continue;
        const cand = [...best];
        const [n] = cand.splice(i, 1);
        cand.splice(j, 0, n);
        const c = routeCost(cand, cost, returnTo);
        if (c + 1e-9 < bestCost && feasible(cand, tasks)) { best = cand; bestCost = c; improved = true; }
      }
    }
    if (!improved) break;
  }
  return { order: best, cost: bestCost };
}

export function optimise(tasks: Task[], cost: number[][], returnTo: number | null) {
  if (!tasks.length) return { order: [], cost: 0 };
  return improve(nearestNeighbour(tasks, cost), tasks, cost, returnTo);
}
