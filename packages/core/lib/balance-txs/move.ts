import * as v from "valibot";
import { amount_num, decimal_str } from "../schemas/amount";

/** the output is a plain decimal string */
const amount = v.lazy((x) => {
  if (!x) return v.pipe(v.string(), v.nonEmpty("Please enter an amount"));
  return v.pipe(
    amount_num(),
    v.gtValue(0, "amount must be greater than 0"),
    v.transform(decimal_str)
  );
});

/** where a transfer or a withdrawal takes money from: savings or investments */
export const sources = ["liq", "lock"] as const;
const source = v.picklist(sources, "Please select source");

const bals = v.object({
  liq: v.number(),
  lock: v.number(),
});
export interface Bals extends v.InferOutput<typeof bals> {}

export type Source = v.InferOutput<typeof source>;

const schema_raw = v.object({
  amount,
  source,
  /** internal  */
  bals,
});
export const schema = v.pipe(
  schema_raw,
  v.forward(
    v.partialCheck(
      [["amount"], ["bals"], ["source"]],
      ({ amount, bals, source }) => {
        const bal = bals[source];
        return +amount <= bal;
      },
      "amount exceeds balance"
    ),
    ["amount"]
  )
);

export interface Schema extends v.InferOutput<typeof schema> {}
export interface SubmitFV extends Omit<Schema, "bals"> {}
