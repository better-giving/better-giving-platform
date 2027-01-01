import { and, eq, exists, inArray, isNull } from "drizzle-orm";
import { EDITABLE } from "@/reg/schema";
import type { IRegWire, IWireDetails } from "@/reg/wire";
import { db } from "../db";
import {
  registration_wire_details as details,
  registrations,
} from "../schema/registration";
import type { DbOrTx } from "./helpers";
import { reg_update_from, type TRegAttrs } from "./registration";

/** the bank statement an applicant gave for a manual wire, and what was read
 * and confirmed from it */
export async function reg_wire(
  id: string,
  conn: DbOrTx = db
): Promise<IRegWire | undefined> {
  const [row] = await conn
    .select({
      statement_url: details.statement_url,
      read: details.read,
      read_at: details.read_at,
      name_sent: details.name_sent,
      name_matches: details.name_matches,
      confirmed: details.confirmed,
    })
    .from(details)
    .where(eq(details.registration_id, id));
  return row;
}

/** an applicant's write on the row, only while staff have it set to manual
 * wire and it can be edited. it takes the row's lock, so what follows in the
 * transaction can't meet staff switching it back */
const claim = (tx: DbOrTx, id: string, attrs: TRegAttrs) =>
  reg_update_from(
    tx,
    id,
    EDITABLE,
    { ...attrs, status: "01" },
    eq(registrations.payout_method, "manual_wire")
  );

/** puts a new statement in place of any earlier one, with nothing read or
 * confirmed from it. false when the row no longer takes one */
export const reg_wire_start = (id: string, statement_url: string) =>
  db.transaction(async (tx) => {
    const { won } = await claim(tx, id, { wire_confirmed_at: null });
    if (!won) return false;
    const fresh = {
      statement_url,
      read: null,
      read_at: null,
      name_sent: null,
      name_matches: null,
      confirmed: null,
      updated_at: new Date().toISOString(),
    };
    await tx
      .insert(details)
      .values({ registration_id: id, ...fresh })
      .onConflictDoUpdate({ target: details.registration_id, set: fresh });
    return true;
  });

/** what a reading ended with. a statement replaced, removed, read in the
 * meantime, or belonging to a registration no longer editable as manual wire
 * keeps what it has */
export const reg_wire_read = (
  id: string,
  statement_url: string,
  result: Pick<IRegWire, "read" | "name_sent" | "name_matches">
) => {
  const now = new Date().toISOString();
  return db
    .update(details)
    .set({ ...result, read_at: now, updated_at: now })
    .where(
      and(
        eq(details.registration_id, id),
        eq(details.statement_url, statement_url),
        isNull(details.read_at),
        exists(
          db
            .select({ id: registrations.id })
            .from(registrations)
            .where(
              and(
                eq(registrations.id, id),
                eq(registrations.payout_method, "manual_wire"),
                inArray(registrations.status, [...EDITABLE])
              )
            )
        )
      )
    );
};

/** takes the statement back. false when the row no longer takes one */
export const reg_wire_remove = (id: string) =>
  db.transaction(async (tx) => {
    const { won } = await claim(tx, id, { wire_confirmed_at: null });
    if (won) await tx.delete(details).where(eq(details.registration_id, id));
    return won;
  });

class Superseded extends Error {}

/** files what the applicant confirmed for this statement. null when the row no
 * longer takes it, or holds another statement by now */
export const reg_wire_confirm = (
  id: string,
  statement_url: string,
  confirmed: IWireDetails
) =>
  db
    .transaction(async (tx) => {
      const now = new Date().toISOString();
      const { won, row } = await claim(tx, id, { wire_confirmed_at: now });
      if (!won) return null;
      const [saved] = await tx
        .update(details)
        .set({ confirmed, updated_at: now })
        .where(
          and(
            eq(details.registration_id, id),
            eq(details.statement_url, statement_url)
          )
        )
        .returning({ id: details.registration_id });
      if (!saved) throw new Superseded();
      return row;
    })
    .catch((err) => {
      if (err instanceof Superseded) return null;
      throw err;
    });
