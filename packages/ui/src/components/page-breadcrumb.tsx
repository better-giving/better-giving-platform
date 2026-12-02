import { type Crumb, Breadcrumb as Trail } from "./breadcrumb";

export interface IBreadcrumb {
  /** ancestors first; the last item is the current page and its `to` or
   *  `href` is ignored. an ancestor with neither (a level with no page of its
   *  own) renders as plain text. */
  items: Crumb[];
  classes?: string;
}

/** from 768px the trail's first line sits on the line of the sidebar head's
 *  mark: the middle of the head's 4rem (8 steps down). a view opens with the
 *  page gutter (8 steps) and the trail's own 20px line, so its middle is
 *  10.5 steps down: this lifts the trail by the 2.5 steps between, with
 *  `inset-bs`, which moves it without moving the page under it. the rail keeps
 *  the head's 4rem, so it holds the same line. `--ds-bar-h` cannot be read
 *  here: the shell zeroes it inside `<main>` when the bar is gone. under 768px
 *  the bar row is there and nothing moves */
const align_to_head = "md:relative md:inset-bs-[calc(var(--spacing)*-2.5)]";

/** stands in for the page title on a nested dashboard page: the last item IS
 *  the page's `h1`, so a page rendering this draws no other. the registry's
 *  `breadcrumb` takes that heading as a slot; this is the app's one place
 *  that makes it from the last item, so route focus still lands on an h1. */
export function Breadcrumb({ items, classes = "" }: IBreadcrumb) {
  const current = items.at(-1);
  return (
    <Trail
      items={items.slice(0, -1)}
      heading={current && <h1 aria-current="page">{current.label}</h1>}
      classes={`${align_to_head} ${classes}`}
    />
  );
}
