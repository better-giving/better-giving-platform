import type { LoaderData as LayoutLoaderData } from "#/routes/admin.$id/types";

/** what the admin views read from the layout route's loader: the route's own
 *  fields, picked, so a copy cannot drift from them. the frame's `rail` and
 *  `account` are the layout's alone */
export type LoaderData = Pick<
  LayoutLoaderData,
  "id" | "user" | "endow" | "site_menu"
>;
