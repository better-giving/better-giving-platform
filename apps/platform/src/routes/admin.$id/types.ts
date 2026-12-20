import type { AuthUser } from "#/types/auth";
import type { INpo } from "$/pg/queries/npo";

export interface LoaderData {
  id: number;
  user: AuthUser;
  rail: boolean;
  account: { name: string; email: string };
  endow: Pick<INpo, "logo" | "name" | "allocation" | "payout_minimum">;
}
