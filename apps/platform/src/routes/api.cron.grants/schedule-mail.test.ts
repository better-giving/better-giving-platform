import { grants_schedule } from "emails";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { grant_cells, row_cells } from "#/__tests__/fixtures/grants-text";

// the real send path, mocked only at the transport, so the text part asserted
// is the one the provider receives
const send_mail = vi.hoisted(() => vi.fn());
vi.mock("cloudflare:workers", () => ({ env: { EMAIL: { send: send_mail } } }));
vi.mock("$/env", () => ({
  email: { sender_name: "Better Giving 🧪", optional: true },
  stage: "test",
}));
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

const { send_email } = await import("$/email");
const { WIRE_PROVIDERS } = await import("@/payouts");

const sent = async (data: grants_schedule.IData) => {
  await send_email({ ...grants_schedule.template(data), to: ["ops@test.com"] });
  const [mail] = send_mail.mock.calls[0]!;
  return { text: mail.text as string, html: mail.html as string };
};
const sent_text = async (data: grants_schedule.IData) =>
  (await sent(data)).text;

type Row = grants_schedule.IData["rows"][number];
const schedule = (rows: Row[]): grants_schedule.IData => ({
  rows,
  total_grant: 250,
  wise_usd_balance: 2000,
  report_period: "2605",
  low_balance: false,
});
const pass_row: Row = {
  id: 1,
  name: "Save The Rainforest",
  amount: 250,
  min: 50,
  effect: "pass",
  net: 250,
  deductions: [],
};
const wire_row = (id: number, name: string, net: number): Row => ({
  id,
  name,
  amount: 4812.4,
  min: 100,
  effect: "manual_wire",
  net,
  deductions: [{ donation_id: `don-${id}`, usd: 612.4 }],
});
/** a run that nets nothing: rows carry their gross alone */
const gross = ({ net: _, deductions: __, ...r }: Row): Row => r;
const LEGEND_NET =
  "manual wire is not sent by this run: send the Net less any wire fee, then mark it wired on the Manual wires page.";
const LEGEND_GROSS =
  "manual wire is not sent by this run: send the Grant less any wire fee, then mark it wired on the Manual wires page.";

beforeEach(() => {
  send_mail.mockReset();
  send_mail.mockResolvedValue({ messageId: "<m@bg>", response: "250 ok" });
});

describe("grants schedule text part", () => {
  test("each grant takes three lines, its cells apart", async () => {
    const text = await sent_text({
      rows: [
        {
          id: 12,
          name: "Save The Rainforest",
          amount: 1234.567,
          min: 50,
          effect: "pass",
        },
        { id: 7, name: "River Trust", amount: 20, min: 50, effect: "skipped" },
      ],
      total_grant: 1234.567,
      wise_usd_balance: 5000,
      report_period: "2610",
      low_balance: false,
    });

    expect(grant_cells(text, "Save The Rainforest")).toEqual([
      ["ID 12", "pass"],
      ["$1,234.57", "$50.00"],
    ]);
    expect(grant_cells(text, "River Trust")).toEqual([
      ["ID 7", "skipped"],
      ["$20.00", "$50.00"],
    ]);
  });

  test("a run netting what npos owe shows each one's gross, owed and net, and each deduction by gift", async () => {
    const text = await sent_text({
      rows: [
        {
          id: 12,
          name: "Save The Rainforest",
          amount: 500,
          min: 50,
          effect: "pass",
          net: 406.8,
          deductions: [{ donation_id: "don-owed", usd: 93.2 }],
        },
        {
          id: 7,
          name: "River Trust",
          amount: 300,
          min: 50,
          effect: "pass",
          net: 350,
          deductions: [{ donation_id: "don-credited", usd: -50 }],
        },
      ],
      total_grant: 756.8,
      wise_usd_balance: 5000,
      report_period: "2610",
      low_balance: false,
    });

    expect(grant_cells(text, "Save The Rainforest")).toEqual([
      ["ID 12", "pass"],
      ["$500.00", "−$93.20", "$406.80", "$50.00"],
    ]);
    expect(row_cells(text, "don-owed")).toEqual(["don-owed", "12", "−$93.20"]);
    expect(row_cells(text, "don-credited")).toEqual([
      "don-credited",
      "7",
      "+$50.00",
    ]);
  });

  test("a manual-wire row reads manual wire, and the schedule carries the wires' total and the legend", async () => {
    const text = await sent_text(
      schedule([pass_row, wire_row(1293826, "SXM Paws", 4200)])
    );

    expect(text).toMatch(/Manual wires: \$4,200\.00\s+1 nonprofit\n/);
    expect(text).toContain(LEGEND_NET);
    expect(text).not.toContain(LEGEND_GROSS);
    // the text part sets header cells in capitals
    expect(row_cells(text, "GRANT")).toEqual(["GRANT", "OWED", "NET", "MIN"]);
    expect(grant_cells(text, "SXM Paws")).toEqual([
      ["ID 1293826", "manual wire"],
      ["$4,812.40", "−$612.40", "$4,200.00", "$100.00"],
    ]);
    expect(row_cells(text, "don-1293826")).toEqual([
      "don-1293826",
      "1293826",
      "−$612.40",
    ]);
    expect(text).toContain("Grant total: $250.00");
  });

  test("more than one manual wire counts its nonprofits in the plural and sums their nets", async () => {
    const text = await sent_text(
      schedule([
        wire_row(11, "SXM Paws", 4200),
        wire_row(12, "Reef Aid", 150.5),
      ])
    );

    expect(text).toMatch(/Manual wires: \$4,350\.50\s+2 nonprofits/);
  });

  test("with no manual-wire row there is no wires line and no legend", async () => {
    const text = await sent_text(schedule([pass_row]));

    expect(text).not.toContain("Manual wires:");
    expect(text).not.toContain("manual wire");
  });

  test("netting off, the table has no Owed or Net column and no deductions, and the wires line sums Grants", async () => {
    const text = await sent_text(
      schedule([
        gross(pass_row),
        gross(wire_row(1293826, "SXM Paws", 4200)),
        gross(wire_row(12, "Reef Aid", 150.5)),
      ])
    );

    expect(row_cells(text, "NAME")).toEqual(["NAME", "EFFECT"]);
    expect(row_cells(text, "GRANT")).toEqual(["GRANT", "MIN"]);
    expect(grant_cells(text, "SXM Paws")).toEqual([
      ["ID 1293826", "manual wire"],
      ["$4,812.40", "$100.00"],
    ]);
    expect(text).not.toContain("Deductions by gift");
    expect(text).toMatch(/Manual wires: \$9,624\.80\s+2 nonprofits/);
    expect(text).toContain(LEGEND_GROSS);
    expect(text).not.toContain(LEGEND_NET);
  });

  test.each([
    ["netting", [pass_row, wire_row(1293826, "SXM Paws", 4200)]],
    ["gross", [gross(pass_row), gross(wire_row(1293826, "SXM Paws", 4200))]],
  ])(
    "no provider is named anywhere in a %s schedule with a manual wire",
    async (_, rows) => {
      const { text, html } = await sent(schedule(rows));

      for (const provider of WIRE_PROVIDERS) {
        expect(text).not.toContain(provider);
        expect(html).not.toContain(provider);
      }
    }
  );
});
