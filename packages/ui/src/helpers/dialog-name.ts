const HEADING = "h1, h2, h3, h4, h5, h6";

/**
 * ref callback for a dialog content element that has no explicit title: names
 * the dialog by its first `h1`–`h6`, following the content as it swaps steps.
 * the heading gets `title_id` and the dialog's `aria-labelledby` points at it;
 * a dialog with no heading has neither, so give one that opens loading a
 * `title` instead.
 *
 * a heading that already has an id of its own is left alone (and doesn't name
 * the dialog): rewriting it would break whatever references it.
 *
 * memoize the callback per `title_id`, and render no `aria-labelledby` of your
 * own while it is attached.
 */
export const name_from_heading =
  (title_id: string) => (content: HTMLElement | null) => {
    if (!content) return;
    let planted: HTMLElement | null = null;

    const unplant = () => {
      if (planted?.id === title_id) planted.removeAttribute("id");
      planted = null;
      if (content.getAttribute("aria-labelledby") === title_id)
        content.removeAttribute("aria-labelledby");
    };
    const sync = () => {
      const heading = content.querySelector<HTMLElement>(HEADING);
      if (heading === planted) return;
      unplant();
      if (heading && !heading.id) {
        heading.id = title_id;
        planted = heading;
        content.setAttribute("aria-labelledby", title_id);
      }
    };

    sync();
    const observer = new MutationObserver(sync);
    observer.observe(content, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      unplant();
    };
  };
