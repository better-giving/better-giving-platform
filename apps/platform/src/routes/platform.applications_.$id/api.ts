import { object, picklist, safeParse } from "valibot";
import { report_degraded_null, report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import type { IReg } from "@/reg";
import { EDITABLE, has_wire, is_wired, reg_id } from "@/reg/schema";
import type { IRegWire } from "@/reg/wire";
import type { V2RecipientAccount } from "@/wise";
import { wise } from "$/kit/wise";
import { db } from "$/pg/db";
import { reg_get, reg_update_from } from "$/pg/queries/registration";
import { reg_wire } from "$/pg/queries/registration-wire";
import type { Route } from "./+types/route";
import { is_approvable } from "./approvable";

export interface LoaderData {
  reg: IReg;
  wacc: V2RecipientAccount | null;
  /** wise was unreachable — distinct from an application carrying no account */
  wacc_unavailable: boolean;
  /** what the applicant confirmed for a manual wire; null until they do, and
   * for an application not set to one */
  wire: IRegWire | null;
  /** undecided, with a payout to read: sending a document and approving both
   * need it */
  approvable: boolean;
}

export const loader = ({ params }: Route.LoaderArgs) => review_get(params.id);

/** the review a reviewer reads, from a URL's `:id` */
export const review_get = async (raw_id: string): Promise<LoaderData> => {
  const p = safeParse(reg_id, raw_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;

  const reg = await reg_get(id);
  if (!reg) throw new Response("Registration not found", { status: 404 });

  // a wise outage must not take the page down with it: the page's other rows
  // come off our own row and are what a reviewer needs. approval does read the
  // account — `$verdict/npo-new.ts` feeds `longAccountSummary` into the banking
  // app — so where a bank is on file, Approve is gated on the account in
  // `loaded.tsx`; reject is not.
  // a manual wire doesn't use the account.
  const bank_id = is_wired(reg) ? null : reg.o_bank_id;
  const wacc = bank_id
    ? await wise.v2_account(+bank_id).catch(report_degraded_null)
    : null;

  return {
    reg,
    wacc,
    wacc_unavailable: !!bank_id && !wacc,
    wire: has_wire(reg) ? ((await reg_wire(id)) ?? null) : null,
    approvable: is_approvable(reg, wacc),
  };
};

const payout = object({ payout_method: picklist(["wise", "manual_wire"]) });

/** staff set how an application that can still be edited is paid. nothing else
 * on it changes, so setting it back finds the bank account, or the confirmed
 * wire details, it had */
export const action = async ({ request, params }: Route.ActionArgs) => {
  const p = safeParse(reg_id, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const b = safeParse(payout, await request.json().catch(() => undefined));
  if (b.issues) throw resp.status(400, b.issues[0].message);

  let row: Awaited<ReturnType<typeof reg_update_from>>["row"];
  try {
    const res = await reg_update_from(db, p.output, EDITABLE, b.output);
    if (res.won) return null;
    row = res.row;
  } catch (err) {
    report_error(err, { reg_id: p.output, during: "set payout method" });
    return resp.fail(500, "That didn't work. Try again later.");
  }
  if (!row) return resp.fail(404, "Registration not found.");
  return resp.fail(
    409,
    row.status === "03"
      ? "This application has already been approved. Reload the page."
      : "The applicant has submitted this application. Reload the page."
  );
};
