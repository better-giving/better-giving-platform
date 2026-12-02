import { type Crumb, Breadcrumb as Trail } from "./breadcrumb";

export interface IBreadcrumb {
  /** ancestors first; the last item is the current page and its `to` or
   *  `href` is ignored. an ancestor with neither (a level with no page of its
   *  own) renders as plain text. */
  items: Crumb[];
  classes?: string;
}

/** stands in for the page title on a nested dashboard page: the last item IS
 *  the page's `h1`, so a page rendering this draws no other. the registry's
 *  `breadcrumb` takes that heading as a slot; this is the app's one place
 *  that makes it from the last item, so route focus still lands on an h1. */
export function Breadcrumb({ items, classes }: IBreadcrumb) {
  const current = items.at(-1);
  return (
    <Trail
      items={items.slice(0, -1)}
      heading={current && <h1 aria-current="page">{current.label}</h1>}
      classes={classes}
    />
  );
}
