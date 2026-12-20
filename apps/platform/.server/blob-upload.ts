import { upload_limits, upload_signatures } from "@/constants/upload";
import { del_public, get_private, put_private, put_public } from "$/blob-store";
import { PRIVATE_REF } from "$/r2-store";

/** extensions per accepted type, the shape of `upload_limits.types` */
export type UploadTypes = Record<string, readonly string[]>;

/** the photo types: none of them a document, none of them script-bearing */
export const IMAGE_TYPES: UploadTypes = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

/** the document types: a pdf or a photo of one. no svg — it carries script */
export const DOC_TYPES: UploadTypes = {
  ...IMAGE_TYPES,
  "application/pdf": [".pdf"],
};

/** the image types the img editor posts */
export const PUBLIC_IMAGE_TYPES: UploadTypes = Object.fromEntries(
  Object.entries(upload_limits.types).filter(([t]) => t.startsWith("image/"))
);

/** Keep user uploads in a separate namespace from static assets. */
const PREFIX = "u/";

/** the caller names the file, so treat it as a name and not a path: no
 * traversal, no separators, no leading dot. */
export const basename = (raw: string): string =>
  raw.split(/[/\\]/).pop()!.replace(/^\.+/, "").slice(0, 200);

/** a browser that can't sniff a file posts it untyped, and the client sends
 * no content-type of its own — the dropzone accepted it by extension, so the
 * extension is what's left to go on. */
export const type_of = (
  file: Blob,
  name: string,
  types: UploadTypes = upload_limits.types
): string | undefined => {
  if (file.type) {
    return Object.hasOwn(types, file.type) ? file.type : undefined;
  }
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  return Object.entries(types).find(([, exts]) => exts.includes(ext))?.[0];
};

/** an svg root, after whatever prolog xml allows before it: processing
 * instructions, comments, doctype (with an internal subset). a linear scan —
 * a regex over repeated comments backtracks exponentially. */
const opens_svg = (text: string): boolean => {
  let i = 0;
  const skip_ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  /** index past `end`, or -1 when it never closes */
  const past = (end: string, from: number) => {
    const j = text.indexOf(end, from);
    return j < 0 ? -1 : j + end.length;
  };
  skip_ws();
  for (;;) {
    if (text.startsWith("<?", i)) i = past("?>", i + 2);
    else if (text.startsWith("<!--", i)) i = past("-->", i + 4);
    else if (text.startsWith("<!DOCTYPE", i)) {
      const close = text.indexOf(">", i);
      const subset = text.indexOf("[", i);
      const has_subset = subset >= 0 && (close < 0 || subset < close);
      const from = has_subset ? past("]", subset) : i;
      i = from < 0 ? -1 : past(">", from);
    } else break;
    if (i < 0) return false;
    skip_ws();
  }
  return text.startsWith("<svg", i) && /[\s/>]/.test(text[i + 4] ?? "");
};

/** what the bytes are, never what the caller says they are */
export const sniff = async (file: Blob): Promise<string | undefined> => {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const signed = Object.entries(upload_signatures).find(([, sig]) =>
    sig.every((b, i) => b === null || head[i] === b)
  );
  if (signed) return signed[0];
  // the decoder drops a leading BOM
  const text = new TextDecoder().decode(head);
  return opens_svg(text) ? "image/svg+xml" : undefined;
};

/** stores a checked file under `u/`; `type` is what `sniff` confirmed. the
 * backend (`blob-store`) picks its own unique name from the one given. */
export const store_upload = (name: string, file: Blob, type: string) =>
  put_public(`${PREFIX}${name}`, file, type);

/** where documents live in the private store, one folder per uploader so the
 * uploader can open their own file before any record points at it */
export const DOC_PREFIX = "docs/";

/** stores a checked document in the private store; `type` is what `sniff`
 * confirmed. its reference is not a public URL —
 * `read_doc` is how it is read. */
export const store_doc = (
  user_id: string,
  name: string,
  file: Blob,
  type: string
) => put_private(`${DOC_PREFIX}${user_id}/${name}`, file, type);

/** the folder of documents a nonprofit uploaded over the partner api. user ids
 * are uuids, so a `partner-npo-` name can never be a user's own folder */
const partner_doc_dir = (npo_id: number) =>
  `${DOC_PREFIX}partner-npo-${npo_id}/`;

/** a partner document's id: the stored file name, a uuid plus the store's
 * random suffix. nothing else is let near the key */
const PARTNER_DOC_ID =
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-[0-9a-f]{16}\.(jpg|jpeg|png|webp|pdf)$/;

/** stores a checked document for a nonprofit, named by a fresh uuid rather
 * than the caller's file name; answers its reference and its id */
export const store_partner_doc = async (
  npo_id: number,
  file: Blob,
  type: string
) => {
  const ext = DOC_TYPES[type]?.[0];
  if (!ext) throw new Error(`not a document type: ${type}`);
  const dir = partner_doc_dir(npo_id);
  const { url } = await put_private(
    `${dir}${crypto.randomUUID()}${ext}`,
    file,
    type
  );
  const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
  return { url, document_id: id };
};

/** the reference of a nonprofit's partner document, or undefined when the id
 * is not one we would have issued */
export const partner_doc_ref = (npo_id: number, document_id: string) =>
  PARTNER_DOC_ID.test(document_id)
    ? `${PRIVATE_REF}${partner_doc_dir(npo_id)}${document_id}`
    : undefined;

/** a document's bytes from the private store, or null when it is gone */
export const read_doc = (url: string) => get_private(url);

/** removes a stored upload nothing ended up pointing at */
export const discard_upload = (url: string) => del_public(url);
