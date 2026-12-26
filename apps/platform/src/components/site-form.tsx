import { ContentLoader } from "@better-giving/ui";
import { useEffect, useRef, useState } from "react";
import { post_target } from "./donation/common/parent-origin";
import { ACK_TYPE } from "./donation/common/redirect";

/** the frame's height until the site's form says its own */
const START_HEIGHT = 524;

interface ISiteForm {
  /** the address of the form on the nonprofit's hosted site */
  url: string;
  /** the old form's id, or the nonprofit's for the widget; every message both
   * ways names it */
  embed_id: string;
  /** the nonprofit's name */
  name: string;
  /** origin of the page framing this one, when its embed script told us */
  host_origin?: string;
}

/**
 * the hosted site's form, on an address nonprofits pasted into their websites.
 *
 * framed here, not redirected to: `allow="payment"` on the frame around this
 * page covers this page's origin alone, so apple pay and google pay are lost on
 * a redirect to the site's, and kept when this page passes the permission on.
 *
 * the site's form talks to this page as it would to `form-embed.js`, and this
 * page passes its height and thank-you page address to the nonprofit's page.
 */
export function SiteForm({ url, embed_id, name, host_origin }: ISiteForm) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, set_src] = useState<string>();
  const [height, set_height] = useState(START_HEIGHT);
  const [drawn, set_drawn] = useState(false);

  useEffect(() => {
    const site = new URL(url);
    const framed = window.parent !== window;

    const to_host = (msg: object) =>
      window.parent.postMessage(
        { ...msg, form_id: embed_id },
        post_target(host_origin)
      );
    const ack = () =>
      frame.current?.contentWindow?.postMessage(
        { type: ACK_TYPE, form_id: embed_id },
        site.origin
      );

    const on_message = (e: MessageEvent) => {
      if (e.data?.form_id !== embed_id) return;
      const { type } = e.data;

      if (framed && e.source === window.parent) {
        if (type === ACK_TYPE) ack();
        return;
      }
      if (e.source !== frame.current?.contentWindow) return;
      if (e.origin !== site.origin) return;

      if (type === "resize") {
        set_height(e.data.height);
        set_drawn(true);
        if (framed) to_host({ type, height: e.data.height });
      }
      if (type === "redirect") {
        const { redirect_url } = e.data;
        if (framed) return to_host({ type, redirect_url });
        // opened as a page of its own, so there is no host to ask. a script
        // url would run on this origin
        if (!/^https?:\/\//i.test(redirect_url)) return;
        ack();
        window.location.href = redirect_url;
      }
    };
    window.addEventListener("message", on_message);

    // until told, `form-embed.js` leaves its frame at the height set on its
    // container, or at the browser's 150px when none is set
    if (framed) to_host({ type: "resize", height: START_HEIGHT });

    // loaded only once this page listens: the form says its height as it draws
    site.searchParams.set("parent_origin", window.location.origin);
    site.searchParams.set("embed", embed_id);
    set_src(site.href);

    return () => window.removeEventListener("message", on_message);
  }, [url, embed_id, host_origin]);

  return (
    // no ground on a nonprofit's page (src/index.css)
    <div className="relative w-full" data-surfaces="embed" style={{ height }}>
      {src && (
        <iframe
          ref={frame}
          src={src}
          title={`Donate to ${name}`}
          allow="payment; clipboard-write"
          className="block size-full border-0"
          onLoad={() => set_drawn(true)}
        />
      )}
      {!drawn && <ContentLoader className="absolute inset-0" />}
    </div>
  );
}
