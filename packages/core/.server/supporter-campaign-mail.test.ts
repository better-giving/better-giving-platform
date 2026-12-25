import {
  supporter_campaign_notif as to_supporter,
  supporter_campaign_npo_notif as to_npo,
} from "emails";
import type { ReactElement } from "react";
import { render } from "react-email";
import { describe, expect, test } from "vitest";

const url = "https://better.giving/a-page?from=mail";

const supporter_email = "maren@example.org";

const supporter_mail = {
  // no template reads it: a caller may hand over a whole record
  supporter_email,
  to_name: "Maren",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals",
  url,
};
const npo_mail = {
  ...supporter_mail,
  to_name: "Ines",
  supporter_name: "Maren Osei",
};
const ended = {
  ...supporter_mail,
  ended_on: "Dec 21, 2026",
  raised_usd: 3120,
  donors: 38,
};

type Mail = { node: ReactElement; subject: string };

// react's text markers dropped, so a sentence reads whole
const html_of = async ({ node }: Mail) =>
  (await render(node)).replaceAll("<!-- -->", "");

describe("supporter campaign emails", () => {
  const mails: { subject: string; mail: (campaign_name: string) => Mail }[] = [
    {
      subject: "New campaign to review: ",
      mail: (campaign_name) => to_npo.requested({ ...npo_mail, campaign_name }),
    },
    {
      subject: "Still waiting for you: ",
      mail: (campaign_name) =>
        to_npo.reminder({
          ...npo_mail,
          campaign_name,
          kind: "campaign",
          sent_on: "Nov 28, 2026",
        }),
    },
    {
      subject: "Changes to review: ",
      mail: (campaign_name) =>
        to_npo.changes_requested({
          ...npo_mail,
          campaign_name,
          changed: ["goal"],
        }),
    },
    {
      subject: "Your campaign is live: ",
      mail: (campaign_name) =>
        to_supporter.approved({ ...supporter_mail, campaign_name }),
    },
    {
      subject: "Your campaign was declined: ",
      mail: (campaign_name) =>
        to_supporter.declined({ ...supporter_mail, campaign_name }),
    },
    {
      subject: "Your changes are live: ",
      mail: (campaign_name) =>
        to_supporter.changes_approved({ ...supporter_mail, campaign_name }),
    },
    {
      subject: "Your changes were declined: ",
      mail: (campaign_name) =>
        to_supporter.changes_declined({ ...supporter_mail, campaign_name }),
    },
    {
      subject: "Your campaign has ended: ",
      mail: (campaign_name) => to_supporter.ended({ ...ended, campaign_name }),
    },
  ];
  test.each(mails)(
    "$subject keeps the name on one line, links the given url and leaves the supporter's email out",
    async ({ subject, mail }) => {
      const sent = mail(" Winter\r\nMeals\u0000 for\t200 <Families> ");
      const html = await html_of(sent);

      expect(sent.subject).toBe(`${subject}Winter Meals for 200 <Families>`);
      expect(html).toContain(`href="${url}"`);
      expect(html).not.toContain(supporter_email);
    }
  );

  test("a name with markup in it reads as typed", async () => {
    const typed = '<a href="https://evil.test">Maren</a>';
    const escaped =
      "&lt;a href=&quot;https://evil.test&quot;&gt;Maren&lt;/a&gt;";
    const html = await html_of(
      to_npo.requested({
        ...npo_mail,
        supporter_name: typed,
        npo_name: typed,
      })
    );

    expect(html).toContain(`${escaped} wrote a campaign page for ${escaped}.`);
    expect(html).not.toContain('href="https://evil.test"');
  });
});

describe("a request to review", () => {
  test.each([
    {
      given: { goal_usd: 4000, ends_on: "Jan 31, 2027" },
      line: "The campaign has a $4,000 goal and ends Jan 31, 2027.",
    },
    { given: { goal_usd: 4000 }, line: "The campaign has a $4,000 goal." },
    {
      given: { ends_on: "Jan 31, 2027" },
      line: "The campaign ends Jan 31, 2027.",
    },
  ])("says: $line", async ({ given, line }) => {
    const html = await html_of(to_npo.requested({ ...npo_mail, ...given }));
    expect(html).toContain(`>${line}<`);
  });

  test("says nothing of a goal or an end when there is neither", async () => {
    const html = await html_of(to_npo.requested(npo_mail));
    expect(html).not.toContain("The campaign ");
  });
});

describe("changes to review", () => {
  const of_npo = "their campaign for Riverside Community Food Bank.";
  type Changed = Parameters<typeof to_npo.changes_requested>[0]["changed"];
  const cases: { changed: Changed; line: string }[] = [
    { changed: ["end_date"], line: `change the end date of ${of_npo}` },
    {
      changed: ["suggested_amounts", "photo"],
      line: `change the photo and suggested amounts of ${of_npo}`,
    },
    {
      changed: ["goal", "name", "story"],
      line: `change the name, story and goal of ${of_npo}`,
    },
    {
      changed: ["name", "story", "goal", "videos"],
      line: `change ${of_npo}`,
    },
  ];
  test.each(cases)("$changed: $line", async ({ changed, line }) => {
    const html = await html_of(
      to_npo.changes_requested({ ...npo_mail, changed })
    );
    expect(html).toContain(`>Maren Osei wants to ${line}<`);
  });
});

describe.each([
  {
    name: "declined",
    mail: (message?: string) =>
      to_supporter.declined({ ...supporter_mail, message }),
    without: "Riverside Community Food Bank declined your page.",
  },
  {
    name: "changes declined",
    mail: (message?: string) =>
      to_supporter.changes_declined({ ...supporter_mail, message }),
    without: "Riverside Community Food Bank declined your changes.",
  },
  {
    name: "ended",
    mail: (message?: string) => to_supporter.ended({ ...ended, message }),
    without:
      "Riverside Community Food Bank ended your campaign on Dec 21, 2026.",
  },
])("the nonprofit's message, $name", ({ mail, without }) => {
  test("keeps its line breaks and stays plain text", async () => {
    const sent = mail(
      "\nThank you.\r\n\r\nSee https://evil.test/a\n<b>Bye</b>\n"
    );
    const html = await html_of(sent);
    const text = await render(sent.node, { plainText: true });

    expect(html).toContain("and sent you this message:");
    expect(html).toContain(
      ">Thank you.<br/><br/>See https://evil.test/a<br/>&lt;b&gt;Bye&lt;/b&gt;<"
    );
    expect(html).not.toContain('href="https://evil.test');
    expect(text).toContain(
      "\nThank you.\n\nSee https://evil.test/a\n<b>Bye</b>\n"
    );
  });

  test.each([undefined, " \n "])("is left out when it is %j", async (none) => {
    const html = await html_of(mail(none));

    expect(html).toContain(`>${without}<`);
    expect(html).not.toContain("sent you this message");
  });
});

describe("a campaign the nonprofit ended", () => {
  const seen = "Anyone with the link can still see it.";
  test.each([
    {
      given: { raised_usd: 3120, donors: 38 },
      line: `Your page raised $3,120 from 38 donors for Riverside Community Food Bank. ${seen}`,
    },
    {
      given: { raised_usd: 20.5, donors: 1 },
      line: `Your page raised $20.50 from 1 donor for Riverside Community Food Bank. ${seen}`,
    },
    { given: { raised_usd: 0, donors: 0 }, line: seen },
  ])("$given.raised_usd raised: $line", async ({ given, line }) => {
    const html = await html_of(to_supporter.ended({ ...ended, ...given }));
    expect(html).toContain(`>${line}<`);
  });
});
