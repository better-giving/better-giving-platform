import type { MouseEvent, ReactNode } from "react";
import type { ClientId } from "#/components/connector/clients";

const note_id = (app: ClientId, n: number) => `note-${n}-${app}`;
const mark_id = (app: ClientId, n: number) => `ref-${n}-${app}`;

/** a link inside running text: underlined in the text's own ink */
export const inline_link =
  "underline underline-offset-3 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

interface INoteMark {
  app: ClientId;
  n: number;
}

/** the number beside a claim, linked to its note */
export function NoteMark({ app, n }: INoteMark) {
  return (
    <sup className="relative -top-[0.62em] ms-px align-baseline text-[0.6em] leading-none font-medium">
      <a
        id={mark_id(app, n)}
        href={`#${note_id(app, n)}`}
        aria-label={`Note ${n}`}
        onClick={go_to}
        className={`${inline_link} relative after:absolute after:top-1/2 after:left-1/2 after:h-8 after:w-11 after:-translate-1/2`}
      >
        {n}
      </a>
    </sup>
  );
}

interface INotes {
  app: ClientId;
  notes: ReactNode[];
}

/** numbered in the order given: the marks in the text count on it */
export function Notes({ app, notes }: INotes) {
  return (
    <ol
      aria-label="Notes"
      // an empty marker and not `none`, which stops safari announcing a list
      className="grid max-w-137.5 list-[''] gap-2 text-base [counter-reset:note]"
    >
      {notes.map((note, i) => (
        <li
          key={note_id(app, i + 1)}
          id={note_id(app, i + 1)}
          tabIndex={-1}
          // forced colors drop the background
          className="grid grid-cols-[--spacing(5.5)_minmax(0,1fr)] outline-0 [counter-increment:note] before:content-[counter(note)] target:bg-accent-3 focus:bg-accent-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring forced-colors:target:outline-2 forced-colors:focus:outline-2"
        >
          <p>
            {note}{" "}
            <a
              href={`#${mark_id(app, i + 1)}`}
              aria-label="Back to the claim"
              onClick={go_to}
              className={`${inline_link} py-3`}
            >
              Back
            </a>
          </p>
        </li>
      ))}
    </ol>
  );
}

/** moves focus, which scrolls there, and leaves the address naming the app */
function go_to(e: MouseEvent<HTMLAnchorElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  const target = document.getElementById(e.currentTarget.hash.slice(1));
  if (!target) return;
  e.preventDefault();
  target.focus();
}
