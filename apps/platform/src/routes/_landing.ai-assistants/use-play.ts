import { type PointerEvent, type RefObject, useEffect } from "react";

const steps = Array.from({ length: 21 }, (_, i) => i / 20);

const moves_in = (picture: Element) => picture.getAnimations({ subtree: true });

/** the css plays the picture as the page loads. where too little of it is in
 *  view then, this holds it at its start until there is more. only the
 *  observer's own report holds it, so a picture is never left waiting on an
 *  observer that doesn't run. returns a handler that plays it again on hover.
 *  with motion reduced there are no animations, and both do nothing */
export function use_play(picture: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!picture.current) return;
    const moves = moves_in(picture.current);
    if (moves.length === 0) return;

    let first = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((e) =>
            e.target === picture.current ? third_seen(e) : e.isIntersecting
          )
        ) {
          for (const m of moves) if (m.playState === "paused") m.play();
          return observer.disconnect();
        }
        if (!first) return;
        first = false;
        // words that are already there don't vanish again
        const shows_at = moves[0].effect?.getTiming().delay ?? 0;
        if (Number(moves[0].currentTime) >= shows_at) {
          return observer.disconnect();
        }
        for (const m of moves) {
          m.pause();
          m.currentTime = 0;
        }
      },
      { threshold: steps }
    );
    observer.observe(picture.current);
    // on a short phone the page opens with less than a third in view. it still
    // plays if that reaches the first words, or the reader sees a blank screen
    const { effect } = moves[0];
    if (effect instanceof KeyframeEffect && effect.target) {
      observer.observe(effect.target);
    }
    return () => observer.disconnect();
  }, [picture]);

  return (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse") return;
    const moves = moves_in(e.currentTarget);
    if (moves.some((m) => m.playState !== "finished")) return;
    for (const m of moves) m.play();
  };
}

/** a third of it, or of the window where the picture is the taller */
function third_seen({
  intersectionRect,
  boundingClientRect,
  rootBounds,
}: IntersectionObserverEntry) {
  const room = rootBounds?.height ?? window.innerHeight;
  return (
    intersectionRect.height > Math.min(boundingClientRect.height, room) / 3
  );
}
