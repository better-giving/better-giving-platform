import { format } from "date-fns";
import type { IFsaSigner } from "@/reg";
import { anvil as anvil_env } from "$/env";
import { anvil } from "$/kit/anvil";
import { is_2026_fsa_template } from "./template";

interface Eids {
  packet: string;
  signer: string;
  /** the document group the signed pdf is downloaded by. taken here rather
   * than off the etch-complete webhook: that webhook and anvil's redirect to
   * the success page race, and `/api/anvil-doc/$eid` recognises an agreement
   * only from what we stored. */
  doc_group: string;
}

export const etch_eids = async (
  reg_id: string,
  signer: IFsaSigner,
  redirect_url: string,
  /** `fsa_template_eid`: the fill follows that template's fields */
  template_eid: string
) => {
  const FILE_ALIAS = "ap-agreement";
  const signer_data = {
    id: reg_id,
    name: `${signer.first_name} ${signer.last_name}`,
    email: signer.email,
    signerType: "embedded",
    enableEmails: ["etchComplete"],
    redirectURL: redirect_url,
    fields: [
      {
        fileId: FILE_ALIAS,
        fieldId: "grantee",
      },
    ],
  };
  const file_data = {
    id: FILE_ALIAS,
    castEid: template_eid,
    title: "Better Giving Fiscal Sponsorship And Grant Agreement",
    filename: "better-giving-fs-ga.pdf",
    fontSize: 10,
    textColor: "#333333",
  };

  const fill_data = fsa_fill(
    signer,
    is_2026_fsa_template(template_eid),
    new Date()
  );

  const res = await anvil.createEtchPacket({
    variables: {
      isDraft: false,
      isTest: anvil_env.test_mode,
      files: [file_data],
      signers: [signer_data],
      data: {
        payloads: {
          [FILE_ALIAS]: {
            data: fill_data,
          },
        },
      },
    },
  });

  if (res.errors && res.errors.length > 0) {
    throw new Error("Failed to create etch packet");
  }

  return {
    packet: res.data?.data.createEtchPacket.eid,
    signer: res.data?.data.createEtchPacket.documentGroup.signers[0].eid,
    doc_group: res.data?.data.createEtchPacket.documentGroup.eid,
  } satisfies Eids;
};

/** the agreement's fill fields. the 2026 template takes attachment a field by
 * field and has no `orgHq` or `projectDescription`; the 2024 template takes
 * attachment a as one `projectDescription`. */
export const fsa_fill = (signer: IFsaSigner, is_2026: boolean, now: Date) => {
  const a = signer.agreement;
  const common = {
    dateDay: format(now, "d"), //day of month
    dateMonth: format(now, "LLLL"), // month name
    dateYear: format(now, "y"), //calendar year
    dateFull: format(now, "PP"), //e.g. Apr 29, 1453
    orgName: a.legal_name,
    orgLegalEntity: a.entity_type,
    granteeTitle: signer.role,
    granteeName: {
      firstName: signer.first_name,
      mi: "",
      lastName: signer.last_name,
    },
  };
  if (!is_2026) {
    return {
      ...common,
      orgHq: signer.org_hq_country,
      projectDescription: a.project_description,
    };
  }
  return {
    ...common,
    orgJurisdiction: a.jurisdiction,
    orgRegistrationNumber: a.registration_number,
    projectName: a.project_name,
    projectPurpose: a.project_purpose,
    projectActivities: a.project_activities,
    projectLocations: a.project_locations,
    projectBudgetSummary: a.project_budget_summary,
    projectResponsibleIndividuals: a.project_individuals,
    projectPublicResults: a.project_public_results,
  };
};
