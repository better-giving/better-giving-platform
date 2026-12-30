import { to_usd } from "@better-giving/ui/helpers";
import { data, href } from "react-router";
import { safeParse } from "valibot";
import { get_session } from "#/.server/auth";
import { can_preview } from "#/.server/can-preview";
import {
  campaign_thanks_cookie,
  donations_cookie,
  type ICampaignThanksCookie,
  type IDonationIntentExpiries,
} from "#/.server/cookie";
import { moved } from "#/helpers/moved";
import { snap } from "@/helpers/decimal";
import { resp } from "@/helpers/https";
import { frequency } from "@/schemas";
import {
  campaign_accepts,
  campaign_donation_owned_by_email,
  campaign_donor_count,
  campaign_owned_donation_id,
  campaign_public,
  campaign_repeat_donor,
  campaign_thanks_donation,
  type ICampaignThanksDonation,
} from "$/pg/queries/campaign";
import { npo_get } from "$/pg/queries/npo";
import { reg_public_ein } from "$/pg/queries/registration";
import { sc_for_public } from "$/pg/queries/supporter-campaign";
import type { Route } from "./+types/route";

/** a preview of an unpublished owner or a donor-specific thank-you response
 * stays out of shared caches; the public page keeps whatever cache it has */
const PRIVATE = { "cache-control": "private, no-store" };

/** query params carried by a post-donation return bounce or stripe redirect,
 * stripped via a 303 redirect so donor details and payment ids never sit in
 * the page address, session history or referrer */
const RETURN_PARAMS = [
  "thanks",
  "donation_id",
  "donation_amount",
  "donation_currency",
  "donor_name",
  "payment_method",
  "redirect_status",
  "payment_intent",
  "payment_intent_client_secret",
  "setup_intent",
  "setup_intent_client_secret",
  "source_type",
] as const;

// a return can land before the row leaves created
const OPEN_STATUSES = new Set(["created", "intent", "confirmed"]);

export const headers: Route.HeadersFunction = ({
  loaderHeaders,
  errorHeaders,
}) => {
  const h = new Headers();
  const src = errorHeaders ?? loaderHeaders;
  const cc = src.get("cache-control");
  if (cc) h.set("cache-control", cc);
  for (const cookie of src.getSetCookie()) {
    h.append("set-cookie", cookie);
  }
  return h;
};

function prefill_amount(raw: string | null) {
  if (!raw) return;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return;
  return String(n);
}

const has_return_params = (url: URL) =>
  RETURN_PARAMS.some((k) => url.searchParams.has(k));

function clean_return_target(pathname: string, url: URL): string {
  const clean = new URLSearchParams(url.search);
  for (const k of RETURN_PARAMS) clean.delete(k);
  const qs = clean.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

function format_thanks(row: ICampaignThanksDonation): {
  thanks_amount: string | null;
  thanks_name: string | null;
} {
  const total = snap(
    row.amount_base + row.amount_tip + row.amount_fee_allowance
  );
  if (!Number.isFinite(total) || total <= 0) {
    return { thanks_amount: null, thanks_name: null };
  }
  const currency = row.currency.trim();
  const usd = currency === "" || currency.toUpperCase() === "USD";
  const name = row.donor_name?.trim() ?? "";
  return {
    thanks_amount: usd ? to_usd(total) : `${total} ${currency}`,
    thanks_name:
      name === "" || name.toLowerCase() === "anonymous" ? "You" : name,
  };
}

/** usd preview for a gift that can still settle: `amount_base / upusd`, net of
 * tip and donor-covered fee. settled, failed, cancelled and refunded rows add
 * nothing here. */
function unsettled_base_usd(row: ICampaignThanksDonation): number | null {
  if (!OPEN_STATUSES.has(row.status)) return null;
  if (!Number.isFinite(row.upusd) || row.upusd <= 0) return null;
  if (!Number.isFinite(row.amount_base) || row.amount_base <= 0) return null;
  const usd = row.amount_base / row.upusd;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

async function read_thanks_cookie(
  request: Request,
  campaign_id: string
): Promise<ICampaignThanksCookie | null> {
  const raw = await campaign_thanks_cookie.parse(request.headers.get("cookie"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Partial<ICampaignThanksCookie>;
  return candidate.campaign_id === campaign_id
    ? (candidate as ICampaignThanksCookie)
    : null;
}

async function unexpired_intent_ids(request: Request): Promise<string[]> {
  const raw: IDonationIntentExpiries | null = await donations_cookie.parse(
    request.headers.get("cookie")
  );
  if (!raw || typeof raw !== "object") return [];
  const now_ms = Date.now();
  return Object.entries(raw)
    .filter(([, exp]) => typeof exp === "number" && exp >= now_ms)
    .sort(([, a], [, b]) => b - a)
    .map(([id]) => id);
}

export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  const campaign = await campaign_public(params.org, params.campaign);
  if (!campaign || campaign.owner_npo_id == null) throw resp.status(404);
  // a published owner with a slug lives at it, and a campaign at its stored
  // slug: the owner's id url, and either slug in another case (the lookup
  // matches case-insensitively), are aliases. an unpublished owner's slug stays
  // out of this public, cached redirect
  const org_slug = campaign.owner_published ? campaign.owner_slug : null;
  const returning = has_return_params(url);
  if (
    !returning &&
    org_slug &&
    (params.org !== org_slug || params.campaign !== campaign.slug)
  ) {
    // a slug edited to change only its case would turn a long-cached
    // redirect into a loop, so a case-only variant is cached for a minute
    const case_only =
      params.org.toLowerCase() === org_slug.toLowerCase() &&
      params.campaign.toLowerCase() === campaign.slug.toLowerCase();
    throw moved(
      `${href("/org/:org/:campaign", { org: org_slug, campaign: campaign.slug })}${url.search}`,
      case_only ? "public, max-age=60, s-maxage=60" : undefined
    );
  }
  // the campaign page follows its owner: an unpublished owner's pages show only
  // to its own admins and to platform admins, as `/org/:org` does
  const preview = campaign.owner_published === false;
  if (preview && !(await can_preview(request, campaign.owner_npo_id))) {
    throw new Response(null, { status: 404, headers: PRIVATE });
  }

  const canonical_path = href("/org/:org/:campaign", {
    org: org_slug ?? params.org,
    campaign: campaign.slug,
  });

  if (returning) {
    const redirect_failed =
      url.searchParams.get("redirect_status")?.trim() === "failed";
    const redirect_headers = new Headers(PRIVATE);
    redirect_headers.set("location", clean_return_target(canonical_path, url));

    if (redirect_failed) {
      redirect_headers.append(
        "set-cookie",
        await campaign_thanks_cookie.serialize({
          campaign_id: campaign.id,
          failed: true,
        } satisfies ICampaignThanksCookie)
      );
    } else {
      const owned_ids = await unexpired_intent_ids(request);
      const param_id = url.searchParams.get("donation_id")?.trim() ?? "";
      let matched_id: string | null = null;
      if (param_id) {
        if (owned_ids.includes(param_id)) {
          matched_id = await campaign_owned_donation_id(campaign.id, [
            param_id,
          ]);
        } else {
          const { user } = await get_session(request);
          if (
            user?.email &&
            (await campaign_donation_owned_by_email(
              campaign.id,
              param_id,
              user.email
            ))
          ) {
            matched_id = param_id;
          }
        }
      } else if (owned_ids.length > 0) {
        matched_id = await campaign_owned_donation_id(campaign.id, owned_ids);
      }

      if (matched_id) {
        redirect_headers.append(
          "set-cookie",
          await campaign_thanks_cookie.serialize({
            campaign_id: campaign.id,
            donation_id: matched_id,
          } satisfies ICampaignThanksCookie)
        );
      } else if (await read_thanks_cookie(request, campaign.id)) {
        redirect_headers.append(
          "set-cookie",
          await campaign_thanks_cookie.serialize("", { maxAge: 0 })
        );
      }
    }

    throw new Response(null, { status: 303, headers: redirect_headers });
  }

  const thanks_cookie = await read_thanks_cookie(request, campaign.id);
  const gift_failed = thanks_cookie?.failed === true;
  const thanks_id =
    !gift_failed && typeof thanks_cookie?.donation_id === "string"
      ? thanks_cookie.donation_id.trim()
      : "";

  const [npo, donor_count, registration, supporter, thanks_row, thanks_repeat] =
    await Promise.all([
      npo_get(campaign.owner_npo_id),
      campaign_donor_count(campaign.id),
      reg_public_ein(campaign.owner_npo_id),
      sc_for_public(campaign.id),
      thanks_id ? campaign_thanks_donation(campaign.id, thanks_id) : null,
      thanks_id ? campaign_repeat_donor(campaign.id, thanks_id) : false,
    ]);
  if (!npo || npo.active === false) throw resp.status(404);

  const thanks = thanks_row
    ? format_thanks(thanks_row)
    : { thanks_amount: null, thanks_name: null };
  const thanks_settled = thanks_row?.status === "settled";
  const thanks_usd = thanks_row ? unsettled_base_usd(thanks_row) : null;

  const amount = prefill_amount(url.searchParams.get("amount"));
  const freq_raw = url.searchParams.get("frequency");
  const freq_parsed = safeParse(frequency, freq_raw);
  // a supporter campaign stores neither: it takes gifts as its nonprofit does
  const donate_methods = campaign.donate_methods ?? npo.donate_methods ?? null;
  const donate_frequencies =
    campaign.donate_frequencies ?? npo.donate_frequencies ?? null;
  const offered = donate_frequencies ?? ["one-time"];
  const frequency_ok =
    freq_parsed.success && offered.includes(freq_parsed.output)
      ? freq_parsed.output
      : undefined;
  const monthly_default =
    campaign.campaign_type === "monthly" && offered.includes("monthly")
      ? "monthly"
      : undefined;

  const { user } = await get_session(request);
  const now = new Date();
  const clear_thanks = gift_failed || (thanks_cookie != null && !thanks_row);
  let res_headers: Headers | undefined;
  if (preview || thanks_cookie != null) {
    res_headers = new Headers(PRIVATE);
    if (clear_thanks) {
      res_headers.append(
        "set-cookie",
        await campaign_thanks_cookie.serialize("", { maxAge: 0 })
      );
    }
  }

  return data(
    {
      campaign: { ...campaign, donate_methods, donate_frequencies },
      npo: {
        id: npo.id,
        name: npo.name,
        donor_address_required: npo.donor_address_required ?? false,
        hide_bg_tip: npo.hide_bg_tip,
        url: npo.url,
        ein: registration?.ein ?? null,
        // what the profile labels "EIN" when no approved 501(c)(3) ein backs it
        registration_number: npo.registration_number,
        hq_country: npo.hq_country,
      },
      closed: !campaign_accepts(campaign, now),
      started_by: supporter?.supporter_name ?? null,
      // who ended it and what they wrote stay between the supporter and the
      // nonprofit; the page states only the date
      ended_at: supporter?.ended_at ?? null,
      now: now.toISOString(),
      base_url: url.origin,
      // the stored slugs, never the casing the visitor typed
      canonical: `${url.origin}${canonical_path}`,
      prefill_amount_usd: amount,
      prefill_frequency: frequency_ok ?? monthly_default,
      donor_count,
      thanks_amount: thanks.thanks_amount,
      thanks_name: thanks.thanks_name,
      thanks_receipt:
        thanks.thanks_amount && thanks_row
          ? `/donations/${encodeURIComponent(thanks_row.id)}`
          : null,
      gift_failed,
      thanks_usd,
      thanks_settled,
      thanks_repeat,
      user: user
        ? {
            email: user.email,
            first_name: user.first_name,
            last_name: user.last_name,
          }
        : undefined,
    },
    res_headers ? { headers: res_headers } : undefined
  );
};
