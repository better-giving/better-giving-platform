// the photo links' time limits that the sweep in `./keys` needs, apart from
// `./photo-links`: the partner api's worker loads `./keys` but can't load what
// `./photo-links` reaches (the site's own secrets, `$/env-site`)

/** how long past its expiry the page of a classic link still shows the photo
 * it saved, and how long past its expiry the sweep keeps one that saved
 * nothing */
export const PHOTO_LINK_KEEP_MS = 24 * 60 * 60 * 1000;
/** how long Platform waits on a hosted site's photo endpoint */
export const HOSTED_UPLOAD_TIMEOUT_MS = 25_000;
/** how long past its expiry a hosted link's upload can still be finishing: a
 * link claimed just before expiry is answered within the upload timeout, plus
 * a margin for the write that records it. the sweep keeps an unsaved hosted
 * link at least this long past its expiry, or past its claim once claimed */
export const HOSTED_UPLOAD_WINDOW_MS = HOSTED_UPLOAD_TIMEOUT_MS + 60_000;
