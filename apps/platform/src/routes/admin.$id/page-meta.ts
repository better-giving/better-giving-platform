import type { MetaDescriptor } from "react-router";
import { metas } from "#/helpers/seo";

/** flatRoutes id of this layout; its loader is where `endow.name` lives. */
const LAYOUT_ID = "routes/admin.$id";

interface IMatch {
  id: string;
  loaderData?: unknown;
  data?: unknown;
}

function org_from(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || !("endow" in data)) return;
  const endow = data.endow;
  if (!endow || typeof endow !== "object" || !("name" in endow)) return;
  return typeof endow.name === "string" && endow.name ? endow.name : undefined;
}

function layout_data(matches: readonly (IMatch | undefined)[]): unknown {
  const layout = matches.find((match) => match?.id === LAYOUT_ID);
  return layout?.loaderData ?? layout?.data;
}

const is_hosted = (data: unknown): boolean =>
  !!data &&
  typeof data === "object" &&
  "site_menu" in data &&
  data.site_menu === true;

export function admin_title(
  page: string,
  org: string | undefined
): MetaDescriptor[] {
  return metas({ title: org ? `${page} - ${org}` : page });
}

/** `hosted` is the page's name for a hosted nonprofit, where it differs */
export function admin_page_meta(
  page: string,
  matches: readonly (IMatch | undefined)[],
  hosted?: string
): MetaDescriptor[] {
  const data = layout_data(matches);
  return admin_title(hosted && is_hosted(data) ? hosted : page, org_from(data));
}
