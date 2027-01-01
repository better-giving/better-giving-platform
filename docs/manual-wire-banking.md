# Manual wire bank details

## Purpose

Better Giving staff need the exact payment instructions when they prepare
a wire in Mercury. Nonprofit members need to recognize the destination account.
Both use the nonprofit's Banking page.

## Who sees what

`apps/platform/src/routes/admin.$id.banking._index/api.ts` enforces role
visibility on the server for a manual wire nonprofit with saved details:

| Signed-in viewer | Account number or IBAN | Staff note | Copy controls |
| --- | --- | --- | --- |
| Better Giving admin, including an admin who is also a member | Full value as saved | When present | Every value except the note |
| Other authorized nonprofit member | Last four characters | Omitted | None |

Never reveal an entire short identifier to a member: after stripping spaces
and hyphens, four or fewer characters render as `"On file"`. Keep the full
number, note and editor metadata out of member responses, and keep the route
uncached (`Cache-Control: private, no-store` in
`apps/platform/src/routes/admin.$id.banking._index/route.tsx`) so responses
are never reused across sessions or roles.

## Layout and interaction

`apps/platform/src/routes/admin.$id.banking._index/wire-details.tsx` holds
the fields, their order, layout and copy behavior. Copy controls must copy
the exact saved text, including leading zeros.

## Applications

The banking step takes a bank account Wise can pay, or Stripe, until staff mark
the application as manual wire. Staff do this from Banking details on the
application review, while the applicant can still edit it: a draft, or one that
was rejected. Switching it back finds the bank account or the confirmed wire
details it had.

On a marked application the banking step asks for one PDF bank statement.
`read_statement` (`packages/core/.server/read-statement.ts`) sends it to
Claude with the organization's legal name to prefill the form and check
whether the account is in that name.

- A statement that can't be read leaves the form empty for the applicant to
  fill in. The error goes to error tracking without the statement's contents.
- A name that doesn't match shows a message to the applicant and to staff. It
  never blocks either of them.
- Only confirmed details complete the step. A bank account or Stripe account
  saved before doesn't.
- Approval copies the confirmed details to the nonprofit's wire details, and
  leaves a bank account saved before them unused.

`registration_wire_details` (`packages/core/.server/pg/schema/registration.ts`)
holds the statement, what was read and what was confirmed, one row per
application.

`read_statement` calls `anthropic/claude-sonnet-5.6` through the Worker `AI`
binding and the stage's Cloudflare AI Gateway (`AI_GATEWAY_ID` in
`packages/core/config/stages.ts`),
paid from Cloudflare Unified Billing credits so the app holds no Anthropic key
(Unified Billing allows up to 200 requests per 60 seconds per account across
all gateways). With no credits
left, every statement counts as unread and files an error report. Each request
sets `collectLog: false` and `skipCache: true` so request and response bodies
stay out of gateway logs and cache (Unified Billing metadata and billing records
remain); each stage gateway (configured in Cloudflare outside
`cloudflare.config.ts`) keeps `collect_logs: false`, `logpush: false`,
`zdr: true`, no OpenTelemetry (`otel`) exporter, and no BYOK Anthropic key so
Zero Data Retention applies.
