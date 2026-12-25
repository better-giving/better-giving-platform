import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { page_markdown } from "#/.server/markdown/page";
import Page from "./route";

test("the markdown version has every app's steps and leaves out the demo's results", () => {
  const html = renderToString(h(MemoryRouter, null, h(Page)));
  const md = page_markdown(
    `<!DOCTYPE html><html><head><title>T</title></head><body>${html}</body></html>`,
    "https://better.giving/ai-assistants",
    new Date("2026-11-03T12:00:00Z")
  );

  expect(html).toContain("$9,840");
  expect(md).not.toContain("$9,840");
  for (const step of [
    "Add custom connector",
    "Install plugin",
    "Agree and continue",
  ]) {
    expect(md).toContain(step);
  }
});
