import type { IFsaSigner } from "@/reg";
import { anvil } from "../../../../.server/kit/anvil";
import { etch_eids } from "./etch-eids";

export interface FsaSigning {
  url: string;
  /** what `/api/anvil-doc/$eid` recognises the signed agreement by */
  doc_eid: string;
}

export const gen_fsa_signing_url = async (
  reg_id: string,
  signer: IFsaSigner,
  redirect_url: string,
  template_eid: string
): Promise<FsaSigning> => {
  const eids = await etch_eids(reg_id, signer, redirect_url, template_eid);
  const etch = await anvil.generateEtchSignUrl({
    variables: { signerEid: eids.signer, clientUserId: reg_id },
  });

  if (!etch.url) throw `Etch URL not generated for signer ${reg_id}`;
  return { url: etch.url, doc_eid: eids.doc_group };
};
