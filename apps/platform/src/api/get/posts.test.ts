import { describe, expect, test } from "vitest";
import { post_path } from "./posts";

describe("post_path", () => {
  // the paths are the ones already published (sitemap, cards), so a slug's
  // url must not move: each segment is what encodeURIComponent made of it
  test.each([
    ["a-post", "/blog/a-post"],
    ["a b", "/blog/a%20b"],
    ["a&b", "/blog/a%26b"],
    ["a<b>", "/blog/a%3Cb%3E"],
    ["$ + , : ; = @", "/blog/%24%20%2B%20%2C%20%3A%20%3B%20%3D%20%40"],
    ["%", "/blog/%25"],
    ["/", "/blog/%2F"],
    ["?", "/blog/%3F"],
  ])("slug %j is the path %s", (slug, path) => {
    expect(post_path(slug)).toBe(path);
  });

  test("a slug holding a lone surrogate has no path", () => {
    expect(post_path("a\uD800b")).toBeNull();
  });
});
