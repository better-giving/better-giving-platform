import { type ReactNode, useEffect, useState } from "react";

/** full literal class strings, never composed: tailwind reads source text.
 *  `field-help` is the size, ink and wrapping of the line under a field's
 *  error, reused above the field; its 4px top margin is the field's spacing, so
 *  it comes off here. empty, it stays in the page with no height, where that
 *  line's own empty rule would hide it. `field-err` is the field error's look,
 *  in red words, and needs none of that: the live region around it is what
 *  stays in the page, with no height while empty. */
const tone_class = {
  help: "field-help mbs-0 empty:block empty:block-0 empty:overflow-clip",
  error: "field-err text-destructive-subtle-fg",
} as const;

/** one plain line of help, or an error, for a whole block or card rather than
 *  one field. a block has no red edge, so its error is in red words. help is
 *  plain text, which a card can name with `aria-describedby` through `id`. an
 *  error is a polite live region, holding `error_help` too, that stays
 *  mounted: its text lands a frame after the region is in the page, so
 *  an error rendered with the page is announced. a clear lands at once, so
 *  one said again after it was cleared is announced again, even with the
 *  clear and the repeat a frame apart or less; the clear has to render on
 *  its own, as one batched into the same update as the error is no change. */
export function BlockNote({
  children,
  tone = "help",
  error_help,
  id,
  classes = "",
}: {
  /** the text; for an error, nothing while there is none */
  children?: ReactNode;
  /** @default "help" */
  tone?: "help" | "error";
  /** what to do about the error, under it; shown only while there is one */
  error_help?: ReactNode;
  id?: string;
  /** appended last: the note's place in the block is the caller's */
  classes?: string;
}) {
  const live = tone === "error";
  const said = useLanded(live ? children : null, error_help);
  if (!live)
    return (
      <p id={id} className={`${tone_class.help} ${classes}`}>
        {children}
      </p>
    );
  return (
    <div
      id={id}
      role="status"
      aria-live="polite"
      aria-atomic={true}
      className={classes}
    >
      {said && (
        <>
          <p className={tone_class.error}>{said.error}</p>
          {said.help && <p className="field-help">{said.help}</p>}
        </>
      )}
    </div>
  );
}

/** the error and its help, a frame after either changes: a live region
 *  announces what changes in it, not what it is born holding. an empty `error`
 *  lands at once instead, so a clear the same text follows within the frame
 *  still empties the region and the repeat is a change; only an empty `error`
 *  clears, so children of a new identity every render never blank it */
function useLanded(error: ReactNode, help: ReactNode) {
  const [landed, set_landed] = useState<{
    error: ReactNode;
    help: ReactNode;
  } | null>(null);
  useEffect(() => {
    if (error == null || error === false || error === "") {
      set_landed(null);
      return;
    }
    const frame = requestAnimationFrame(() => set_landed({ error, help }));
    return () => cancelAnimationFrame(frame);
  }, [error, help]);
  return landed;
}
