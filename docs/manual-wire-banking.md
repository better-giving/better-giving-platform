# Manual wire details in Banking

## Purpose

Better Giving staff need the exact payment instructions when they prepare
a wire in Mercury. Nonprofit members need to recognize the destination account.
Both use the nonprofit's Banking page. Viewing or copying a value never sends
a payment, records a transfer or changes a balance.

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

Use the existing Bank payout heading and explanation. Place a definition list
16px below the explanation. Show the account holder name, account number or IBAN,
SWIFT / BIC, routing number, bank name, bank address, account holder address,
intermediary bank, currency and staff note in that order. Omit empty fields.

At desktop width, align values in a second column with a 16px gap and cap the
list at 768px. At phone width, stack each label above its value. Use 14px type
with a 20px line height and 8px between rows. Use monospace for full account
numbers and bank codes. Let long values wrap, including unbroken IBANs.

Keep a 14px copy icon beside the first line of each copyable value. Name each
button for its field and retain keyboard focus. Copy exactly the saved text,
including leading zeros. Announce success and show a check for 700ms only
after the clipboard write succeeds. Keep text selectable and allow another
attempt if the write fails.
