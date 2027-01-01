import { format } from "date-fns";
import * as v from "valibot";
import { afterEach, describe, expect, test } from "vitest";
import {
  endOfDay,
  iso_date,
  startOfDay,
  to_pretty_utc,
  to_utc_day,
} from "./date";

const tz = process.env.TZ;

afterEach(() => {
  process.env.TZ = tz;
});

describe("iso_date", () => {
  test("parses a date-only string as a local day west of UTC without slipping on reapply", () => {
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

  test("accepts full ISO timestamps and rejects invalid calendar dates", () => {
    process.env.TZ = "UTC";

    expect(
      v.parse(iso_date(endOfDay, "required"), "2026-03-10T04:00:00.000Z")
    ).toBe("2026-03-10T23:59:59.999Z");

    const bad = v.safeParse(iso_date(startOfDay), "2026-02-30");
    expect(bad.success).toBe(false);
    expect(bad.issues?.[0]?.message).toBe("invalid date");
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
  });
});
