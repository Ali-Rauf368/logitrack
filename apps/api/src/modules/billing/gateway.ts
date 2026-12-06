/**
 * Card payment gateway. This build ships a simulated gateway with test card tokens (like
 * Stripe's test mode); a real provider plugs in behind the same interface. Charges are keyed
 * by the payment's idempotency key, so a retry after a timeout never charges twice.
 *   tok_visa, tok_mastercard → approved
 *   tok_declined → card_declined         tok_insufficient → insufficient_funds
 *   tok_expired → expired_card           tok_flaky → gateway error on the first try, then approved
 */
export type ChargeResult = { ok: true; ref: string } | { ok: false; code: string; message: string };
export class GatewayUnavailable extends Error {}

const ledger = new Map<string, ChargeResult>();
const tries = new Map<string, number>();

export async function charge(token: string, amount: number, currency: string, idempotencyKey: string): Promise<ChargeResult> {
  const prev = ledger.get(idempotencyKey);
  if (prev) return prev;
  const n = (tries.get(idempotencyKey) ?? 0) + 1;
  tries.set(idempotencyKey, n);
  if (token === "tok_flaky" && n === 1) throw new GatewayUnavailable("Gateway timeout");
  let r: ChargeResult;
  if (token === "tok_declined") r = { ok: false, code: "card_declined", message: "The card was declined" };
  else if (token === "tok_insufficient") r = { ok: false, code: "insufficient_funds", message: "Insufficient funds" };
  else if (token === "tok_expired") r = { ok: false, code: "expired_card", message: "The card has expired" };
  else if (!token.startsWith("tok_")) r = { ok: false, code: "invalid_token", message: "Unknown card token" };
  else r = { ok: true, ref: `ch_${idempotencyKey.slice(0, 8)}${Date.now().toString(36)}` };
  if (amount <= 0) r = { ok: false, code: "invalid_amount", message: `Invalid amount ${amount} ${currency}` };
  ledger.set(idempotencyKey, r);
  return r;
}
