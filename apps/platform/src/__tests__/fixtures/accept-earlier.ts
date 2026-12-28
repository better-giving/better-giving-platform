/** leaves the cookie that accepting on an earlier visit leaves */
export const accept_earlier = (
  categories = [
    "necessary",
    "analytics",
    "advertisement",
    "functionality",
    "security",
    "tracking",
  ]
) => {
  const at = new Date().toISOString();
  const answer = {
    categories,
    services: {},
    revision: 0,
    consentId: "earlier-visit",
    consentTimestamp: at,
    lastConsentTimestamp: at,
  };
  // oxlint-disable-next-line unicorn/no-document-cookie -- the library reads this cookie
  document.cookie = `cc_cookie=${encodeURIComponent(JSON.stringify(answer))}; path=/`;
};
