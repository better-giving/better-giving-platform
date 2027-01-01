import { eq, inArray, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { db } from "../db";
import { banking_apps } from "../schema/banking";
import { doc_url_aliases } from "../schema/doc-alias";
import {
  registration_wire_details,
  registrations,
} from "../schema/registration";
import { user_reaches_any } from "./npo-access";

/** who holds an uploaded document: the owners of the registrations that name
 * it, and the nonprofits whose banking applications do. both empty means no
 * record points at it. a url a record held before its document moved names
 * whoever holds the copy now. */
export interface IDocHolders {
  /** `registrations.r_id` of each registration naming the document */
  reg_owners: string[];
  /** `npo_id` of each banking application naming it */
  npo_ids: number[];
}

export async function doc_holders(ref: string): Promise<IDocHolders> {
  const holds = (col: PgColumn) =>
    or(
      eq(col, ref),
      inArray(
        col,
        db
          .select({ url: doc_url_aliases.new_url })
          .from(doc_url_aliases)
          .where(eq(doc_url_aliases.old_url, ref))
      )
    );
  const [regs, wires, apps] = await Promise.all([
    db
      .select({ r_id: registrations.r_id })
      .from(registrations)
      .where(
        or(
          holds(registrations.r_proof_of_identity),
          holds(registrations.o_proof_of_reg),
          holds(registrations.o_bank_statement),
          holds(registrations.o_articles_of_incorporation),
          holds(registrations.o_good_standing_cert),
          holds(registrations.o_ein_letter),
          holds(registrations.o_budget_doc),
          // a responsible individual's government id, matched as stored
          sql`${registrations.o_responsible_individuals} @> ${JSON.stringify([{ id_doc: ref }])}::jsonb`
        )
      ),
    db
      .select({ r_id: registrations.r_id })
      .from(registration_wire_details)
      .innerJoin(
        registrations,
        eq(registrations.id, registration_wire_details.registration_id)
      )
      .where(holds(registration_wire_details.statement_url)),
    db
      .select({ npo_id: banking_apps.npo_id })
      .from(banking_apps)
      .where(holds(banking_apps.bank_statement_url)),
  ]);
  return {
    reg_owners: [...regs, ...wires].map((r) => r.r_id),
    npo_ids: apps.map((a) => a.npo_id),
  };
}

/** the private copy the job made of an older stored url, if it did */
export async function moved_copy(ref: string): Promise<string | undefined> {
  const [row] = await db
    .select({ url: doc_url_aliases.new_url })
    .from(doc_url_aliases)
    .where(eq(doc_url_aliases.old_url, ref))
    .limit(1);
  return row?.url;
}

/** whether the user is an admin of any of the nonprofits */
export async function is_npo_member(
  user_id: string,
  npo_ids: number[]
): Promise<boolean> {
  if (npo_ids.length === 0) return false;
  return user_reaches_any(db, user_id, npo_ids);
}
