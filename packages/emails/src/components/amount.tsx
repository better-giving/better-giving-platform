import { approx_usd, format_value } from "../helpers";
import type { IAmount, IMoney } from "../types";
import { Chip } from "./chip";
import { Note } from "./note";

/** a number and its currency; a chip stays on its number's line */
export function Money(m: IMoney) {
  if (m.currency === "USD") return <>{format_value(m)} USD</>;
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      {format_value(m)} <Chip>{m.currency}</Chip>
    </span>
  );
}

/** `Money` in a sentence: its short line height keeps the chip from pushing
 * the lines apart */
export function InlineMoney(m: IMoney) {
  if (m.currency === "USD") return <Money {...m} />;
  return (
    <span style={{ lineHeight: "16px" }}>
      <Money {...m} />
    </span>
  );
}

/** an amount in a row of its own, a non-usd one with its worth in dollars
 * under it */
export function Amount(a: IAmount) {
  return (
    <>
      <Money value={a.value} currency={a.currency} />
      {a.currency !== "USD" && <Note>{approx_usd(a)}</Note>}
    </>
  );
}

/** an amount in a sentence, a non-usd one with its worth in dollars after it */
export function InlineAmount(a: IAmount) {
  return (
    <>
      <InlineMoney value={a.value} currency={a.currency} />
      {a.currency !== "USD" && ` (${approx_usd(a)})`}
    </>
  );
}
