import type { IFundRow } from "$/pg/queries/fund";

export interface IFundMember {
  id: number;
  slug: string | undefined;
  name: string;
  logo: string | undefined;
  banner: string | undefined;
  fiscal_sponsored: boolean;
}
export interface IFund extends Omit<IFundRow, "members"> {
  members: IFundMember[];
  /** whether a gift pays the fiscal sponsorship fee on some funded member's share */
  fiscal_sponsored: boolean;
}
