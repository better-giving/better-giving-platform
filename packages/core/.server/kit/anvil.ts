import Anvil from "@anvilco/anvil";
import { anvil as anvil_env } from "../env";

export const anvil = new Anvil({
  apiKey: anvil_env.api_key,
});

/**
 * a signed document group as a zip.
 *
 * not `anvil.downloadDocuments`: anvil compresses the zip in transit, and the
 * sdk reads response headers from node's `rawHeaders`, which workers leave
 * empty. it never sees the encoding and hands back the compressed bytes, which
 * don't open as a zip. the platform's own fetch decodes them.
 */
export const download_documents = (eid: string): Promise<Response> =>
  fetch(
    `https://app.useanvil.com/api/document-group/${encodeURIComponent(eid)}.zip`,
    { headers: { authorization: `Basic ${btoa(`${anvil_env.api_key}:`)}` } }
  );
