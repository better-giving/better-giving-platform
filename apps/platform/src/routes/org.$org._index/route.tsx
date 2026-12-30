import type { ComponentType } from "react";
import { href } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
import flying_character from "#/assets/images/flying-character.webp";
import { Article } from "#/components/org-page/layouts/article";
import { Cover } from "#/components/org-page/layouts/cover";
import { Hub } from "#/components/org-page/layouts/hub";
import { Intro } from "#/components/org-page/layouts/intro";
import type { IOrgLayout } from "#/components/org-page/layouts/types";
import { richtext_styles } from "#/components/rich-text";
import { to_excerpt } from "#/components/rich-text/helpers";
import { metas } from "#/helpers/seo";
import { app_name, base_url } from "@/constants/env";
import {
  normalize_layout,
  type TOrgLayout,
  threshold_layout,
} from "@/org-shape";
import { agents_link, org_jsonld } from "@/structured-data/schema-org";
import type { Route } from "./+types/route";
import { use_donor_messages } from "./donor-messages";
import { org_credential, org_details } from "./layout-data";

export { headers, loader } from "./api";
const cached_loader = createClientLoaderCache<Route.ClientLoaderArgs>({});

function external_redirect_to(err: unknown): string | null {
  if (!(err instanceof Response) || err.status < 300 || err.status >= 400) {
    return null;
  }
  const to = err.headers.get("Location");
  if (!to) return null;
  try {
    return new URL(to, window.location.href).origin !== window.location.origin
      ? to
      : null;
  } catch {
    return null;
  }
}

export const clientLoader = Object.assign(
  (args: Route.ClientLoaderArgs) =>
    cached_loader({
      ...args,
      serverLoader: () =>
        args.serverLoader().catch((err) => {
          const to = external_redirect_to(err);
          if (!to) throw err;
          // remix-client-cache calls navigate(to) on deferred 302s, which rejects external origins
          window.location.assign(to);
          return new Promise<never>(() => {});
        }),
    }),
  { hydrate: true as const }
);

export const links: Route.LinksFunction = () => [...richtext_styles];
export const meta: Route.MetaFunction = ({ loaderData: d }) => {
  if (!d) return [];
  const shared = {
    title: `${d.npo.name} - ${app_name}`,
    description: d.npo.tagline?.slice(0, 140),
    name: d.npo.name,
    image: d.npo.image || flying_character,
    // canonical route is /org/:org (slug, else id)
    url: d.url,
  };
  // a previewer's render of an unpublished org stays out of every index
  if (!d.npo.published) return metas(shared);
  const breadcrumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: base_url },
      { "@type": "ListItem", position: 2, name: d.npo.name, item: d.url },
    ],
  };
  const ngo = org_jsonld({
    base_url,
    id: d.npo.id,
    donate_url: d.donate_url,
    url: d.url,
    name: d.npo.name,
    logo: d.npo.logo,
    image: d.npo.image,
    description: d.npo.tagline?.trim() || to_excerpt(d.npo.overview_pt),
    country: d.npo.hq_country,
    street_address: d.npo.street_address,
    ein: d.ein,
    registration_number: d.npo.registration_number,
    website: d.npo.url,
    socials: d.npo.social_media_urls,
  });
  return [
    ...metas({ ...shared, jsonld: [breadcrumbs, ngo] }),
    agents_link(base_url),
  ];
};
export { ErrorBoundary } from "#/components/error";

const LAYOUTS: Record<TOrgLayout, ComponentType<IOrgLayout>> = {
  intro: Intro,
  cover: Cover,
  article: Article,
  hub: Hub,
};

export const handle = { markdown: true };

export default CacheRoute(Page);
function Page({ loaderData }: Route.ComponentProps) {
  // keyed, so the messages paged in for one org never carry to the next
  return <OrgPage key={loaderData.npo.id} d={loaderData} />;
}

interface IOrgPage {
  d: Route.ComponentProps["loaderData"];
}

function OrgPage({ d }: IOrgPage) {
  const { npo } = d;
  const { messages, on_more } = use_donor_messages(
    npo.id,
    d.messages,
    d.messages_next
  );
  // a cached loader payload can carry a retired name, or one this build
  // doesn't know: never a blank page
  const Layout =
    LAYOUTS[
      // a payload cached before `page_layout` existed has only `layout`
      normalize_layout(d.page_layout ?? d.layout) ?? threshold_layout(d.shape)
    ];
  return (
    <Layout
      npo={npo}
      shape={d.shape}
      donate_to={d.donate_url ?? href("/donate/:id", { id: String(npo.id) })}
      share={{ recipientName: npo.name, url: d.url }}
      now={d.now}
      give={d.lists.give}
      programs={d.lists.programs}
      videos={d.lists.videos}
      failed={d.lists.failed}
      messages={messages}
      on_more_messages={on_more}
      footer={org_details(npo)}
      credential={org_credential(npo)}
    />
  );
}
