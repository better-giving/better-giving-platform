import { useEffect, useId, useRef, useState } from "react";
import { focus_without_ring } from "#/hooks/use-route-focus";
import type { IDonorMessage } from "./items";
import { SECTION_HEADING } from "./section-heading";

export interface IDonorWords {
  messages: IDonorMessage[];
  /** set while more pages exist: "More words from donors" calls it */
  on_more?: () => void;
  /** three to a row from md, for a page as wide as the header; one under the
   * other, for a reading column */
  columns: 1 | 3;
  /** outer placement and measure only */
  classes?: string;
}

/** what donors wrote with their gifts, each message over its donor's name;
 * never the amount. "More words from donors" asks for the next page, and
 * focus moves to the first message it brought. nothing when there are no
 * messages */
export function DonorWords({
  messages,
  on_more,
  columns,
  classes = "",
}: IDonorWords) {
  const heading_id = useId();
  const list = useRef<HTMLUListElement>(null);
  // the index the next page's first message takes, while waiting on it
  const [waiting_at, set_waiting_at] = useState<number | null>(null);
  const n = messages.length;

  // focus goes to the first message of the page that arrived. if the last page
  // came back empty and the button went with it, focus goes to the last
  // message, so it isn't left on nothing
  const ended = !on_more;
  useEffect(() => {
    if (waiting_at == null) return;
    const at = n > waiting_at ? waiting_at : ended ? n - 1 : null;
    if (at == null) return;
    const target = list.current?.children[at];
    if (target instanceof HTMLElement) focus_without_ring(target);
    set_waiting_at(null);
  }, [n, waiting_at, ended]);

  if (n === 0) return null;
  return (
    <section
      aria-labelledby={heading_id}
      className={`flex flex-col gap-4 ${classes}`}
    >
      <h2 id={heading_id} className={SECTION_HEADING}>
        Words from donors
      </h2>
      <ul
        ref={list}
        className={`grid gap-x-8 gap-y-6 ${columns === 3 ? "md:grid-cols-3" : ""}`}
      >
        {messages.map((m) => (
          <li key={m.id}>
            <figure className="flex flex-col gap-1">
              <blockquote className="break-words md:text-lg">
                “{m.message}”
              </blockquote>
              <figcaption className="text-sm text-gray-11">{m.name}</figcaption>
            </figure>
          </li>
        ))}
      </ul>
      {on_more && (
        <button
          type="button"
          // a press while a page is in flight is dropped by the caller; one
          // after a failed page asks again
          onClick={() => {
            set_waiting_at(n);
            on_more();
          }}
          className="btn btn-secondary self-start"
        >
          More words from donors
        </button>
      )}
    </section>
  );
}
