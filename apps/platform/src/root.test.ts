import { describe, expect, test } from "vitest";
import { clientMiddleware } from "./root";
import { open_donation_page } from "./use-consent";

describe("root route", () => {
  // pin: no other test goes red if root stops registering it
  test("runs the donation page check on client navigations", () => {
    expect(clientMiddleware).toContain(open_donation_page);
  });
});
