import { UNSAFE_ErrorResponseImpl as ErrorResponseImpl } from "react-router";

/** what React Router throws from `serverAction()` when Cloudflare answers the
 * `.data` request with its 403 HTML: a route error response whose `data` is the
 * page. the challenge markup is trimmed from a live Managed Challenge page. */
export const cf_challenge = () =>
  new ErrorResponseImpl(
    403,
    "",
    `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><script>(function(){window._cf_chl_opt = {cType: 'managed'};var a = document.createElement('script');a.src = '/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1';document.getElementsByTagName('head')[0].appendChild(a);}());</script></body></html>`
  );

/** a Cloudflare block page: also a 403, but no challenge was offered */
export const cf_block = () =>
  new ErrorResponseImpl(
    403,
    "",
    `<!DOCTYPE html><html lang="en-US"><head><title>Attention Required! | Cloudflare</title></head><body><h1>Sorry, you have been blocked</h1></body></html>`
  );
