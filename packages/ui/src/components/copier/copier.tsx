import { Check, Copy, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { unpack } from "../../helpers/unpack";

type Classes = string | { container?: string; icon?: string };

type Props = {
  text: string;
  classes?: Classes;
  size?: { copy?: number; check?: number } | number;
  children?: ReactNode;
  /** the trigger's accessible name. name what is being copied wherever a row
   * holds more than one control, so "Copy" alone doesn't have to carry it. */
  label?: string;
};

const copy_wait_time = 700;

const said = {
  copied: "Copied to clipboard",
  failed: "Couldn't copy",
};

export function Copier({ text, classes, size, children, label }: Props) {
  const { container, icon } = unpack(classes);
  const { check = 16, copy = 16 } = size
    ? typeof size === "number"
      ? { check: size, copy: size }
      : size
    : {};
  /* the icons are the button's picture, not its label, so a glyph-only trigger
     needs a name of its own, and `label` sharpens it for a row where "Copy"
     alone does not say which thing.
     children are different: they are a VISIBLE label, and an aria-label over
     them replaces it rather than adding to it, which is wcag 2.5.3 and leaves
     voice control unable to say the words on the button. so the children are
     pointed AT instead, and name the button with exactly their own text. */
  const kids_id = useId();
  // a new object per press, so pressing again restarts the wait
  const [result, set_result] = useState<{ is: keyof typeof said }>();
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(set_result, copy_wait_time, undefined);
    return () => clearTimeout(id);
  }, [result]);

  // the browser refuses in a frame without clipboard permission, and has no
  // `navigator.clipboard` at all on a page served over http
  const write = async () => {
    try {
      await navigator.clipboard.writeText(text);
      set_result({ is: "copied" });
    } catch {
      set_result({ is: "failed" });
    }
  };

  return (
    <div className="contents">
      <button
        type="button"
        onClick={write}
        aria-label={label ?? (children ? undefined : "Copy")}
        aria-labelledby={children ? kids_id : undefined}
        className={`${container} relative`}
      >
        {result?.is === "copied" ? (
          <Check
            className={`${icon} text-success`}
            size={check}
            aria-hidden="true"
          />
        ) : result?.is === "failed" ? (
          <X
            className={`${icon} text-destructive`}
            size={check}
            aria-hidden="true"
          />
        ) : (
          <Copy className={`${icon}`} size={copy} aria-hidden="true" />
        )}
        {children != null && <span id={kids_id}>{children}</span>}
      </button>
      {/* the icon swap is a picture, and a picture confirms nothing to a
          screen reader. the region is always mounted and only its text
          changes, because an element inserted at the same moment as its text
          is announced unreliably. outside the trigger so it is a status, not
          part of the button's name. */}
      <span role="status" className="sr-only">
        {result ? said[result.is] : ""}
      </span>
    </div>
  );
}
