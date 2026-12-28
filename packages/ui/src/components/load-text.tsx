import { LoaderCircle } from "lucide-react";
import { Children, type PropsWithChildren, type ReactNode } from "react";

export function LoadText({
  text = "Submitting...",
  is_loading,
  children,
}: PropsWithChildren<{ is_loading?: boolean; text?: string }>) {
  return is_loading ? (
    <>
      {/* a .btn spaces its children with its own gap; any other host gets the
          margin */}
      <LoaderCircle className="inline animate-spin inset-be-px relative me-1 in-[.btn]:me-0" />
      {/* none for an empty text: a .btn's gap would push the spinner off center */}
      {text && <span>{text}</span>}
    </>
  ) : (
    boxed_text(children)
  );
}

/** a browser that translates the page replaces its text nodes, and react then
 *  throws when it removes one or inserts beside it. so each run of text gets a
 *  span of its own, which stays react's to move. one span per run, never one
 *  per piece: a .btn would put its gap between the pieces. */
function boxed_text(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  let run = "";
  let spans = 0;
  const flush = () => {
    // blank text between elements takes no gap in a .btn, and a span would
    if (run.trim()) out.push(<span key={`text-${spans++}`}>{run}</span>);
    else if (run) out.push(run);
    run = "";
  };
  for (const child of Children.toArray(children)) {
    if (typeof child === "string" || typeof child === "number") {
      run += child;
      continue;
    }
    flush();
    out.push(child);
  }
  flush();
  return out;
}
