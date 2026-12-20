import { describe, expect, test } from "vitest";
import {
  action as login_site_post,
  loader as login_site,
} from "./_app.login_.site/route";
import { loader as site_label } from "./auth.site.$label";
import { loader as site_callback } from "./auth.site.callback";

describe("retired hosted-site sign-in URLs", () => {
  test.each([
    ["/auth/site/:label", site_label],
    ["/auth/site/callback", site_callback],
    ["/login/site", login_site],
    ["POST /login/site", login_site_post],
  ])("%s redirects to /login with no query", async (_, loader) => {
    const res = await loader();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
  });
});
