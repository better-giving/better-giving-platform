import { href } from "react-router";
import { CAMPAIGN_SLUG_MAX } from "@/campaign";

const EDGES = /^[-.]+|[-.]+$/g;

/** the link segment a campaign name suggests, kept inside `campaign_slug`'s
 * charset, length and dot rules. an all-digit name still comes out id-like and
 * is left for the schema to refuse. */
export function link_from_name(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\-._~]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(EDGES, "")
    .slice(0, CAMPAIGN_SLUG_MAX)
    .replace(EDGES, "");
}

/** the public campaign link up to and including the slash before its slug */
export function campaign_link_base(origin: string, org: string) {
  return `${origin}${href("/org/:org", { org })}/`;
}
