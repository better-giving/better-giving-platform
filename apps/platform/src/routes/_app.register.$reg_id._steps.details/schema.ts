import type { FileSpec } from "@better-giving/ui";
import { fileOutput } from "@better-giving/ui/helpers";
import * as v from "valibot";
import { MAX_BUDGET_USD, responsible_individual } from "@/reg/schema";

export const file_spec: FileSpec = {
  mbLimit: 4,
  mimeTypes: ["image/jpeg", "image/png", "application/pdf", "image/webp"],
};

export const document_hint = `PDF, JPG, PNG or WEBP, up to ${file_spec.mbLimit} MB.`;

export const MAX_PEOPLE = 10;

/** path a: the state it is incorporated in and three documents */
export const documents_fv = v.object({
  o_incorporation_state: v.pipe(v.string("required"), v.nonEmpty("required")),
  o_articles_of_incorporation: fileOutput({ required: true }),
  o_good_standing_cert: fileOutput({ required: true }),
  o_ein_letter: fileOutput({ required: true }),
});
export interface IDocumentsFv extends v.InferOutput<typeof documents_fv> {}

export const budget_modes = ["upload", "summary"] as const;
export type TBudgetMode = (typeof budget_modes)[number];
export const payout_holders = ["grantee", "person"] as const;
export type TPayoutHolder = (typeof payout_holders)[number];

export const person_fv = v.object({
  ...responsible_individual.entries,
  id_doc: fileOutput({ required: true }),
});
export interface IPersonFv extends v.InferOutput<typeof person_fv> {}

/** whole u.s. dollars as typed: digits, with or without thousands commas */
export const dollars = (x: string) => {
  const s = x.trim();
  return /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)
    ? Number(s.replaceAll(",", ""))
    : Number.NaN;
};

/** path b: who runs the project, its w-9, budget, and whose name the payout
 * account is in. null defers the w-9 until staff release, or until the next
 * release when an answer on a released project has changed. */
export const project_fv = v.pipe(
  v.object({
    people: v.pipe(
      v.array(person_fv),
      v.minLength(1, "Add at least one person."),
      v.maxLength(MAX_PEOPLE, `Add at most ${MAX_PEOPLE} people.`)
    ),
    w9_signed: v.nullable(
      v.pipe(
        v.boolean(),
        v.check((x) => x, "required")
      )
    ),
    budget_mode: v.picklist(budget_modes, "required"),
    budget_doc: fileOutput(),
    budget_amount: v.string(),
    budget_costs: v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(
        4000,
        ({ requirement }) => `can't be more than ${requirement} chars`
      )
    ),
    payout: v.picklist(payout_holders, "required"),
    payout_person: v.string(),
  }),
  v.forward(
    v.partialCheck(
      [["budget_mode"], ["budget_doc"]],
      (i) => i.budget_mode !== "upload" || !!i.budget_doc,
      "required"
    ),
    ["budget_doc"]
  ),
  v.forward(
    v.partialCheck(
      [["budget_mode"], ["budget_amount"]],
      (i) => {
        if (i.budget_mode !== "summary") return true;
        const amount = dollars(i.budget_amount);
        return amount >= 1 && amount <= MAX_BUDGET_USD;
      },
      `whole dollars from 1 to ${MAX_BUDGET_USD.toLocaleString("en-US")}`
    ),
    ["budget_amount"]
  ),
  v.forward(
    v.partialCheck(
      [["payout"], ["payout_person"], ["people"]],
      (i) =>
        i.payout !== "person" ||
        i.people.some((p) => p.name === i.payout_person),
      "required"
    ),
    ["payout_person"]
  )
);
export interface IProjectFv extends v.InferOutput<typeof project_fv> {}
