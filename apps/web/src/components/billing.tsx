import { useState } from "react";
import { api, newKey, useAction } from "@/lib/api";
import { date, label, money } from "@/lib/format";
import { Badge, ErrorNote, Field, Modal, Table } from "@/components/ui";

export const INVOICE_TONE: Record<string, "ok" | "warn" | "bad" | "neutral" | "info"> = { paid: "ok", issued: "info", partially_paid: "warn", void: "neutral" };
export function InvoiceStatus({ inv }: { inv: any }) {
  return inv.overdue ? <Badge tone="bad">overdue</Badge> : <Badge tone={INVOICE_TONE[inv.status] ?? "neutral"}>{label(inv.kind === "credit_note" ? "credit note" : inv.status)}</Badge>;
}

export const TEST_CARDS = [
  { token: "tok_visa", label: "Visa •••• 4242 (succeeds)" },
  { token: "tok_declined", label: "Card declined" },
  { token: "tok_insufficient", label: "Insufficient funds" },
  { token: "tok_expired", label: "Expired card" },
  { token: "tok_flaky", label: "Gateway timeout, then succeeds on retry" },
];

/** Payments carry an Idempotency-Key generated once per modal, so a double click or a retry after a timeout can't charge twice. */
export function PayModal({ invoice, staff, onClose, onDone }: { invoice: any; staff?: boolean; onClose: () => void; onDone: () => void }) {
  const [key] = useState(newKey);
  const [method, setMethod] = useState(staff ? "bank_transfer" : "card");
  const [amount, setAmount] = useState<number>(invoice.balance);
  const [cardToken, setCardToken] = useState("tok_visa");
  const [reference, setReference] = useState("");
  const [result, setResult] = useState<any>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal open title={`Pay ${invoice.number}`} onClose={onClose}>
      {result ? (
        <div className="space-y-3 text-sm">
          {result.status === "pending" || result.status === "processing" ? <p>Payment of {money(result.amount)} is being processed. You'll get a notification when the card is charged.</p> : <p>Recorded {money(result.amount)} ({label(result.method)}).</p>}
          <div className="flex justify-end"><button className="btn-primary" onClick={() => { onDone(); onClose(); }}>Done</button></div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/billing/invoices/${invoice._id}/payments`, { json: { method, amount, cardToken: method === "card" ? cardToken : undefined, reference: reference || undefined }, idempotencyKey: key }), setResult); }}>
          <p className="text-sm text-muted">Balance due {money(invoice.balance)}{invoice.dueAt ? ` by ${date(invoice.dueAt)}` : ""}.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Method"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="card">Card</option>{staff && <><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option></>}</select></Field>
            <Field label="Amount"><input className="input" type="number" step="0.01" min={0.01} max={invoice.balance} value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></Field>
          </div>
          {method === "card" ? <Field label="Card" hint="Test cards for the simulated gateway"><select className="input" value={cardToken} onChange={(e) => setCardToken(e.target.value)}>{TEST_CARDS.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}</select></Field>
            : <Field label="Reference"><input className="input" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Pay {money(amount)}</button></div>
        </form>
      )}
    </Modal>
  );
}

export function StatementView({ s }: { s: any }) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-5 gap-2 text-sm">{Object.entries(s.aging).map(([k, v]) => <div key={k} className="rounded-lg bg-raised p-2"><div className="text-xs text-muted">{k === "current" ? "Not yet due" : k.replace("d", "").replace("_plus", "+ days").replace("_", "–") + (k.endsWith("plus") ? "" : " days")}</div><div className="tabular-nums">{money(v as number)}</div></div>)}</div>
      <Table dense rows={[{ _id: "o", date: s.from, type: "opening", reference: "", description: "Opening balance", debit: 0, credit: 0, balance: s.openingBalance }, ...s.lines.map((l: any, i: number) => ({ ...l, _id: String(i) }))]} columns={[
        { key: "date", label: "Date", render: (l: any) => date(l.date) },
        { key: "reference", label: "Reference", render: (l: any) => <span className="mono">{l.reference}</span> },
        { key: "description", label: "Description" },
        { key: "debit", label: "Charges", align: "right", render: (l: any) => l.debit ? money(l.debit) : "" },
        { key: "credit", label: "Payments / credits", align: "right", render: (l: any) => l.credit ? money(l.credit) : "" },
        { key: "balance", label: "Balance", align: "right", render: (l: any) => money(l.balance) },
      ]} />
      <p className="text-right text-sm">Closing balance <b>{money(s.closingBalance)}</b></p>
    </div>
  );
}
