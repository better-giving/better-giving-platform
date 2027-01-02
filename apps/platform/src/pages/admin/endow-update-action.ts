import { eq } from "drizzle-orm";
import { type ActionFunction, data, redirect } from "react-router";
import { safeParse } from "valibot";
import { admin_ctx, user_ctx } from "#/.server/auth";
import { dataWithSuccess } from "#/.server/toast";
import { emails } from "@/constants/common";
import { npo_update } from "@/npo/schema";
import { db } from "$/pg/db";
import { is_unique_violation } from "$/pg/errors";
import { from_target } from "$/pg/queries/fmt";
import {
  npo_slug_taken,
  npo_update as npo_update_db,
  slug_change_refused,
} from "$/pg/queries/npo";
import { npos } from "$/pg/schema/npo";

type Next = { success: string } | { redirect: string };

export const endowUpdate =
  (next: Next): ActionFunction =>
  async (args) => {
    const id = args.context.get(admin_ctx);
    const done = () =>
      "success" in next
        ? dataWithSuccess({ ok: true }, next.success)
        : redirect(next.redirect);

    const raw: unknown = await args.request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return data(
        { ok: false, error: "Unable to save changes. Reload and try again." },
        { status: 400 }
      );
    }
    const update: Record<string, unknown> = { ...raw };
    // a repeated stored slug is not a new assignment, so a value that now
    // fails `segment` still lets the other columns through
    if (typeof update.slug === "string") {
      const [row] = await db
        .select({ slug: npos.slug })
        .from(npos)
        .where(eq(npos.id, id));
      if (row?.slug && update.slug === row.slug) delete update.slug;
    }
    const p = safeParse(npo_update, update);
    if (!p.success) {
      return data({ ok: false, error: p.issues[0].message }, { status: 400 });
    }
    const { target, ...rest } = p.output;
    if (target === undefined && Object.keys(rest).length === 0) {
      return done();
    }

    // the npo's own slug, spelled as stored, is already dropped above
    if (rest.slug && (await npo_slug_taken(rest.slug))) {
      return data(
        { ok: false, error: `Slug ${rest.slug} is already taken` },
        { status: 400 }
      );
    }

    let actor: string | undefined;
    try {
      actor = args.context.get(user_ctx)?.email;
    } catch {
      // unit tests that omit user_ctx from a stubbed context
    }

    // transport is json, so an absent key is a form that does not manage the
    // goal — never a clear. clearing sends target "0" (goal-selector's
    // to_target), which still writes.
    try {
      await npo_update_db(
        db,
        id,
        {
          ...rest,
          ...(target !== undefined && from_target(target)),
        },
        { actor, source: "admin:endow-update" }
      );
    } catch (err) {
      if (err instanceof Error && err.message === slug_change_refused) {
        return data({ ok: false, error: err.message }, { status: 400 });
      }
      if (
        rest.slug &&
        (is_unique_violation(err, "npos_slug_unique") ||
          is_unique_violation(err, "npos_slug_lower_idx"))
      ) {
        return data(
          { ok: false, error: `Slug ${rest.slug} is already taken` },
          { status: 400 }
        );
      }
      if (
        rest.registration_number &&
        is_unique_violation(err, "npos_registration_number_unique")
      ) {
        return data(
          {
            ok: false,
            error: `Another organization already uses this number. If it's yours, email ${emails.hi}.`,
          },
          { status: 400 }
        );
      }
      throw err;
    }

    return done();
  };
