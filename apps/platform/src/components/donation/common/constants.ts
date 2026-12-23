import type { ITickerFv, ITokenFv } from "../types";

export {
  all_method_ids,
  freqs_default,
  freqs_shown,
  usd_option,
} from "@/donations/form-terms";

export const init_token_option: ITokenFv = {
  precision: 6,
  min: 0,
  code: "",
  name: "",
  symbol: "",
  id: "",
  amount: "",
  network: "",
  cg_id: "",
  color: "",
  logo: "",
  // no price known — the amount field shows no usd preview
  usdpu: 0,
};

export const init_ticker_option: ITickerFv = {
  symbol: "",
  amount: "",
  name: "",
  min: 0,
  usdpu: 0,
};
