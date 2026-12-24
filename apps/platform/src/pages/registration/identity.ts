import type { IRegNew, IRegStartFv } from "@/reg";
import { US_COUNTRY } from "@/reg/schema";

/** what an action returns instead of writing, when the identity belongs to a
 * listing that already has members behind it. */
export interface IDuplicate {
  duplicate: { name: string };
}

/** the flat form values as the variant a row is written from. `o_type`, the
 * identity column it implies and the hq country never travel apart — see
 * `reg_new`. a u.s. type's hq country is `US_COUNTRY`: `Progress.org` needs
 * it and step 2 doesn't ask. */
export const identity_payload = (fv: IRegStartFv, r_id: string): IRegNew => {
  switch (fv.o_type) {
    case "501c3":
      return {
        r_id,
        o_type: "501c3",
        o_ein: fv.o_ein,
        o_hq_country: US_COUNTRY,
      };
    case "us-npo-no-irs-letter":
      return {
        r_id,
        o_type: "us-npo-no-irs-letter",
        o_ein: fv.o_ein,
        o_hq_country: US_COUNTRY,
      };
    case "us-model-c":
      return { r_id, o_type: "us-model-c", o_hq_country: US_COUNTRY };
    case "other":
      return {
        r_id,
        o_type: "other",
        o_hq_country: fv.o_hq_country,
        o_registration_number: fv.o_registration_number,
      };
  }
};

/** the pair `npo_owned_by_regnum` matches an existing listing on. Creating an
 * application and changing its identity resolve it the same way, so the two
 * paths can never disagree about what counts as a duplicate. null for path b,
 * which has no number to match on. */
export const identity_regnum = (
  p: IRegNew
): [rn: string, country: string] | null => {
  switch (p.o_type) {
    case "501c3":
    case "us-npo-no-irs-letter":
      return [p.o_ein, US_COUNTRY];
    case "us-model-c":
      return null;
    case "other":
      return [p.o_registration_number, p.o_hq_country];
  }
};
