import { ExtLink, GoalBar, Image, Modal } from "@better-giving/ui";
import { XIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { DonorMsgs, type IDonorHighlight } from "#/components/donor-msgs";
import { OrgFooterMinimal } from "#/components/org-page/footer";
import { OrgHeader } from "#/components/org-page/header";
import { RichText } from "#/components/rich-text";
import { extract_youtube_id } from "#/components/youtube-player";
import { Share } from "#/routes/_app.campaigns.$fund_id/share";
import { Video } from "#/routes/_app.campaigns.$fund_id/video";
import type { RichTextContent } from "#/types/components";

const ring =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const donate_inline = `h-16 w-full rounded bg-primary text-2xl font-semibold text-primary-fg hover:bg-primary-hover ${ring}`;
const donate_bar = `h-12 min-w-0 flex-1 rounded bg-primary text-base font-semibold text-primary-fg hover:bg-primary-hover ${ring}`;
const close_btn =
  "grid size-11 place-items-center rounded text-2xl leading-none text-gray-12 enabled:hover:bg-gray-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** where a stuck give column sits, and whether it fits there: 2rem clear of
 * the pinned header's bottom edge and of the viewport's bottom */
function stuck_column(header_bottom: number) {
  const clear =
    2 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  const top = header_bottom + clear;
  return { top, room: window.innerHeight - top - clear };
}

export interface ICampaignPage {
  title: string;
  org_name: string;
  org_href: string;
  logo: string | null;
  /** the supporter who started it; null on the nonprofit's own campaign */
  started_by: string | null;
  /** the nonprofit's 501(c)(3) ein; without one the page doesn't call it a
   * 501(c)(3) */
  ein: string | null;
  website?: { href: string; label: string };
  tag: string | null;
  program_name: string | null;
  hero: string | null;
  hero_alt: string;
  story: RichTextContent;
  videos: { url: string; title?: string }[];
  /** the amount alone: it reads larger than the rest of its sentence */
  raised: string;
  raised_rest: string;
  bar: { raised: number; goal: number } | null;
  donor_count: string | null;
  time_left: string | null;
  open: boolean;
  ended_title: string | null;
  thanks?: { amount: string; receipt?: string };
  gift_failed?: boolean;
  pay_busy?: boolean;
  highlight?: IDonorHighlight;
  donors: { id: string; campaign_id: string };
  form: ReactNode;
  initial_dialog_open?: boolean;
  share: { recipientName: string; url: string };
}

export function CampaignPage(props: ICampaignPage) {
  const [dialog, set_dialog] = useState(
    props.open && props.initial_dialog_open === true
  );
  const [away, set_away] = useState(false);
  // the pinned header's bottom edge, in viewport px: OrgHeader pins 1px above
  // the viewport (-top-px in header.tsx), so its box height less one
  const [header_bottom, set_header_bottom] = useState(0);
  // null until the first measure, so a tall column starts unstuck
  const [stuck_top, set_stuck_top] = useState<number | null>(null);
  // state, not a ref: the header watches it and must hear when it mounts
  const [inline_donate, set_inline_donate] = useState<HTMLButtonElement | null>(
    null
  );
  const close_ref = useRef<HTMLButtonElement>(null);
  const root_ref = useRef<HTMLDivElement>(null);
  const action_ref = useRef<HTMLDivElement>(null);
  const open_dialog = () => set_dialog(true);

  useLayoutEffect(() => {
    const node = action_ref.current;
    const header = root_ref.current?.querySelector(":scope > header");
    if (!node || !(header instanceof HTMLElement)) return;
    const measure = () => {
      // a header with no box (display:none ancestor) would give -1, and `--1px` throws in the IO
      const bottom = Math.max(0, header.offsetHeight - 1);
      set_header_bottom(bottom);
      // unresolved feed is a short box; sticking now unsticks when cards land
      if (node.querySelector("[data-feed-pending]")) {
        set_stuck_top(null);
        return;
      }
      const height = node.getBoundingClientRect().height;
      const column = stuck_column(bottom);
      // 0 is the mobile display:contents box; it has nothing to stick
      set_stuck_top(height > 0 && height <= column.room ? column.top : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    ro.observe(header);
    // a marker can leave without a box change (empty feed, highlight already painted)
    const mo = new MutationObserver(measure);
    mo.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-feed-pending"],
    });
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const node = inline_donate;
    if (!node) {
      set_away(false);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        set_away(entry ? !entry.isIntersecting : false);
      },
      { rootMargin: `-${header_bottom}px 0px 0px 0px`, threshold: 0 }
    );
    io.observe(node);
    return () => io.disconnect();
  }, [inline_donate, header_bottom]);

  const sticky_bar = props.open && away;

  return (
    <>
      <div
        ref={root_ref}
        inert={dialog ? true : undefined}
        className="flex min-h-[100dvh] flex-col text-gray-12"
      >
        <OrgHeader
          name={props.org_name}
          logo={props.logo}
          to={props.org_href}
          on_donate={props.open ? open_dialog : undefined}
          // the phone bar carries Donate below lg
          donate_from_lg
          donate_after={props.open ? inline_donate : undefined}
        />
        <main className="page flex-1 pt-4 pb-12 lg:pt-8 lg:pb-16">
          {/* the story track caps at 800px (a 1224px box less the give column and gap); past it the
              slack opens between the columns, so the give column keeps the header's right edge */}
          <div className="flex flex-col gap-10 lg:grid lg:grid-cols-[minmax(0,800px)_392px] lg:items-start lg:justify-between lg:gap-8">
            <div
              data-col="story"
              className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-10"
            >
              <Mast {...props} />
              {props.hero && (
                <Image
                  src={props.hero}
                  alt={props.hero_alt}
                  className="order-5 aspect-video w-full rounded object-cover lg:order-none"
                />
              )}
              <section aria-label="Story" className="order-6 lg:order-none">
                <RichText
                  readOnly
                  content={props.story}
                  classes={{
                    field:
                      "flex w-full flex-col gap-4 text-base font-normal leading-relaxed",
                  }}
                />
              </section>
              {props.videos.length > 0 && (
                <Videos title={props.title} videos={props.videos} />
              )}
            </div>
            <div
              ref={action_ref}
              data-col="action"
              className={`contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6 lg:has-[[data-feed]]:gap-10${stuck_top === null ? "" : " lg:sticky lg:self-start"}`}
              style={stuck_top === null ? undefined : { top: stuck_top }}
            >
              <Notice {...props} />
              <div className="order-4 flex flex-col gap-2 lg:order-none">
                {props.open && (
                  <button
                    ref={set_inline_donate}
                    type="button"
                    aria-haspopup="dialog"
                    onClick={open_dialog}
                    className={donate_inline}
                  >
                    Donate
                  </button>
                )}
                <Share
                  trigger="button"
                  recipientName={props.share.recipientName}
                  url={props.share.url}
                />
              </div>
              <Progress {...props} />
              <Recipient {...props} />
              <DonorMsgs
                layout="feed"
                classes="order-9 lg:order-none"
                id={props.donors.id}
                campaign_id={props.donors.campaign_id}
                highlight={props.highlight}
              />
            </div>
          </div>
        </main>
        <OrgFooterMinimal />
        {sticky_bar && (
          <div
            data-sticky="bar"
            className="fixed inset-x-0 bottom-0 z-sticky flex gap-2 bg-popover shadow-floating px-5 py-3 lg:hidden"
          >
            <Share
              trigger="button"
              classes="min-w-0 flex-1"
              recipientName={props.share.recipientName}
              url={props.share.url}
            />
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={open_dialog}
              className={donate_bar}
            >
              Donate
            </button>
          </div>
        )}
      </div>
      <Modal
        open={dialog}
        busy={props.pay_busy === true}
        onClose={() => {
          if (props.pay_busy) return;
          set_dialog(false);
        }}
        size="donate"
        classes="bg-popover"
        title="Donate"
        adoptStripeChallenge
        initialFocusEl={() => {
          // lib.dom FocusOptions stops at preventScroll; the flag is what skips :focus-visible
          close_ref.current?.focus({ focusVisible: false } as FocusOptions);
          return close_ref.current;
        }}
      >
        <div className="flex shrink-0 justify-end bg-surface px-2 pt-2 sm:sticky sm:top-0 sm:z-sticky">
          <button
            ref={close_ref}
            type="button"
            aria-label="Close"
            disabled={props.pay_busy === true}
            onClick={() => {
              if (props.pay_busy) return;
              set_dialog(false);
            }}
            className={`${close_btn} disabled:opacity-40`}
          >
            <XIcon className="icon-2xl" />
          </button>
        </div>
        <div className="max-sm:flex max-sm:min-h-0 max-sm:flex-1 max-sm:flex-col max-sm:overflow-y-auto max-sm:scrollbars">
          {props.form}
        </div>
      </Modal>
    </>
  );
}

function Mast(props: ICampaignPage) {
  return (
    <div className="order-2 flex flex-col gap-3 lg:order-none">
      {/* the org header above already names the nonprofit with its logo;
          the mast keeps only what the header doesn't carry */}
      <h1 className="text-3xl font-bold leading-[1.15] tracking-[-0.02em] text-balance break-words lg:text-4xl">
        {props.title}
      </h1>
      {props.started_by && (
        <p className="break-words">Started by {props.started_by}</p>
      )}
      {(props.tag || props.program_name) && (
        <div className="flex flex-wrap gap-2">
          {props.tag && (
            <p className="inline-block rounded bg-secondary px-2 py-1 text-xs font-semibold uppercase tracking-badge text-gray-12">
              {props.tag}
            </p>
          )}
          {props.program_name && (
            <p className="inline-block max-w-full rounded bg-gray-3 px-2 py-1 text-sm font-medium break-words text-gray-12">
              {props.program_name}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Notice(props: ICampaignPage) {
  if (props.thanks) {
    return (
      <section className="order-1 flex flex-col gap-2 rounded border border-success-6 bg-success-2 p-4 lg:order-none">
        <h2 className="text-xl font-bold">Thank you</h2>
        <p>Your {props.thanks.amount} gift is in.</p>
        {props.thanks.receipt && (
          <Link
            to={props.thanks.receipt}
            className="text-sm font-semibold underline"
          >
            View your receipt
          </Link>
        )}
      </section>
    );
  }
  if (props.gift_failed) {
    return (
      <section className="order-1 lg:order-none">
        <div className="bg-card rounded-card border border-hairline">
          <div className="flex flex-col gap-2 p-4">
            <h2 className="text-xl font-bold">This gift didn't go through</h2>
            {props.open ? (
              <p>You can try again from this page.</p>
            ) : (
              <>
                {props.ended_title && <p>{props.ended_title}.</p>}
                <Link
                  to={props.org_href}
                  className="link text-sm font-semibold"
                >
                  Visit {props.org_name}
                </Link>
              </>
            )}
          </div>
        </div>
      </section>
    );
  }
  if (!props.open && props.ended_title) {
    return (
      <section className="order-1 lg:order-none">
        <div className="bg-card rounded-card border border-hairline">
          <div className="flex flex-col gap-2 p-4">
            <h2 className="text-xl font-bold text-balance">
              {props.ended_title}
            </h2>
            <p>Thank you to everyone who gave.</p>
            <Link to={props.org_href} className="link text-sm font-semibold">
              Visit {props.org_name}
            </Link>
          </div>
        </div>
      </section>
    );
  }
  return null;
}

function Progress(props: ICampaignPage) {
  return (
    <div className="order-3 flex flex-col gap-2 lg:order-none">
      <p>
        <b className="text-xl font-bold">{props.raised}</b> {props.raised_rest}
      </p>
      {props.bar && <GoalBar raised={props.bar.raised} goal={props.bar.goal} />}
      {(props.donor_count || props.time_left) && (
        <div className="mt-2 grid gap-1 text-sm">
          {props.donor_count && <p>{props.donor_count}</p>}
          {props.time_left && <p>{props.time_left}</p>}
        </div>
      )}
    </div>
  );
}

/** who the gifts go to, and what a donor looks up about them */
function Recipient(props: ICampaignPage) {
  // a name such as "Acme Inc." brings its own full stop
  const stop = props.org_name.endsWith(".") ? "" : ".";
  return (
    <div className="order-8 grid gap-2.5 text-sm lg:order-none">
      <p className="break-words">
        {props.open ? "Gifts go to" : "Gifts went to"} {props.org_name}
        {props.ein ? (
          <>
            , a <span className="whitespace-nowrap">501(c)(3)</span> nonprofit.
          </>
        ) : (
          stop
        )}
      </p>
      {(props.ein || props.website) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5">
          {props.ein && (
            <>
              <dt className="text-gray-11">EIN</dt>
              <dd>{props.ein}</dd>
            </>
          )}
          {props.website && (
            <>
              <dt className="text-gray-11">Website</dt>
              <dd className="break-words">
                <ExtLink href={props.website.href} className="link font-medium">
                  {props.website.label}
                </ExtLink>
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function Videos({
  title,
  videos,
}: {
  title: string;
  videos: ICampaignPage["videos"];
}) {
  return (
    <section className="order-7 flex flex-col gap-2 lg:order-none">
      {videos.map((video) =>
        extract_youtube_id(video.url) ? (
          <Video
            key={video.url}
            url={video.url}
            title={
              video.title
                ? `Play video: ${video.title}`
                : `Play video: ${title}`
            }
          />
        ) : (
          <ExtLink key={video.url} href={video.url} className="link">
            {video.url}
          </ExtLink>
        )
      )}
    </section>
  );
}
