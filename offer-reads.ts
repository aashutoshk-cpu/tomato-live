import { pool } from "./db.ts";
type Offer = { offer_id: string; order_id: string; expires: Date };
type Waiter = {
  id: string;
  resolve: (rows: Offer[]) => void;
  reject: (e: unknown) => void;
};
let pending: Waiter[] = [];

// Combine read-only polls arriving together. Each caller gets only their
// authenticated rider's offers. Acceptance still rechecks expiry under lock.
export function riderOffers(id: string) {
  return new Promise<Offer[]>((resolve, reject) => {
    if (!pending.length) setTimeout(flush, 2);
    pending.push({ id, resolve, reject });
  });
}
async function flush() {
  const batch = pending;
  pending = [];
  try {
    const { rows } = await pool.query<Offer & { rider_id: string }>(
      "select rider_id,id offer_id,order_id,expires from offers where rider_id=any($1::uuid[]) and state='pending' and expires>now()",
      [[...new Set(batch.map((w) => w.id))]],
    );
    const grouped = new Map<string, Offer[]>();
    for (const { rider_id, ...offer } of rows) {
      if (!grouped.has(rider_id)) grouped.set(rider_id, []);
      grouped.get(rider_id)!.push(offer);
    }
    for (const w of batch) w.resolve(grouped.get(w.id) ?? []);
  } catch (error) {
    for (const w of batch) w.reject(error);
  }
}
