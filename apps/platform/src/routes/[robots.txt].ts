import type { LoaderFunction } from "react-router";
import { robots_noindex } from "$/security-headers";

export const loader: LoaderFunction = async ({ url }) => {
  const base_url = url.origin;
  const lines = [
    "# https://www.robotstxt.org/robotstxt.html",
    "User-agent: *",
    "Allow: /",
    "",
    "# Security exclusions",
    "Disallow: /admin/",
    "Disallow: /dashboard/",
    "Disallow: /platform/",
    "Disallow: /api/",
  ];

  // Keep crawling open so search engines see X-Robots-Tag: noindex, nofollow
  // on already-indexed URLs, while stopping discovery via the sitemap.
  if (!robots_noindex()) {
    lines.push("", `Sitemap: ${base_url}/sitemap.xml`);
  }

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "content-type": "text/plain",
      "cache-control": "public, max-age=86400",
    },
  });
};
