import type { LoaderFunction } from "react-router";
import { get_session, to_auth } from "#/.server/auth";
import { has_site_cookie } from "@/site-pages";
import { read_doc } from "$/blob-upload";
import { can_read_doc, doc_source } from "$/doc-access";
import { doc_holders, moved_copy } from "$/pg/queries/doc-holders";

/** shown in the browser; anything else a stored file turns out to be is only
 * ever downloaded */
const INLINE = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** a miss and a refusal look the same, so the route doesn't say which
 * documents exist */
const not_found = () => new Response("not found", { status: 404 });

/** opens an uploaded document: `?ref=` is what a record stores for it.
 * signed-out callers are sent to sign in and back; a signed-in caller who may
 * not see it, or a reference that names nothing, gets a 404. */
export const loader: LoaderFunction = async ({ request, url }) => {
  const { user } = await get_session(request);
  // a person signed in through a hosted site has no account: they open only
  // what their own nonprofit's banking applications hold, such as the
  // statement they filed. an account is judged as it always was
  let site_npo: number | null = null;
  if (!user && has_site_cookie(request)) {
    // loaded only here: no site cookie, no site code and no database
    const [{ db }, { read_site_session }] = await Promise.all([
      import("$/pg/db"),
      import("$/site-auth/session"),
    ]);
    site_npo = (await read_site_session(db, request))?.npo_id ?? null;
  }
  if (!user && site_npo === null) throw to_auth(url);

  const ref = url.searchParams.get("ref");
  const src = ref ? doc_source(ref) : undefined;
  if (!ref || !src) return not_found();
  if (user) {
    if (!(await can_read_doc(user, ref, src.path))) return not_found();
  } else if (!(await doc_holders(ref)).npo_ids.includes(site_npo as number)) {
    return not_found();
  }

  // Old public links are lookup keys only. Both copied private URLs and
  // new references name an object in the same private bucket.
  const target = src.source === "legacy" ? await moved_copy(ref) : ref;
  if (!target || doc_source(target)?.source !== "private") return not_found();
  const file = await read_doc(target).catch(() => null);
  if (!file) return not_found();
  const mime = file.blob.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const inline = INLINE.has(mime);
  return new Response(file.stream, {
    headers: {
      "content-type": inline ? mime : "application/octet-stream",
      "content-disposition": inline ? "inline" : "attachment",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      vary: "cookie",
    },
  });
};
