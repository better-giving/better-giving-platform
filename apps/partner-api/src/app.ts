// the partner api: every /api/partner/v1/* endpoint, on a worker of its own
// (workers/app.ts), so a new copy of it starts without loading the site's pages.
// app-imports.test.ts keeps it that way: nothing here may reach apps/platform or
// a component.
import { Hono } from "hono";
import { no_endpoint } from "@/helpers/api-error";
import { setup_sentry } from "$/errors/sentry-setup";
import {
  type IPartnerArgs,
  type IPartnerContext,
  partner_failure,
} from "./partner/gate";
import * as assistant_connections from "./routes/assistant-connections";
import * as assistant_connection from "./routes/assistant-connections.$id";
import * as balance from "./routes/balance";
import * as dashboard from "./routes/dashboard";
import * as dashboard_allocation from "./routes/dashboard.allocation";
import * as dashboard_banking from "./routes/dashboard.banking";
import * as dashboard_bank from "./routes/dashboard.banking.$bank_id";
import * as dashboard_banking_default from "./routes/dashboard.banking.$bank_id.default";
import * as dashboard_banking_applications from "./routes/dashboard.banking.applications";
import * as dashboard_banking_currencies from "./routes/dashboard.banking.currencies";
import * as dashboard_banking_documents from "./routes/dashboard.banking.documents";
import * as dashboard_banking_requirements from "./routes/dashboard.banking.requirements";
import * as dashboard_grants from "./routes/dashboard.grants";
import * as dashboard_investments from "./routes/dashboard.investments";
import * as dashboard_payout_minimum from "./routes/dashboard.payout-minimum";
import * as dashboard_payouts from "./routes/dashboard.payouts";
import * as dashboard_referrals from "./routes/dashboard.referrals";
import * as dashboard_referrals_earnings from "./routes/dashboard.referrals.earnings";
import * as dashboard_referrals_payouts from "./routes/dashboard.referrals.payouts";
import * as dashboard_savings from "./routes/dashboard.savings";
import * as dashboard_transfers from "./routes/dashboard.transfers";
import * as dashboard_withdrawals from "./routes/dashboard.withdrawals";
import * as events from "./routes/events";
import * as history from "./routes/history";
import * as members from "./routes/members";
import * as notification_address from "./routes/notification-address";
import * as payments from "./routes/payments";
import * as payment from "./routes/payments.$id";
import * as payment_told from "./routes/payments.$id.told";
import * as paypal_approval from "./routes/paypal-approvals.$token";
import * as readiness from "./routes/readiness";
import * as receipt_message from "./routes/receipt-message";
import * as recurring from "./routes/recurring";
import * as recurring_gift from "./routes/recurring.$id";
import * as recurring_cancel from "./routes/recurring.$id.cancel";
import * as reversals from "./routes/reversals.$id";
import * as tokens_estimate from "./routes/tokens.$code.estimate";
import * as wallet_hosts from "./routes/wallet-hosts";
import * as webhook_endpoints from "./routes/webhook-endpoints";
import * as webhook_endpoint from "./routes/webhook-endpoints.$id";
import * as webhook_endpoints_deliveries from "./routes/webhook-endpoints.$id.deliveries";
import * as webhook_endpoints_deliveries_resend from "./routes/webhook-endpoints.$id.deliveries.$event_id.resend";
import * as webhook_endpoints_rotate_secret from "./routes/webhook-endpoints.$id.rotate-secret";
import * as webhook_endpoints_send_test from "./routes/webhook-endpoints.$id.send-test";

setup_sentry();

/** a route module: `loader` answers GET, HEAD and OPTIONS, `action` the
 * methods that write. each refuses the methods it does not serve */
interface IPartnerRoute {
  loader(args: IPartnerArgs<string>): Promise<Response>;
  action(args: IPartnerArgs<string>): Promise<Response>;
}

/** the first match answers, so a fixed segment goes above the param beside it:
 * below `/dashboard/banking/:bank_id`, an upload to `documents` would reach the
 * bank route as a bank id */
const ROUTES: Record<string, IPartnerRoute> = {
  "/assistant-connections": assistant_connections,
  "/assistant-connections/:id": assistant_connection,
  "/balance": balance,
  "/events": events,
  "/history": history,
  "/members": members,
  "/notification-address": notification_address,
  "/payments": payments,
  "/payments/:id": payment,
  "/payments/:id/told": payment_told,
  "/paypal-approvals/:token": paypal_approval,
  "/readiness": readiness,
  "/receipt-message": receipt_message,
  "/recurring": recurring,
  "/recurring/:id": recurring_gift,
  "/recurring/:id/cancel": recurring_cancel,
  "/reversals/:id": reversals,
  "/tokens/:code/estimate": tokens_estimate,
  "/wallet-hosts": wallet_hosts,
  "/webhook-endpoints": webhook_endpoints,
  "/webhook-endpoints/:id": webhook_endpoint,
  "/webhook-endpoints/:id/deliveries": webhook_endpoints_deliveries,
  "/webhook-endpoints/:id/deliveries/:event_id/resend":
    webhook_endpoints_deliveries_resend,
  "/webhook-endpoints/:id/rotate-secret": webhook_endpoints_rotate_secret,
  "/webhook-endpoints/:id/test": webhook_endpoints_send_test,
  "/dashboard": dashboard,
  "/dashboard/allocation": dashboard_allocation,
  "/dashboard/banking": dashboard_banking,
  "/dashboard/banking/applications": dashboard_banking_applications,
  "/dashboard/banking/currencies": dashboard_banking_currencies,
  "/dashboard/banking/documents": dashboard_banking_documents,
  "/dashboard/banking/requirements": dashboard_banking_requirements,
  "/dashboard/banking/:bank_id": dashboard_bank,
  "/dashboard/banking/:bank_id/default": dashboard_banking_default,
  "/dashboard/grants": dashboard_grants,
  "/dashboard/investments": dashboard_investments,
  "/dashboard/payout-minimum": dashboard_payout_minimum,
  "/dashboard/payouts": dashboard_payouts,
  "/dashboard/referrals": dashboard_referrals,
  "/dashboard/referrals/earnings": dashboard_referrals_earnings,
  "/dashboard/referrals/payouts": dashboard_referrals_payouts,
  "/dashboard/savings": dashboard_savings,
  "/dashboard/transfers": dashboard_transfers,
  "/dashboard/withdrawals": dashboard_withdrawals,
};

export const PARTNER_BASE_PATH = "/api/partner/v1";

/** `env` is the call's `IPartnerContext`, not the worker's bindings: only
 * workers/app.ts passes it */
export const partner_api = new Hono<{ Bindings: IPartnerContext }>({
  strict: false,
}).basePath(PARTNER_BASE_PATH);

for (const [path, route] of Object.entries(ROUTES)) {
  // hono answers HEAD from the GET handler, without its body
  partner_api.on(["GET", "OPTIONS"], path, (c) =>
    route.loader({ request: c.req.raw, params: c.req.param(), context: c.env })
  );
  partner_api.on(["POST", "PUT", "PATCH", "DELETE"], path, (c) =>
    route.action({ request: c.req.raw, params: c.req.param(), context: c.env })
  );
}

partner_api.notFound(no_endpoint);
partner_api.onError((err, c) => partner_failure(err, c.req.raw));
