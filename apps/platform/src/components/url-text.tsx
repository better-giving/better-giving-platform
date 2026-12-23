import { Fragment } from "react";

/** a slash offers no line break of its own; one after each lets a wrap fall
 *  between path segments first */
export function break_at_slashes(url: string) {
  const parts = url.split("/");
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </Fragment>
  ));
}

/** an address shown as text: monospaced on a filled chip, so it stands apart
 *  from the sentence and doesn't pass for a link. `not-prose` keeps the
 *  typography plugin's bold and backticks off it */
export function UrlText({ url }: { url: string }) {
  return (
    <code className="not-prose rounded bg-gray-3 px-1.5 py-0.5 font-mono text-[0.875em] text-gray-12 not-italic wrap-anywhere">
      {break_at_slashes(url)}
    </code>
  );
}
