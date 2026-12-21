import crypto from "node:crypto";
import { owns_ref } from "$/blob-store";
import { DOC_PREFIX } from "./blob-upload";
import origins from "./legacy-doc-origins.json";
import { doc_holders, is_npo_member } from "./pg/queries/doc-holders";

/** where a stored document reference points */
export type DocSource = "private" | "legacy";

/** Private references name bucket keys. Public links require a saved alias.
 * Historical origins only identify saved records. They are never fetched or
 * used for new uploads. Reads always use the worker's own bucket. */
export const doc_source = (
  ref: string
): { source: DocSource; path: string } | undefined => {
  let u: URL;
  let path: string;
  try {
    u = new URL(ref);
    path = decodeURIComponent(u.pathname.replace(/^\//, ""));
  } catch {
    return undefined;
  }
  const own = owns_ref(u);
  if (!own && u.protocol !== "https:") return undefined;
  if (u.username || u.password || u.port) return undefined;
  // records hold the bare url, and holders are matched on the exact string: a
  // query or fragment would pass the folder check below with no holder found
  if (u.search || u.hash) return undefined;
  // an encoded dot segment decodes past the url parser's own normalising
  if (path.split("/").some((s) => s === "." || s === "..")) return undefined;
  // Match the original stores exactly without publishing their addresses.
  // Each entry is the SHA-256 hex digest of URL.origin, with no trailing slash.
  const digest = own
    ? ""
    : crypto.createHash("sha256").update(u.origin).digest("hex");
  if (own || origins.private.includes(digest)) {
    return path.startsWith(DOC_PREFIX)
      ? { source: "private", path }
      : undefined;
  }
  if (origins.public.includes(digest)) {
    return { source: "legacy", path };
  }
  return undefined;
};

interface IViewer {
  id: string;
  email: string;
  role?: string | null;
}

/** whether the viewer may open the document `ref` names:
 * - Better Giving staff (`role: "admin"`), for any document a record holds
 * - the registrant, for the documents on their own registration
 * - a nonprofit's own admins, for its banking applications' statements
 * - the uploader, for a private document nothing holds yet (their own folder)
 */
export async function can_read_doc(
  viewer: IViewer,
  ref: string,
  path: string
): Promise<boolean> {
  const h = await doc_holders(ref);
  const held = h.reg_owners.length > 0 || h.npo_ids.length > 0;
  if (viewer.role === "admin" && held) return true;
  if (h.reg_owners.includes(viewer.email)) return true;
  if (await is_npo_member(viewer.id, h.npo_ids)) return true;
  // only until a record holds it: after that, who may open it is the record's
  // call, and an uploader no longer on the nonprofit is not on it
  return (
    !held && owns_ref(new URL(ref)) && path.startsWith(own_folder(viewer.id))
  );
}

/** where a user's own uploads land: `store_doc` files them by uploader */
const own_folder = (user_id: string) => `${DOC_PREFIX}${user_id}/`;

/** whether `writer_id` may put `next` in a document field now holding
 * `stored`: the value already there (which keeps a url from before documents
 * went private), or a private document the writer uploaded. a record naming
 * anyone else's upload would make the writer its holder, and `/api/docs` would
 * serve it to them. */
export const may_store_doc = (
  writer_id: string,
  next: string,
  stored: string | null | undefined
): boolean => {
  if (next === stored) return true;
  const src = doc_source(next);
  return (
    src?.source === "private" &&
    owns_ref(new URL(next)) &&
    src.path.startsWith(own_folder(writer_id))
  );
};

/** the registration fields that hold an uploaded document. the government
 * ids inside `o_responsible_individuals` are documents too (`reg_id_docs`) */
export const REG_DOC_FIELDS = [
  "r_proof_of_identity",
  "o_proof_of_reg",
  "o_bank_statement",
  "o_articles_of_incorporation",
  "o_good_standing_cert",
  "o_ein_letter",
  "o_budget_doc",
] as const;

/** the government ids a registration's responsible individuals carry */
export const reg_id_docs = (
  people: { id_doc: string }[] | null | undefined
): string[] => (people ?? []).map((p) => p.id_doc);

/** what a writer is told when a document url fails `may_store_doc`. only a
 * hand-made request, or a page left open from before documents went private,
 * posts one. */
export const FOREIGN_DOC = "Upload the document again, then save.";
