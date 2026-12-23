import type { Bals, Source, SubmitFV } from "@/balance-txs/move";

export {
  type Schema,
  type Source,
  type SubmitFV,
  schema,
  sources,
} from "@/balance-txs/move";

export interface Props {
  /** preset */
  from?: Source;
  bals: Bals;
  onSubmit: (fv: SubmitFV) => void;
  is_submitting?: boolean;
  /** the server's refusal of the last submit — shown on the amount field */
  error?: string;
}
