import { banking } from "emails";
import { render_text } from "emails/render-text";
import { expect, test } from "vitest";

test("a rejected account's mail says which account and why", async () => {
  const { node } = banking.template({
    base_url: "https://staging.example",
    action: "rejected",
    account_summary: "USD account ending in 6789",
    rejection_reason: "The bank statement is older than 3 months.",
  });
  const text = await render_text(node);

  expect(text).toContain("Account: USD account ending in 6789");
  expect(text).toMatch(
    /Status: Rejected\s+Reason:\s+The bank statement is older than 3 months\./
  );
});
