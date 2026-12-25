import { status_cls, status_text } from "../classes";

interface IStatus {
  loading?: boolean;
  error?: string;
  /** what the user typed; empty string when they haven't */
  query: string;
  /** rows the query produced */
  count: number;
  /**
   * rows the popup is about to render — `count` plus whatever `use-rows`
   * rehydrated. default: `count`, for a list that rehydrates nothing.
   */
  shown?: number;
}

/**
 * the one line that stands in for the option rows, across all four states a
 * list can be in. empty when there are rows to show.
 *
 * the live region is drawn whether or not it has a line: a reader hears a
 * change inside it, not its arrival.
 *
 * a query that matched nothing says so even while the popup still shows a
 * rehydrated selection: that row is not an answer to what was typed. "nothing
 * to choose from" is the stronger claim and takes the whole popup being empty.
 */
export function Status(p: IStatus) {
  const shown = p.shown ?? p.count;
  const msg = p.loading
    ? status_text.loading
    : (p.error ??
      (p.count > 0
        ? null
        : p.query
          ? status_text.no_match(p.query)
          : shown > 0
            ? null
            : status_text.empty));

  return <div role="status">{msg && <p className={status_cls}>{msg}</p>}</div>;
}
