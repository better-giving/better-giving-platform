export interface IMoney {
  /** already rounded */
  value: number;
  currency: string;
}

export interface IAmount extends IMoney {
  value_usd: number;
}

export interface IDonor {
  first_name: string;
  full_name: string;
  address?: string;
}

export interface IDonation {
  id: string;
  date: string; // pretty-utc
  amount: IAmount;
  to_name: string;
  program_name?: string;
  /** e.g. "wire transfer": set only when the gift was sent straight to our bank */
  bank_transfer?: string;
}
