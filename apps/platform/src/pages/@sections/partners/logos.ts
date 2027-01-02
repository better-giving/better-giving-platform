import { static_url } from "@/constants/urls";

// CDN logo ids omitted from the 1..N partner sequence (8 is not a member)
const EXCLUDED_PARTNER_IDS = new Set([8]);

export const partner_logos = (max_id: number) =>
  Array.from({ length: max_id }, (_, i) => i + 1)
    .filter((id) => !EXCLUDED_PARTNER_IDS.has(id))
    .map((id) => ({
      id,
      url: static_url(`partners/${id}.webp`),
    }));
