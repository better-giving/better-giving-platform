import type { LoaderFunction } from "react-router";
import { resource_file, resource_for_file } from "./_app.resources/data";

/**
 * the ten resource downloads are public but their CDN responses carry no
 * cross-origin header, so a browser fetch from this origin is refused. the hub
 * asks this same-origin route for the bytes instead: it takes only a catalogue
 * file name, and reads only that resource's own url.
 */
export const resource_download = async (file: string | undefined) => {
  const resource = file ? resource_for_file(file) : undefined;
  if (!resource) return new Response("unknown resource", { status: 404 });

  const upstream = await fetch(resource.url, {
    redirect: "manual",
    credentials: "omit",
  }).catch(() => null);
  const type = upstream?.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (!upstream?.ok || !upstream.body || type !== "application/pdf") {
    await upstream?.body?.cancel();
    return new Response("resource unavailable", { status: 502 });
  }

  return new Response(upstream.body, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${resource_file(resource)}"`,
      "x-content-type-options": "nosniff",
    },
  });
};

export const loader: LoaderFunction = ({ params }) =>
  resource_download(params.file);
