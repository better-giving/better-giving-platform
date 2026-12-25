/** the route-load line: 2px of --primary across the top of the nearest
 *  positioned ancestor (the top bar), above everything; `Highlight` under
 *  forced colors, which would paint the fill `Canvas`. the app drives
 *  `value`: 5 when a navigation starts, creeping toward 95 while it runs,
 *  100 when it lands, then the line itself is removed. at 100 it fades over
 *  --duration-slow; between values it grows over the same speed, and steps
 *  under `prefers-reduced-motion`. a bar with nothing else to draw does not
 *  draw, so in an app shell the page places this as a direct child of its
 *  content: the shell pins it across the top of the page column.
 *
 *  its own file, importing nothing: a page that draws only the line loads no
 *  top bar, menu or avatar. */
export function RouteProgress({
  value,
  label = "Loading page",
}: {
  value: number;
  /** the line's name. @default "Loading page" */
  label?: string;
}) {
  const now = Math.round(Math.min(100, Math.max(0, value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now}
      data-done={now === 100 || undefined}
      data-route-progress=""
      className="pointer-events-none absolute inset-x-0 inset-bs-0 z-top block-0.5 transition-opacity duration-slow ease-linear data-done:opacity-0"
    >
      <div
        className="block-full origin-left bg-primary transition-[scale] duration-slow ease-linear rtl:origin-right forced-colors:bg-[color:Highlight]"
        style={{ scale: `${now / 100} 1` }}
      />
    </div>
  );
}
