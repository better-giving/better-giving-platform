import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { loader } from "./[llms.txt]";
import { CONNECTOR_GUIDE } from "./agents/connector";
import { tools } from "./agents/tools";

const guide = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../public/llm.txt"),
  "utf8"
);

describe("/llms.txt", () => {
  test("serves public/llm.txt as text/plain", async () => {
    const res = await loader({} as never);
    expect(res).toBeInstanceOf(Response);
    const response = res as Response;
    expect(response.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8"
    );
    expect(await response.text()).toBe(guide);
  });

  test("names the MCP endpoint and every agent tool", () => {
    expect(guide).toContain("https://better.giving/agents/mcp");
    for (const { name } of tools) expect(guide).toContain(`\`${name}\``);
  });

  test("carries the whole connector guide the agent pages serve", () => {
    expect(guide).toContain(CONNECTOR_GUIDE);
  });

  test("says who handles donor data and who answers for it, in the words of the legal check", () => {
    expect(guide).toContain(
      "Your AI assistant's provider handles donor data under its own terms and privacy policy. You remain [responsible](https://app.connect.better.giving/terms) for that data."
    );
  });

  test("links the agent skill and the MCP server card", () => {
    expect(guide).toContain("(https://better.giving/agents/skill.md)");
    expect(guide).toContain("(https://better.giving/.well-known/mcp.json)");
  });

  test("links the OpenAPI document and names the API error shape", () => {
    expect(guide).toContain("(https://better.giving/openapi.json)");
    expect(guide).toContain("(https://better.giving/.well-known/api-catalog)");
    expect(guide).toContain('`{"error": {"code": "...", "message": "..."}}`');
  });
});
