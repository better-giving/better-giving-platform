import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** `to_staff` with the settings of the stage a deploy picks */
const on_stage = async (picked: string) => {
  vi.stubEnv("CLOUDFLARE_ENV", picked);
  vi.resetModules();
  const { stage } = await import("../config/stages");
  const vars: Record<string, string> = stage.vars;
  for (const k of [
    "STAFF_ACTIVITY_EMAILS",
    "STAFF_GRANTS_EMAILS",
    "STAFF_INBOX_EMAILS",
    "STAFF_SUBJECT_PREFIX",
  ])
    vi.stubEnv(k, vars[k]);
  return (await import("./staff-mail")).to_staff;
};

// the real settings on purpose: these fail when a stage's staff mail would reach
// someone else
describe("to_staff", () => {
  test("production mails each staff list, with the subject as written", async () => {
    const to_staff = await on_stage("production");
    const subject = "New contribution";

    expect(to_staff("activity", subject)).toEqual({
      to: [
        "tim@better.giving",
        "justin@better.giving",
        "chauncey@better.giving",
        "hi@better.giving",
      ],
      subject,
    });
    expect(to_staff("grants", subject)).toEqual({
      to: [
        "tim@better.giving",
        "chauncey@better.giving",
        "justin@better.giving",
      ],
      subject,
    });
    expect(to_staff("inbox", subject)).toEqual({
      to: ["hi@better.giving"],
      subject,
    });
  });

  test.each(["staging", "test"])(
    "%s mails only the test inbox, under a subject marked as a test",
    async (stage) => {
      const to_staff = await on_stage(stage);

      for (const list of ["activity", "grants", "inbox"] as const) {
        expect(to_staff(list, "New contribution"), list).toEqual({
          to: ["bot-inbox@better-giving.dev"],
          subject: "[Test] New contribution",
        });
      }
    }
  );
});
