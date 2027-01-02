import { rd2num, to_units } from "../helpers/decimal";

export interface ISettledGrossInput {
  net: number | null;
  settled_net: number | null;
  fee_base: number | null;
  fee_fsa: number | null;
  fee_processing: number | null;
  fee_allowance: number | null;
}

/** integer cents of fees deducted from the nonprofit's net (donor-covered processing excluded, matching `<Fees>`) */
export function deducted_fee_cents(
  x: Pick<
    ISettledGrossInput,
    "fee_base" | "fee_fsa" | "fee_processing" | "fee_allowance"
  >
): number {
  return (
    to_units(x.fee_base ?? 0, 2) +
    to_units(x.fee_fsa ?? 0, 2) +
    ((x.fee_allowance ?? 0) > 0 ? 0 : to_units(x.fee_processing ?? 0, 2))
  );
}

/** settled gross USD before deducted fees (`base_net + deducted_fees`), computed in integer cents so `Amount (USD) - Fees = Net` reconciles to the cent */
export function settled_gross_usd(x: ISettledGrossInput): number | null {
  const base_net = x.settled_net ?? x.net;
  if (base_net == null) return null;
  // matches truncated displayed net and snapped half-up fee units
  const net_cents = Math.round(rd2num(base_net, 2) * 100);
  return (net_cents + deducted_fee_cents(x)) / 100;
}
