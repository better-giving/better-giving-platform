import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

interface Props {
  /** `x` runs toward the left, `y` upward */
  axis: "x" | "y";
  /** px per second */
  speed: number;
  classes?: {
    root?: string;
    /** lays out one run of the content */
    copy?: string;
  };
  children: ReactNode;
}

const along = {
  x: {
    root: "mask-x-from-90%",
    copy: "min-w-full animate-marquee-x",
  },
  y: {
    root: "flex-col mask-y-from-85%",
    copy: "min-h-full content-around animate-marquee-y",
  },
};

/** content that scrolls past without end, and holds still under the pointer.
 *
 * two copies follow each other, each at least as long as the window they pass
 * through, so the second always fills it as the first leaves. */
export function Marquee({ axis, speed, classes = {}, children }: Props) {
  const copy_ref = useRef<HTMLDivElement>(null);
  const [length, set_length] = useState(2000);

  // one copy's own length is one lap. it grows as the images arrive, and that
  // moves nothing on the first lap: the offset is the time times the speed
  useEffect(() => {
    const el = copy_ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() =>
      set_length(axis === "x" ? el.offsetWidth : el.offsetHeight)
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [axis]);

  const copy = `flex shrink-0 ${along[axis].copy} in-[.marquee:hover]:[animation-play-state:paused] motion-reduce:animate-none ${classes.copy ?? ""}`;

  return (
    // the edges fade by mask, not by a fill laid over them: a fill would have
    // to match the ground, which is white on a marketing page and gray on an
    // org page
    <div
      className={`marquee flex overflow-hidden ${along[axis].root} ${classes.root ?? ""}`}
      style={
        {
          "--marquee-duration": `${length / speed}s`,
          "--marquee-delay": "0s",
          "--marquee-loop-count": "infinite",
          "--marquee-translate": "-100%",
        } as CSSProperties
      }
    >
      <div ref={copy_ref} className={copy}>
        {children}
      </div>
      <div className={copy} aria-hidden="true">
        {children}
      </div>
    </div>
  );
}
