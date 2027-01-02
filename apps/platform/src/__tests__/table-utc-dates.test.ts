import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { Table as NpoBankingTable } from "#/routes/admin.$id.banking._index/table";
import { Table as ApplicationsTable } from "#/routes/platform.applications/table";
import { Table as StaffBankingTable } from "#/routes/platform.banking-applications/table";
import type { IBapp } from "@/banking";
import { toPP } from "@/helpers/date";
import type { IReg } from "@/reg";

const tz = process.env.TZ;

afterEach(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

function render_in_router(node: React.ReactElement) {
  const router = createMemoryRouter([{ path: "/", element: node }], {
    initialEntries: ["/"],
  });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("admin and staff list tables format timestamps in UTC", () => {
  // 20:00 UTC is already Jul 5 in Manila (+08:00), so local formatting shifts
  // the calendar day across SSR (UTC) and non-UTC browsers
  const LATE_UTC = "2026-07-04T20:00:00.000Z";
  const OTHER_DAY = "2026-06-01T12:00:00.000Z";

  const base_bapp = {
    id: "1001",
    npo_id: 7,
    status: "under-review",
    bank_summary: "USD account ending in 1234",
    bank_statement_url: "https://example.com/stmt.pdf",
    rejection_reason: "",
    date_created: OTHER_DAY,
    updated_at: LATE_UTC,
  } as IBapp;

  test("applications table stays on the UTC day in Manila time", () => {
    process.env.TZ = "Asia/Manila";
    // pin that the zone took: local formatting would print the next day
    expect(toPP(LATE_UTC)).toBe("Jul 5, 2026");

    const reg = {
      id: "reg-1",
      r_id: "user-1",
      status: "02",
      o_name: "Harbor Relief",
      o_hq_country: "Philippines",
      created_at: OTHER_DAY,
      updated_at: LATE_UTC,
    } as IReg;
    const apps_html = render_in_router(
      createElement(ApplicationsTable, {
        items: [reg],
        disabled: false,
        loading: false,
      })
    );
    expect(apps_html).toContain("Jul 4, 2026");
    expect(apps_html).not.toContain("Jul 5, 2026");
    expect(apps_html).not.toContain("Jun 1, 2026");
  });

  test("staff banking table stays on the UTC day in Manila time", () => {
    process.env.TZ = "Asia/Manila";
    expect(toPP(LATE_UTC)).toBe("Jul 5, 2026");

    const staff_banking_html = render_in_router(
      createElement(StaffBankingTable, {
        items: [{ ...base_bapp, npo_name: "Harbor Relief" }],
        disabled: false,
        loading: false,
      })
    );
    expect(staff_banking_html).toContain("Jul 4, 2026");
    expect(staff_banking_html).not.toContain("Jul 5, 2026");
    expect(staff_banking_html).not.toContain("Jun 1, 2026");
  });

  test("nonprofit banking table stays on the UTC day in Manila time", () => {
    process.env.TZ = "Asia/Manila";
    expect(toPP(LATE_UTC)).toBe("Jul 5, 2026");

    const npo_banking_html = render_in_router(
      createElement(NpoBankingTable, {
        methods: [
          { ...base_bapp, date_created: LATE_UTC, updated_at: OTHER_DAY },
        ],
      })
    );
    expect(npo_banking_html).toContain("Jul 4, 2026");
    expect(npo_banking_html).not.toContain("Jul 5, 2026");
    expect(npo_banking_html).not.toContain("Jun 1, 2026");
  });
});
