import { format } from "date-fns";
import * as v from "valibot";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  endOfDay,
  iso_date,
  startOfDay,
  to_pretty_utc,
  to_utc_day,
  to_utc_month_day,
} from "./date";

const tz = process.env.TZ;

afterEach(() => {
  vi.useRealTimers();
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

describe("iso_date", () => {
  test("parses a date-only string as a local day west of UTC without slipping on reapply", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-03-20T17:00:00.000Z"),
    });
    process.env.TZ = "America/New_York";

    const start = v.parse(iso_date(startOfDay), "2026-03-10");
    const end = v.parse(iso_date(endOfDay), "2026-03-20");

    expect(start).toBe("2026-03-10T04:00:00.000Z");
    expect(end).toBe("2026-03-21T03:59:59.999Z");

    // round-tripping through the filter form's yyyy-MM-dd display keeps both days
    expect(format(new Date(start), "yyyy-MM-dd")).toBe("2026-03-10");
    expect(format(new Date(end), "yyyy-MM-dd")).toBe("2026-03-20");
    expect(
      v.parse(iso_date(startOfDay), format(new Date(start), "yyyy-MM-dd"))
    ).toBe(start);
    expect(
      v.parse(iso_date(endOfDay), format(new Date(end), "yyyy-MM-dd"))
    ).toBe(end);
  });

  test("preserves full ISO timestamps across browser-to-server parses without shifting days", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-03-20T17:00:00.000Z"),
    });
    process.env.TZ = "America/Los_Angeles";
    const browser_end = v.parse(iso_date(endOfDay, "required"), "2026-03-20");
    expect(browser_end).toBe("2026-03-21T06:59:59.999Z");

    process.env.TZ = "UTC";
    expect(v.parse(iso_date(endOfDay, "required"), browser_end)).toBe(
      "2026-03-21T06:59:59.999Z"
    );
  });

  test.each([
    "2026-02-30",
    "2026-02-30T12:00:00Z",
    "2026-03-20T24:00:00Z",
    "2026-03-20T12:00:00+25:00",
    "20260101",
    "2026-W10",
    "2026-069",
    "2026",
    "2026-02",
    "not-a-date",
  ])("rejects non-calendar or malformed input %s", (raw) => {
    process.env.TZ = "UTC";
    const res = v.safeParse(iso_date(startOfDay), raw);
    expect(res.success).toBe(false);
    expect(res.issues).toHaveLength(1);
    expect(res.issues?.[0]?.message).toBe("invalid date");
  });

  test("rejects future dates and enforces optional vs required empty strings", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-03-20T17:00:00.000Z"),
    });
    process.env.TZ = "America/Los_Angeles";

    const future = v.safeParse(iso_date(endOfDay), "2026-03-21");
    expect(future.success).toBe(false);
    expect(future.issues?.[0]?.message).toBe("can't be later than today");

    process.env.TZ = "UTC";
    const future_iso = v.safeParse(
      iso_date(endOfDay),
      "2026-03-22T06:59:59.999Z"
    );
    expect(future_iso.success).toBe(false);
    expect(future_iso.issues?.[0]?.message).toBe("can't be later than today");

    expect(v.parse(iso_date(startOfDay), "")).toBe("");
    const missing = v.safeParse(iso_date(startOfDay, "required"), "");
    expect(missing.success).toBe(false);
    expect(missing.issues?.[0]?.message).toBe("required");
  });
});

describe("to_pretty_utc", () => {
  // 02:30 UTC is still the previous evening in new york, so a local-zone
  // rendering shows a different day and hour under the same "(UTC)" label
  test("prints the UTC wall clock whatever zone the process runs in", () => {
    process.env.TZ = "America/New_York";

    expect(to_pretty_utc("2026-09-21T02:30:05.000Z")).toBe(
      "2026-09-21 02:30:05 (UTC)"
    );
    expect(to_pretty_utc(new Date("2026-09-21T02:30:05.000Z"))).toBe(
      "2026-09-21 02:30:05 (UTC)"
    );
  });
});

describe("to_utc_day", () => {
  // midnight UTC is still the evening before in los angeles
  const AT = "2026-07-04T00:00:00Z";

  test("prints the UTC day whatever zone the process runs in", () => {
    process.env.TZ = "America/Los_Angeles";
    // the zone took: a local-zone formatter would print the day before
    expect(
      new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
        new Date(AT)
      )
    ).toBe("Jul 3, 2026");

    expect(to_utc_day(AT)).toBe("Jul 4, 2026");
    expect(to_utc_day(new Date(AT))).toBe("Jul 4, 2026");
    expect(to_utc_month_day(AT)).toBe("Jul 4");
    expect(to_utc_month_day(new Date(AT))).toBe("Jul 4");
  });
});
