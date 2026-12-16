import type { X509Certificate } from "node:crypto";

// workerd exposes the GMT strings but not Node's Date getters. An unreadable
// bound parses to NaN and fails the comparison, including on a cache hit.
export function is_current(
  cert: Pick<X509Certificate, "validFrom" | "validTo">,
  now = Date.now()
) {
  return Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo);
}
