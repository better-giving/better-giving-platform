import { BareIconButton, show_toast } from "@better-giving/ui";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { Heart } from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { report_error } from "#/errors/report";
import { login_url } from "#/helpers/login-url";
import { use_user } from "#/hooks/use-user";
import type { PublicUser } from "#/types/auth";
import type { INpoBookmark } from "#/types/user";

interface IBookmarkBtn {
  npo: INpoBookmark;
  /** the button's box, ink and placement; the bare glyph-sized target unless
   * given */
  classes?: string;
  /** the heart's ink while it can't save yet (loading, logged out) */
  idle_ink?: string;
}

/** the heart a save fills grows into place */
const POP_IN = "transition-[scale] ease-out starting:scale-75";

const focus_ring =
  "focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2";

/** posts the toggle, and never rejects. the hook has already put the heart back
 * on a failure; this says why it moved */
async function toggle_or_say(
  npo: INpoBookmark,
  user: PublicUser,
  was_saved: boolean,
  toggle: ReturnType<typeof use_user>["toggle_bookmark"]
) {
  const failed = () =>
    show_toast({
      type: "error",
      message: was_saved
        ? `Couldn't remove ${npo.name} from your favorites. Try again.`
        : `Couldn't save ${npo.name} to your favorites. Try again.`,
    });
  try {
    if (!(await toggle(npo, user))) failed();
  } catch (err) {
    // reported, not thrown from a click handler, so the button comes back
    report_error(err);
    failed();
  }
}

export function BookmarkBtn({
  classes = "",
  npo,
  idle_ink = "text-gray-11",
}: IBookmarkBtn) {
  const { user, toggle_bookmark } = use_user();
  const [pending, set_pending] = useState(false);
  // set by the press that saves, so a heart already saved on load stays still
  const [saved_here, set_saved_here] = useState(false);
  const { pathname, search } = useLocation();

  if (user === "loading") {
    return (
      <span aria-hidden className={`glyph-btn ${classes}`}>
        <Heart className={`icon-xl animate-pulse ${idle_ink}`} />
      </span>
    );
  }

  if (!user) {
    return (
      <Tooltip
        tip={
          <Content className="text-sm">
            Login to save your favorites
            <Arrow />
          </Content>
        }
        trigger="child"
      >
        <Link
          to={login_url(pathname + search)}
          aria-label="Add to favorites"
          className={`glyph-btn ${focus_ring} ${classes}`}
        >
          <Heart aria-hidden className={`icon-xl ${idle_ink}`} />
        </Link>
      </Tooltip>
    );
  }

  const is_bookmarked = user.bookmarks.some((b) => b.id === npo.id);

  return (
    <Tooltip
      tip={
        !is_bookmarked ? (
          <Content className="text-sm">
            Add to favorites
            <Arrow />
          </Content>
        ) : null
      }
    >
      <button
        type="button"
        disabled={pending}
        aria-label="Add to favorites"
        aria-pressed={is_bookmarked}
        className={`glyph-btn disabled:text-gray-11 ${focus_ring} ${classes}`}
        onClick={async () => {
          set_saved_here(!is_bookmarked);
          set_pending(true);
          await toggle_or_say(npo, user, is_bookmarked, toggle_bookmark);
          set_pending(false);
        }}
      >
        {/* keyed, so the filled heart is a new node and can pop in */}
        <Heart
          key={String(is_bookmarked)}
          aria-hidden
          className={`icon-xl ${
            is_bookmarked ? "fill-destructive text-destructive" : ""
          } ${is_bookmarked && saved_here ? POP_IN : ""}`}
        />
      </button>
    </Tooltip>
  );
}

/** the glyph in the brand primary, and its hover step. set on the svg, so the
 * registry button's own gray inks don't fight it. accent-10 is the step
 * --primary-hover names: theme.css maps no `--color-primary-hover`, so the
 * named class draws nothing. a registry gap: the bare icon button has no
 * brand-ink variant */
export const BARE_INK = "[&>svg]:text-primary hover:[&>svg]:text-accent-10";

interface IBareBookmarkBtn {
  npo: INpoBookmark;
}

/** the favorite as the registry's bare 16px glyph, for a bar whose text is
 * 16px. signed out it takes the viewer to log in; saved, it is the pressed
 * toggle the registry draws (filled glyph), both states in the brand primary */
export function BareBookmarkBtn({ npo }: IBareBookmarkBtn) {
  const { user, toggle_bookmark } = use_user();
  const [pending, set_pending] = useState(false);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();

  if (user === "loading") {
    return (
      <BareIconButton
        aria-label={`Favorite ${npo.name}`}
        aria-disabled
        icon={<Heart />}
        size="sm"
        tip={false}
        classes={BARE_INK}
      />
    );
  }

  if (!user) {
    return (
      <BareIconButton
        aria-label="Log in to save your favorites"
        icon={<Heart />}
        size="sm"
        classes={BARE_INK}
        onClick={() => navigate(login_url(pathname + search))}
      />
    );
  }

  const is_bookmarked = user.bookmarks.some((b) => b.id === npo.id);
  return (
    <BareIconButton
      // one name true in both states: aria-pressed says whether it is saved
      aria-label={`Favorite ${npo.name}`}
      aria-pressed={is_bookmarked}
      icon={<Heart />}
      size="sm"
      classes={BARE_INK}
      is_loading={pending}
      onClick={async () => {
        set_pending(true);
        await toggle_or_say(npo, user, is_bookmarked, toggle_bookmark);
        set_pending(false);
      }}
    />
  );
}
