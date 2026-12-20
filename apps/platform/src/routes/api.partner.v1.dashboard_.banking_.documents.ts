import { upload_limits } from "@/constants/upload";
import { resp } from "@/helpers/https";
import {
  basename,
  DOC_TYPES,
  sniff,
  store_partner_doc,
  type_of,
} from "$/blob-upload";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem, upload_refused } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.dashboard_.banking_.documents";

const MAX_MB = upload_limits.max_bytes / (1024 * 1024);
const WRONG_TYPE = "Upload a PDF, JPEG, PNG or WebP file.";
const TOO_LARGE = `The file is over ${MAX_MB} MB. Upload a smaller one.`;
const MISMATCH = "The file's content does not match its type.";

export const loader = partner_route(async () => problem("not_found"));

/** a bank statement for an application, checked as the page's upload is:
 * the document types, the size limit, and bytes that match the type. it is
 * kept privately in the nonprofit's own folder until an application names it */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;

    const filename = new URL(request.url).searchParams.get("filename");
    const name = filename ? basename(filename) : "";
    if (!name) {
      return problem("invalid_request", {
        errors: [{ path: "filename", message: "is not valid" }],
      });
    }

    // a declared size past the limit is refused before the body is read
    const declared = Number(request.headers.get("content-length"));
    if (declared > upload_limits.max_bytes) {
      return upload_refused(413, TOO_LARGE);
    }

    // a client that can't name the type sends octet-stream: the file name's
    // extension is then what's left to go on, as for an untyped browser upload
    const sent = request.headers.get("content-type")?.split(";")[0]?.trim();
    const typed = sent && sent !== "application/octet-stream" ? sent : "";
    const file = new Blob([await request.arrayBuffer()], { type: typed });

    const type = type_of(file, name, DOC_TYPES);
    if (!type) return upload_refused(415, WRONG_TYPE);
    if (file.size > upload_limits.max_bytes) {
      return upload_refused(413, TOO_LARGE);
    }
    if ((await sniff(file)) !== type) return upload_refused(415, MISMATCH);

    const { document_id } = await store_partner_doc(m.npo_id, file, type);
    return resp.json({ document_id }, 201, { "cache-control": "no-store" });
  }
);
