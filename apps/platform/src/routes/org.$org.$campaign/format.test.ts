import { describe, expect, it } from "vitest";
import {
  days_left,
  donor_label,
  ended_title,
  goal_amount,
  goal_percent,
  percent_label,
  shown_end,
  shown_totals,
  tag_label,
  time_left,
  website_link,
} from "./format";

describe("campaign page copy", () => {
  it("hides the tag for other and for a missing type", () => {
    expect(tag_label(null)).toBeNull();
    expect(tag_label("other")).toBeNull();
    expect(tag_label("year_end")).toBe("Year-end");
    expect(tag_label("monthly")).toBe("Monthly");
  });

  it("resolves a fixed goal, a smart goal, and no goal", () => {
    expect(goal_amount(undefined, 0)).toBeNull();
    expect(goal_amount("0", 0)).toBeNull();
    expect(goal_amount("5000", 0)).toBe(5000);
    expect(goal_amount("smart", 50)).toBe(100);
    expect(goal_amount("smart", 100)).toBe(200);
  });

  it("floors the percent and keeps counting past the goal", () => {
    expect(goal_percent(0, 5000)).toBe(0);
    expect(goal_percent(184_260, 250_000)).toBe(73);
    expect(goal_percent(300, 100)).toBe(300);
  });

  it("reads a started gift under 1% as <1% and leaves a real zero at 0%", () => {
    expect(percent_label(0, 5000)).toBe("0%");
    expect(percent_label(25, 5000)).toBe("<1%");
    expect(percent_label(49, 5000)).toBe("<1%");
    expect(percent_label(50, 5000)).toBe("1%");
    expect(percent_label(999, 1000)).toBe("99%");
    expect(percent_label(184_260, 250_000)).toBe("73%");
    expect(percent_label(300, 100)).toBe("300%");
  });

  it("singularizes one donor and groups the rest", () => {
    expect(donor_label(0)).toBe("0 donors");
    expect(donor_label(1)).toBe("1 donor");
    expect(donor_label(1284)).toBe("1,284 donors");
  });

  it("counts a partial day as a whole day left, and nothing once ended", () => {
    const now = Date.parse("2026-10-18T12:00:00.000Z");
    expect(days_left("2026-10-23T13:00:00.000Z", now)).toBe(6);
    expect(days_left("2026-10-23T12:00:00.000Z", now)).toBe(5);
    expect(days_left("2026-10-18T15:00:00.000Z", now)).toBe(1);
    expect(days_left("2026-10-18T12:00:00.000Z", now)).toBeNull();
    expect(days_left("2026-10-17T12:00:00.000Z", now)).toBeNull();
  });

  it("counts down in days, then hours, then under an hour", () => {
    const now = new Date("2026-10-18T12:00:00.000Z");
    expect(time_left("2026-10-30T12:00:00.000Z", now)).toBe("12 days left");
    expect(time_left("2026-10-19T12:00:00.000Z", now)).toBe("1 day left");
    expect(time_left("2026-10-19T11:00:00.000Z", now)).toBe("23 hours left");
    expect(time_left("2026-10-18T13:00:00.000Z", now)).toBe("1 hour left");
    expect(time_left("2026-10-18T12:30:00.000Z", now)).toBe(
      "Less than an hour left"
    );
    expect(time_left("2026-10-18T12:00:00.000Z", now)).toBeNull();
  });

  it("dates the ended heading in UTC and leaves the date out when none is stored", () => {
    expect(ended_title("2026-12-21T23:59:59.999Z")).toBe(
      "This campaign ended on Dec 21, 2026"
    );
    expect(ended_title(null)).toBe("This campaign has ended");
  });

  it("drops a future end date after an early close", () => {
    const now = new Date("2026-10-18T12:00:00.000Z");
    expect(shown_end("2026-12-31T23:59:59.999Z", now)).toBeNull();
    expect(shown_end("2026-10-12T23:59:59.999Z", now)).toBe(
      "2026-10-12T23:59:59.999Z"
    );
    expect(shown_end(null, now)).toBeNull();
  });

  it("labels a website with its host, or the raw string when the url does not parse", () => {
    expect(website_link("https://acme.example/give")).toEqual({
      href: "https://acme.example/give",
      label: "acme.example",
    });
    expect(website_link("not a url")).toEqual({
      href: "not a url",
      label: "not a url",
    });
    expect(website_link(null)).toBeUndefined();
    expect(website_link("")).toBeUndefined();
  });
});

describe("shown totals", () => {
  it("adds a usd gift that has not settled", () => {
    expect(
      shown_totals({
        raised: 40,
        donors: 2,
        thanks_usd: 25,
        already_settled: false,
        repeat_donor: false,
      })
    ).toEqual({ raised: 65, donors: 3 });
  });

  it("adds a repeat donor's gift without counting them again", () => {
    expect(
      shown_totals({
        raised: 140,
        donors: 3,
        thanks_usd: 100,
        already_settled: false,
        repeat_donor: true,
      })
    ).toEqual({ raised: 240, donors: 3 });
  });

  it("leaves the database totals when that gift has already settled", () => {
    expect(
      shown_totals({
        raised: 40,
        donors: 2,
        thanks_usd: 25,
        already_settled: true,
        repeat_donor: false,
      })
    ).toEqual({ raised: 40, donors: 2 });
  });

  it("leaves the total for a non-usd gift", () => {
    expect(
      shown_totals({
        raised: 40,
        donors: 0,
        thanks_usd: null,
        already_settled: false,
        repeat_donor: false,
      })
    ).toEqual({ raised: 40, donors: 0 });
  });
});
