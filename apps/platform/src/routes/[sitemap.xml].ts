import type { LoaderFunction } from "react-router";
import { post_path } from "#/api/get/posts";
import { sanity } from "#/api/sanity";
import { compare_generated, compare_pages } from "#/content/compare/data";
import { robots_noindex } from "$/security-headers";

interface SitemapUrl {
  url: string;
  changeFrequency:
    | "always"
    | "hourly"
    | "daily"
    | "weekly"
    | "monthly"
    | "yearly"
    | "never";
  priority: number;
}

// mirrors the post client/config used by _app.blog(_.$slug) routes.
const POSTS_Q = `*[_type=="post" && defined(slug.current)]{
  "slug": slug.current, _updatedAt
} | order(_updatedAt desc)`;

// static urls
const staticUrls: SitemapUrl[] = [
  { url: "/", changeFrequency: "daily", priority: 1.0 },
  { url: "/product", changeFrequency: "weekly", priority: 0.8 },
  { url: "/donation-forms", changeFrequency: "weekly", priority: 0.8 },
  { url: "/fund-management", changeFrequency: "weekly", priority: 0.8 },
  { url: "/fiscal-sponsorship", changeFrequency: "weekly", priority: 0.8 },
  { url: "/open-source", changeFrequency: "weekly", priority: 0.7 },
  { url: "/pricing", changeFrequency: "weekly", priority: 0.7 },
  { url: "/ai-assistants", changeFrequency: "monthly", priority: 0.7 },
  { url: "/donor", changeFrequency: "weekly", priority: 0.8 },
  { url: "/donation-calculator", changeFrequency: "monthly", priority: 0.7 },
  { url: "/giving-tuesday", changeFrequency: "monthly", priority: 0.6 },
  { url: "/about-us", changeFrequency: "monthly", priority: 0.7 },
  { url: "/resources", changeFrequency: "monthly", priority: 0.6 },
  {
    url: "/ethical-fundraising-platform-checklist",
    changeFrequency: "monthly",
    priority: 0.6,
  },
  { url: "/blog", changeFrequency: "daily", priority: 0.8 },
  { url: "/marketplace", changeFrequency: "daily", priority: 0.9 },
  { url: "/campaigns", changeFrequency: "daily", priority: 0.9 },
  { url: "/wp-plugin", changeFrequency: "monthly", priority: 0.6 },
  { url: "/privacy-policy", changeFrequency: "monthly", priority: 0.4 },
  { url: "/security-policy", changeFrequency: "monthly", priority: 0.4 },
  { url: "/terms-of-use", changeFrequency: "monthly", priority: 0.4 },
  { url: "/terms-of-use-npo", changeFrequency: "monthly", priority: 0.4 },
];

export const loader: LoaderFunction = async ({ url }) => {
  if (robots_noindex()) {
    return new Response(null, {
      status: 404,
      headers: {
        "cache-control": "public, max-age=3600",
      },
    });
  }

  const base_url = url.origin;

  // static pages have no per-page mtime; request time is a valid ISO lastmod
  // and refreshes each crawl of the cached (max-age=3600) doc.
  const now = new Date().toISOString();

  let posts: { slug: string; _updatedAt: string }[] = [];
  try {
    posts = await sanity.fetch<{ slug: string; _updatedAt: string }[]>(POSTS_Q);
  } catch {
    // sanity outage must not break the whole sitemap; emit static urls only.
    posts = [];
  }

  const staticEntries = staticUrls
    .map(
      (url) => `  <url>
    <loc>${base_url}${url.url}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${url.changeFrequency}</changefreq>
    <priority>${url.priority}</priority>
  </url>`
    )
    .join("\n");

  // the honest lastmod is a comparison's last_verified and the index's
  // generated date; data.ts rejects a non-kebab slug, so no encoding needed
  const compare_entries = [
    { path: "/compare", lastmod: compare_generated, priority: 0.7 },
    ...compare_pages.map((p) => ({
      path: `/compare/${p.slug}`,
      lastmod: p.last_verified,
      priority: 0.6,
    })),
  ]
    .map(
      (e) => `  <url>
    <loc>${base_url}${e.path}</loc>
    <lastmod>${e.lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>${e.priority}</priority>
  </url>`
    )
    .join("\n");

  // post_path's encoded segment leaves no `&`/`<`/`>` to break the xml
  const postEntries = posts
    .flatMap((p) => {
      const path = post_path(p.slug);
      if (!path) {
        console.error("sitemap: skipped a post slug no url can carry", p.slug);
        return [];
      }
      return `  <url>
    <loc>${base_url}${path}</loc>
    <lastmod>${p._updatedAt}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`;
    })
    .join("\n");

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[staticEntries, compare_entries, postEntries].filter(Boolean).join("\n")}
</urlset>`;

  return new Response(sitemap.trim(), {
    status: 200,
    headers: {
      "content-type": "application/xml",
      "cache-control": "public, max-age=3600",
    },
  });
};
