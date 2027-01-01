# Manual wire bank details

## Purpose

Better Giving staff need the exact payment instructions when they prepare
a wire in Mercury. Nonprofit members need to recognize the destination account.
Both use the nonprofit's Banking page.

## Who sees what

Read the payout method and wire details for the organization authorized by the
dashboard. Show the instructions only for a manual wire nonprofit with saved
details. When no details are saved, keep the payout explanation alone. Retain
the existing bank table below the instructions if the nonprofit has accounts.

| Signed-in viewer | Account number or IBAN | Staff note | Copy controls |
| --- | --- | --- | --- |
| Better Giving admin, including an admin who is also a member | Full value as saved | When present | Every value except the note |
| Other authorized nonprofit member | Last four characters | Omitted | None |

Apply these rules on the server. For members, remove spaces and hyphens before
formatting the ending. Show “On file” if four or fewer characters remain.
Keep the full number, note and editor metadata out of the member response.
Do not reuse a response across sessions or roles.

## Layout and interaction

`wire-details.tsx` holds the fields, their order and their layout. Omit empty
fields, and let long values wrap so staff can check them in full.

Copy exactly the saved text, including leading zeros. Announce success and show
a check only after the clipboard write succeeds. Keep text selectable and allow
another attempt if the write fails.

## Applications

The banking step takes a bank account Wise can pay, or Stripe, until staff mark
the application as manual wire. Staff do this from Banking details on the
application review, while the applicant can still edit it: a draft, or one that
was rejected. Switching it back finds the bank account or the confirmed wire
details it had.

On a marked application the banking step asks for one PDF bank statement.
`read_statement` sends it to Claude with the organization's legal name. The
answer prefills the form and says whether the account is in that name. The
applicant corrects the values and confirms them. Every value is required.

- A statement that can't be read leaves the form empty for the applicant to
  fill in. The error goes to error tracking without the statement's contents.
- A name that doesn't match shows a message to the applicant and to staff. It
  never blocks either of them.
- Only confirmed details complete the step. A bank account or Stripe account
  saved before doesn't.
- Approval copies the confirmed details to the nonprofit's wire details, and
  leaves a bank account saved before them unused.

`registration_wire_details` holds the statement, what was read and what was
confirmed, one row per application.

Claude is called through the stage's Cloudflare AI Gateway (`AI_GATEWAY_ID`) and
paid for with the Cloudflare account's AI Gateway credits, so the app holds no
Anthropic key. With no credits left, every statement counts as unread and files
an error report. The call asks the gateway to log and cache nothing of the
statement.
