import { site_live } from "emails";
import { render } from "react-email";
import { describe, expect, test } from "vitest";

const data = {
  first_name: "Ada",
  npo_name: "Hope Water",
  site_host: "hope-water.better.giving",
  email: "ada@hope.test",
};

// react's text markers dropped, so a sentence reads whole
const html_of = async (d: Parameters<typeof site_live.template>[0]) =>
  (await render(site_live.template(d).node, {})).replaceAll("<!-- -->", "");

describe("the site-live email", () => {
  test("without a join link, asks the reader to sign in at the site", async () => {
    const html = await html_of(data);

    expect(html).toContain("Sign in at hope-water.better.giving");
    expect(html).not.toContain("Accept your invitation");
  });

  test("with a join link, links the reader's own invitation instead", async () => {
    const url = "https://hope-water.better.giving/join?token=t1";
    const html = await html_of({
      ...data,
      join: { url, expires_at: "2026-12-26T00:00:00.000Z" },
    });

    expect(html).toContain(`href="${url}"`);
    expect(html).toContain("Accept your invitation");
    expect(html).not.toContain("Sign in at hope-water.better.giving");
  });

  test("names the moment the link stops, not only its day", async () => {
    const html = await html_of({
      ...data,
      join: {
        url: "https://hope-water.better.giving/join?token=t1",
        expires_at: "2026-12-26T09:00:00.000Z",
      },
    });

    expect(html).toContain("expires December 26, 2026, at 1:00 AM PST");
  });
});
