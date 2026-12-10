import { type RefObject, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { BareBookmarkBtn } from "#/components/bookmark-btn";
import { Share } from "#/routes/_app.campaigns.$fund_id/share";
import type { INpoBookmark } from "#/types/user";
import { DonateButton } from "./donate";
import { OrgMark } from "./org-mark";

interface IShareTarget {
  recipientName: string;
  url: string;
}

/** one Donate per header: a link or a dialog's trigger, never both */
interface IDonateLink {
  /** a Donate link to this href, when given */
  donate_to?: string;
  on_donate?: never;
}

interface IDonateDialog {
  /** a Donate button that opens the page's own donation dialog, when given */
  on_donate?: () => void;
  donate_to?: never;
}

type IOrgHeader = (IDonateLink | IDonateDialog) & {
  name: string;
  logo?: string | null;
  /** the org's Better Giving page */
  to: string;
  bookmark?: INpoBookmark;
  /** a Share icon button for this target, when given */
  share?: IShareTarget;
  /** Donate from lg only, for a page that carries its own below lg */
  donate_from_lg?: boolean;
  /** the hero's own Donate. given, the header's Donate waits until it is out
   * of view (one with no box never is in view); null while it mounts.
   * omitted, Donate always shows */
  donate_after?: Element | null;
  /** `"logo"` (the Better Giving page): a 40px logo, or a monogram, in a 64px
   * bar, as a link named "<name>, home", and no name anywhere in the bar.
   * `"name"` (the campaign and program pages): the small mark and the name.
   * @default "name" */
  variant?: "logo" | "name";
};

/** a Donate that waits rises in once the hero's Donate is out of view, and
 * sinks out when that one returns; `display` goes last, so the exit is seen */
const DONATE_IN =
  "transition-[opacity,translate,display] transition-discrete duration-base ease-out starting:translate-y-1 starting:opacity-0";
const DONATE_OUT =
  "hidden translate-y-1 opacity-0 transition-[opacity,translate,display] transition-discrete duration-base ease-in";

/** the nonprofit's own header — its mark, not Better Giving's. it pins to
 * the top, and lifts once stuck */
export function OrgHeader({
  name,
  logo,
  to,
  bookmark,
  share,
  donate_to,
  on_donate,
  donate_from_lg = false,
  donate_after,
  variant = "name",
}: IOrgHeader) {
  const bar = useRef<HTMLDivElement>(null);
  const donate_in = use_shown_after(donate_after, bar);
  const donate_classes = `ml-1 max-sm:px-4 sm:ml-2 ${donate_after !== undefined ? (donate_in ? DONATE_IN : DONATE_OUT) : ""} ${donate_from_lg ? "max-lg:hidden" : ""}`;
  const logo_only = variant === "logo";

  return (
    <header
      className="sticky -top-px z-sticky bg-background"
      ref={lift_when_stuck}
    >
      <div
        ref={bar}
        className={`page flex items-center gap-1 sm:gap-4 ${logo_only ? "min-h-16 py-2" : "py-1 sm:py-2"}`}
      >
        {logo_only ? (
          // the logo from first paint, and the way home: no name beside it
          <span className="flex min-w-0 flex-1 items-center">
            <Link
              to={to}
              aria-label={`${name}, home`}
              // this link sits on the page it names
              aria-current="page"
              className="inline-flex min-h-11 min-w-11 items-center justify-start rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <OrgMark name={name} logo={logo} size="hd" />
            </Link>
          </span>
        ) : (
          <Link
            to={to}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 font-bold text-gray-12 sm:gap-3"
          >
            <OrgMark name={name} logo={logo} size="sm" />
            <span className="truncate">{name}</span>
          </Link>
        )}
        {/* the glyphs are the registry bare-icon-button's 16px, the name's size
            where the bar shows one; 28px apart, and padded so their 44px touch
            targets (14px past a glyph) reach neither the logo or name before
            them nor Donate. a page with neither icon draws no group, so Donate
            keeps the bar's edge */}
        {(share || bookmark) && (
          <div className="flex shrink-0 items-center gap-7 max-sm:pl-3 pr-3 sm:pr-2">
            {share && <Share trigger="icon" {...share} />}
            {bookmark && <BareBookmarkBtn npo={bookmark} />}
          </div>
        )}
        <div className="flex shrink-0 items-center">
          {donate_to ? (
            <DonateButton to={donate_to} classes={donate_classes} />
          ) : on_donate ? (
            <DonateButton on_click={on_donate} classes={donate_classes} />
          ) : null}
        </div>
      </div>
    </header>
  );
}

/** whether what waits on `after` shows: always when it is undefined; never
 * while it is null (mounting) or in view; once it has gone under the bar */
function use_shown_after(
  after: Element | null | undefined,
  bar: RefObject<HTMLElement | null>
): boolean {
  // the watched element itself, once reported out of view: a new element
  // counts as in view until its first report, without a reset
  const [gone, set_gone] = useState<Element | null>(null);
  useEffect(() => {
    if (!after) return;
    // the header pins over the page's top edge, so under it is out of view
    const under = bar.current?.offsetHeight ?? 0;
    const observer = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        set_gone(e.isIntersecting ? null : e.target);
      },
      { rootMargin: `-${under}px 0px 0px 0px` }
    );
    observer.observe(after);
    return () => observer.disconnect();
  }, [after, bar]);
  return after === undefined || (after !== null && gone === after);
}

/** module-level, so its identity holds across renders and react runs it once
 * per mount, with the returned cleanup on unmount */
function lift_when_stuck(node: HTMLElement) {
  // -top-px sticks it one pixel above the viewport, so a stuck header is the
  // one no longer wholly in view
  const observer = new IntersectionObserver(
    ([e]) => {
      e.target.classList.toggle("shadow-floating", e.intersectionRatio < 1);
    },
    { threshold: [1] }
  );
  observer.observe(node);
  return () => observer.disconnect();
}
