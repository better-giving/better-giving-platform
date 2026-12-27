import { site_domain } from "../env";

/** first labels a hosted site may never take: hostnames the platform, its mail
 * and its tooling use or keep, plus the first label of a deeper host the
 * hosting layer serves under */
export const RESERVED_LABELS: readonly string[] = [
  "amazon-ses-spf",
  "app",
  "blackhistorymonth",
  "bounce-zem",
  "cadence-demo",
  "calendar",
  "connect",
  "design",
  "developer",
  "donate",
  "intercom",
  "logevity",
  "mail",
  "mentalhealth",
  "nonprofits",
  "oauth",
  "oss",
  "p5u2moxmnao4",
  "restore-earth",
  "send",
  "staging-2",
  "staging-3",
  "test",
  "ukraine",
  "v2",
  "wp-blog",
  "www",
  "ap-api",
  "apes-api",
  "assets",
  "assets-preview",
  "church",
  "team",
  "api",
  "admin",
  "status",
  "staging",
  "preview",
  "cdn",
  "help",
  "blog",
  // first labels of deeper hosts
  "outbound",
  "rsend",
  // the hosted sites' sign-in broker and mail hosts
  "auth",
  "cf-bounce",
  "notify",
  // kept for the platform's own hosts
  "connector",
  "docs",
];

const RESERVED = new Set(RESERVED_LABELS);

/** the hostname for a hosted site label under the configured domain */
export const site_host = (label: string) => `${label}.${site_domain}`;

export const LABEL_MIN = 3;
export const LABEL_MAX = 30;

/** the rule the `hosted_sites.label` check repeats, for a label that is
 * already one piece: no reserved word, no leading `xn--`, not all digits */
export const is_valid_label = (label: string): boolean =>
  label.length >= LABEL_MIN &&
  label.length <= LABEL_MAX &&
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(label) &&
  !/^[0-9]+$/.test(label) &&
  !label.startsWith("xn--") &&
  !RESERVED.has(label);

/** one lower-case label out of free text: anything but a letter or digit
 * becomes a hyphen, hyphens collapse and leave the edges, and the cut at the
 * maximum never ends on one. null when nothing usable is left */
export function slugify(text: string | null | undefined): string | null {
  // a leading `xn--` cannot survive the hyphen collapse
  const flat = (text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!flat) return null;
  return trim(flat.slice(0, LABEL_MAX));
}

const trim = (s: string) => s.replace(/-+$/, "");

/** `base`, then `base-2`, `base-3`, … each within the maximum. a base that is
 * reserved, short or all digits is skipped itself and begins at `-2` */
export function* label_candidates(base: string): Generator<string> {
  if (is_valid_label(base)) yield base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const cut = trim(base.slice(0, LABEL_MAX - suffix.length));
    const label = `${cut}${suffix}`;
    if (is_valid_label(label)) yield label;
  }
}

export interface ILabelSource {
  npo_id: number;
  slug: string | null;
  name: string;
}

/** the label to try first: the slug's, else the name's, else `np-<npo_id>` */
export function label_base(src: ILabelSource): string {
  return slugify(src.slug) ?? slugify(src.name) ?? `np-${src.npo_id}`;
}

/** the first candidate `taken` does not hold */
export function pick_label(
  src: ILabelSource,
  taken: (label: string) => boolean
): string {
  for (const label of label_candidates(label_base(src))) {
    if (!taken(label)) return label;
  }
  throw new Error("unreachable: candidates never end");
}
