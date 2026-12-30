import { to_usd } from "@better-giving/ui/helpers";
import { data, href, redirect } from "react-router";
import { safeParse } from "valibot";
import { get_session } from "#/.server/auth";
import { can_preview } from "#/.server/can-preview";
import {
  campaign_return_cookie,
  campaign_thanks_cookie,
  donations_cookie,
  type ICampaignReturnCookie,
  type ICampaignThanksCookie,
  type IDonationIntentExpiries,
} from "#/.server/cookie";
import { RETURN_PARAMS } from "#/components/donation/common/return-url";
import { moved } from "#/helpers/moved";
import { to_from } from "@/donations/helpers";
import { donor_fv_init } from "@/donations/schema";
import { snap } from "@/helpers/decimal";
import { resp } from "@/helpers/https";
import { frequency } from "@/schemas";
import {
  campaign_accepts,
  campaign_donation_owned_by_email,
  campaign_donor_count,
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
const PRIVATE_RETURN = { ...PRIVATE, "referrer-policy": "no-referrer" };

// a return can land before the row leaves created
const OPEN_STATUSES = new Set(["created", "intent", "confirmed"]);
const PAYPAL_PLACEHOLDER = to_from(donor_fv_init).from_name;

export const headers: Route.HeadersFunction = ({
  loaderHeaders,
  errorHeaders,
}) => {
  const h = new Headers();
  const src = errorHeaders ?? loaderHeaders;
  for (const name of ["cache-control", "referrer-policy"]) {
    const value = src.get(name);
    if (value) h.set(name, value);
  }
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
  RETURN_PARAMS.some((k) => k !== "notice" && url.searchParams.has(k));

function clean_return_target(
  pathname: string,
  url: URL,
  notice?: string
): string {
  const clean = new URLSearchParams(url.search);
  for (const k of RETURN_PARAMS) clean.delete(k);
  if (notice) clean.set("notice", notice);
  const qs = clean.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

function format_thanks(
  row: ICampaignThanksDonation,
  crypto_pledge?: number
): {
  thanks_amount: string | null;
  thanks_name: string | null;
} {
  const total =
    crypto_pledge ??
    snap(row.amount_base + row.amount_tip + row.amount_fee_allowance);
  if (!Number.isFinite(total) || total <= 0) {
    return { thanks_amount: null, thanks_name: null };
  }
  const currency = row.currency.trim();
  const usd = currency === "" || currency.toUpperCase() === "USD";
  const name = row.donor_name?.trim() ?? "";
  return {
    thanks_amount: usd ? to_usd(total) : `${total} ${currency}`,
    thanks_name:
      !name || name === PAYPAL_PLACEHOLDER || name.toLowerCase() === "anonymous"
        ? "You"
        : name,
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

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function read_thanks_cookie(
  request: Request,
  campaign_id: string,
  notice: string | null
): Promise<ICampaignThanksCookie | null> {
  if (!notice || !UUID_V4.test(notice)) return null;
  const value: ICampaignThanksCookie | null = await campaign_thanks_cookie(
    notice
  ).parse(request.headers.get("cookie"));
  return value?.notice === notice && value.campaign_id === campaign_id
    ? value
    : null;
}

async function has_grant(request: Request, id: string) {
  const grants: IDonationIntentExpiries | null = await donations_cookie.parse(
    request.headers.get("cookie")
  );
  const expiry = grants?.[id];
  return typeof expiry === "number" && expiry >= Date.now();
}

async function owns_gift(
  request: Request,
  campaign_id: string,
  donation_id: string,
  session?: Awaited<ReturnType<typeof get_session>>
) {
  if (await has_grant(request, donation_id)) return true;
  const { user } = session ?? (await get_session(request));
  return (
    !!user?.email &&
    campaign_donation_owned_by_email(campaign_id, donation_id, user.email)
  );
}

async function return_gift(request: Request, url: URL, campaign_id: string) {
  const marker = url.searchParams.get("thanks");
  if (marker === null) {
    const id = url.searchParams.get("donation_id")?.trim();
    if (!id || !(await owns_gift(request, campaign_id, id))) return;
    const gift = await campaign_thanks_donation(campaign_id, id);
    if (!gift) return;
    return { campaign_id, donation_id: gift.id };
  }
  if (!UUID_V4.test(marker)) return;
  const cookie = campaign_return_cookie(marker);
  const ticket: ICampaignReturnCookie | null = await cookie.parse(
    request.headers.get("cookie")
  );
  // React Router signs the value, so check the marker inside it as well.
  if (
    ticket?.marker === marker &&
    ticket.campaign_id === campaign_id &&
    (await owns_gift(request, campaign_id, ticket.donation_id))
  ) {
    return {
      campaign_id,
      donation_id: ticket.donation_id,
      crypto_pledge: ticket.crypto_pledge,
    };
  }
}

async function return_redirect(
  url: URL,
  pathname: string,
  thanks?: Omit<ICampaignThanksCookie, "notice">
) {
  const headers = new Headers(PRIVATE_RETURN);
  const marker = url.searchParams.get("thanks");
  if (marker && UUID_V4.test(marker)) {
    headers.append(
      "set-cookie",
      await campaign_return_cookie(marker).serialize("", { maxAge: 0 })
    );
  }
  let notice: string | undefined;
  if (thanks) {
    notice = crypto.randomUUID();
    headers.append(
      "set-cookie",
      await campaign_thanks_cookie(notice).serialize({ ...thanks, notice })
    );
  }
  return redirect(clean_return_target(pathname, url, notice), {
    status: 303,
    headers,
  });
}

export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  const campaign = await campaign_public(params.org, params.campaign);
  const returning = has_return_params(url);
  const notice = url.searchParams.get("notice");
  // the campaign page follows its owner: an unpublished owner's pages show only
  // to its own admins and to platform admins, as `/org/:org` does
  const preview = campaign?.owner_published === false;
  if (
    !campaign ||
    campaign.owner_npo_id == null ||
    (preview && !(await can_preview(request, campaign.owner_npo_id)))
  ) {
    if (returning || notice !== null)
      throw await return_redirect(url, url.pathname.replace(/^\/+/, "/"));
    if (preview) throw new Response(null, { status: 404, headers: PRIVATE });
    throw resp.status(404);
  }
  // a published owner with a slug lives at it, and a campaign at its stored
  // slug: the owner's id url, and either slug in another case (the lookup
  // matches case-insensitively), are aliases. an unpublished owner's slug stays
  // out of this public, cached redirect
  const org_slug = campaign.owner_published ? campaign.owner_slug : null;
  const canonical_path = href("/org/:org/:campaign", {
    org: org_slug ?? params.org,
    campaign: campaign.slug,
  });
  if (
    !returning &&
    org_slug &&
    (params.org !== org_slug || params.campaign !== campaign.slug)
  ) {
    const target = canonical_path + url.search;
    if (notice !== null)
      throw redirect(target, { status: 301, headers: PRIVATE_RETURN });
    // a slug edited to change only its case would turn a long-cached
    // redirect into a loop, so a case-only variant is cached for a minute
    const case_only =
      params.org.toLowerCase() === org_slug.toLowerCase() &&
      params.campaign.toLowerCase() === campaign.slug.toLowerCase();
    throw moved(
      target,
      case_only ? "public, max-age=60, s-maxage=60" : undefined
    );
  }

  if (returning) {
    const redirect_failed =
      url.searchParams.get("redirect_status")?.trim() === "failed";
    const notice_data = redirect_failed
      ? { campaign_id: campaign.id, failed: true }
      : await return_gift(request, url, campaign.id);
    throw await return_redirect(url, canonical_path, notice_data);
  }

  const [thanks_cookie, session] = await Promise.all([
    read_thanks_cookie(request, campaign.id, notice),
    get_session(request),
  ]);
  const { user } = session;
  const redirect_failed = thanks_cookie?.failed === true;
  const id = thanks_cookie?.donation_id;
  const thanks_id =
    !redirect_failed &&
    id &&
    (await owns_gift(request, campaign.id, id, session))
      ? id
      : null;

  const [npo, donor_count, registration, supporter, gift, repeat] =
    await Promise.all([
      npo_get(campaign.owner_npo_id),
      campaign_donor_count(campaign.id),
      reg_public_ein(campaign.owner_npo_id),
      sc_for_public(campaign.id),
      thanks_id ? campaign_thanks_donation(campaign.id, thanks_id) : null,
      thanks_id ? campaign_repeat_donor(campaign.id, thanks_id) : false,
    ]);
  if (!npo || npo.active === false) throw resp.status(404);

  const gift_failed = redirect_failed || gift?.status === "failed";
  const thanks_row =
    gift && (gift.status === "settled" || OPEN_STATUSES.has(gift.status))
      ? gift
      : null;
  const thanks = thanks_row
    ? format_thanks(thanks_row, thanks_cookie?.crypto_pledge)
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

  const now = new Date();
  let res_headers: Headers | undefined;
  if (preview || notice !== null) {
    res_headers = new Headers(notice !== null ? PRIVATE_RETURN : PRIVATE);
    if (thanks_cookie && (gift_failed || !thanks_row)) {
      res_headers.append(
        "set-cookie",
        await campaign_thanks_cookie(thanks_cookie.notice).serialize("", {
          maxAge: 0,
        })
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
      thanks_repeat: !!thanks_row && repeat,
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
