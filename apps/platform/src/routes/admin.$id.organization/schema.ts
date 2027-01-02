import type { ImageMIMEType } from "@better-giving/ui";
import * as v from "valibot";
import type { ImgSpec } from "#/components/img-editor";
import { upload_value } from "#/components/upload/types";
import { richtext_content } from "#/types/components";
import {
  $,
  $req,
  https_url,
  org_designation,
  org_slug,
  reg_number,
  social_media_urls,
} from "@/npo/schema";

/** a dashed u.s. ein normalized to its nine digits, or any valid
 * registration number */
export const org_reg_number = v.union([
  v.pipe(
    $,
    v.regex(/^\d{2}-\d{7}$/),
    v.transform((x) => x.replace("-", ""))
  ),
  reg_number,
]);

export const VALID_MIME_TYPES: ImageMIMEType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
];

export const MAX_CHARS = 4000;

export const logoSpec: ImgSpec = {
  types: VALID_MIME_TYPES,
  aspect: [1, 1],
  max_size: 4e6,
};
export const bannerSpec: ImgSpec = {
  types: VALID_MIME_TYPES,
  aspect: [4, 1],
  max_size: 4e6,
};

export const schema = v.object({
  logo: upload_value({ required: true }),
  name: $req,
  registration_number: org_reg_number,
  endow_designation: org_designation,
  hq_country: $req,
  slug: org_slug,
  url: v.optional(https_url()),
  street_address: v.optional($),
  active_in_countries: v.array($),
});

export type FV = v.InferInput<typeof schema>;

/** the controls, in the order the form renders them — `trigger`'s
 * focus-on-error walks this order, not the order they register in. the legal
 * name is text, not a control */
export const fields = [
  "logo",
  "registration_number",
  "endow_designation",
  "hq_country",
  "slug",
  "url",
  "street_address",
  "active_in_countries",
] as const satisfies (keyof FV)[];

/** the Better Giving Page section, the socials and the publish switch */
export const profile_schema = v.object({
  overview: richtext_content({ maxChars: MAX_CHARS, required: true }),
  tagline: v.pipe($req, v.maxLength(140, "max length is 140 chars")),
  image: upload_value({ required: true }),
  social_media_urls: social_media_urls,
  published: v.boolean(),
});

export type ProfileFV = v.InferInput<typeof profile_schema>;
