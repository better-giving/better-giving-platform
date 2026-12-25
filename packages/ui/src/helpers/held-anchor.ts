/** where an open part's trigger stands: its box in the window, how far each
 *  scroller around it is scrolled and can be, and the window's size */
export type AnchorReading = {
  box: { x: number; y: number; width: number; height: number };
  scrollers: { x: Scroll; y: Scroll }[];
  view: { x: number; y: number };
};
type Scroll = { at: number; most: number };

/** one axis: how far the page has moved the trigger from under the part, and
 *  the last such move, until a scroll follows it */
type Held = { owed: number; latest: number };
const still: Held = { owed: 0, latest: 0 };

/** the box to place an open part by, at each reading of its trigger, so the
 *  part holds its place in the window while the page around the trigger
 *  changes. it still follows the reader's scroll, and goes back to the trigger
 *  when the window changes size. two scrolls are not the reader's, and the part
 *  stays through both: the one a browser adds to keep the content in view, as
 *  far as the page moved and at the same time or just after, and the one that
 *  pulls a page left shorter back to its new end. */
export function held_anchor() {
  let was: AnchorReading | null = null;
  let held = { x: still, y: still };
  return (now: AnchorReading) => {
    const before = was;
    was = now;
    if (before?.view.x !== now.view.x || before.view.y !== now.view.y)
      held = { x: still, y: still };
    else
      held = {
        x: follow(held.x, before, now, "x"),
        y: follow(held.y, before, now, "y"),
      };
    return {
      ...now.box,
      x: now.box.x - held.x.owed,
      y: now.box.y - held.y.owed,
    };
  };
}

/** safari scrolls past a page's end and springs back: that stretch moves the
 *  page, and is no scroll to follow */
const in_page = ({ at, most }: Scroll) => Math.min(at, most);

function follow(
  { owed, latest }: Held,
  was: AnchorReading,
  now: AnchorReading,
  axis: "x" | "y"
): Held {
  const moved = now.box[axis] - was.box[axis];
  let scrolled = 0;
  let pulled = 0;
  now.scrollers.forEach((s, i) => {
    const at = in_page(s[axis]);
    const { most } = s[axis];
    const before = was.scrollers[i];
    const from = before ? in_page(before[axis]) : at;
    scrolled += at - from;
    if (from > most + 1 && at > most - 1) pulled += at - from;
  });
  // what the page moved the trigger by, the scrolls taken out
  const shift = moved + scrolled;
  const last = Math.abs(shift) < 1 ? latest : shift;
  const rest = scrolled - pulled;
  const browsers = last !== 0 && Math.abs(rest - last) < 1;
  return {
    owed: owed + moved + (browsers ? 0 : rest),
    latest: rest === 0 ? last : 0,
  };
}

/** how much of a scroller shows at once. the page's own `clientHeight` keeps
 *  its size when android chrome hides the address bar and shows more of it */
const height_of = (el: Element) =>
  el === document.scrollingElement
    ? Math.max(el.clientHeight, window.visualViewport?.height ?? 0)
    : el.clientHeight;

export function read_anchor(trigger: Element): AnchorReading {
  const { x, y, width, height } = trigger.getBoundingClientRect();
  const scrollers: AnchorReading["scrollers"] = [];
  for (let el = trigger.parentElement; el; el = el.parentElement)
    scrollers.push({
      x: { at: el.scrollLeft, most: el.scrollWidth - el.clientWidth },
      y: {
        at: el.scrollTop,
        most: Math.max(0, el.scrollHeight - height_of(el)),
      },
    });
  return {
    box: { x, y, width, height },
    scrollers,
    view: { x: window.innerWidth, y: window.innerHeight },
  };
}
