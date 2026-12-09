import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

interface IBucket {
  binding: string;
  bucket_name: string;
}
interface IStage {
  r2_buckets?: IBucket[];
  send_email?: { name: string }[];
  vars?: Record<string, string>;
  secrets?: { required?: string[] };
}
interface IConfig extends IStage {
  keep_vars?: boolean;
  env?: { production?: IStage };
}

// whole-line comments are the only jsonc the file carries
const config = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
) as IConfig;
const staging = config;
const production = config.env?.production as IStage;

describe("wrangler.jsonc stages", () => {
  test("a bare deploy is staging", () => {
    expect(staging.vars?.STAGE).toBe("staging");
    expect(production.vars?.STAGE).toBe("production");
    expect(Object.keys(config.env ?? {})).toEqual(["production"]);
  });

  test("a deploy keeps the variables set in the dashboard", () => {
    expect(config.keep_vars).toBe(true);
  });

  test("production restates every var, binding and secret staging has, because none is inherited", () => {
    expect(Object.keys(production.vars ?? {}).sort()).toEqual(
      Object.keys(staging.vars ?? {}).sort()
    );
    expect(production.r2_buckets?.map((b) => b.binding).sort()).toEqual(
      staging.r2_buckets?.map((b) => b.binding).sort()
    );
    expect(production.send_email).toEqual(staging.send_email);
    expect([...(production.secrets?.required ?? [])].sort()).toEqual(
      [...(staging.secrets?.required ?? [])].sort()
    );
  });

  test("production names nothing staging names", () => {
    const names = (s: IStage) => (s.r2_buckets ?? []).map((b) => b.bucket_name);
    for (const name of names(production)) {
      expect(names(staging)).not.toContain(name);
      expect(name).not.toMatch(/staging/);
    }
    // a sandbox endpoint must not survive into production
    for (const value of Object.values(production.vars ?? {})) {
      expect(value).not.toMatch(/sandbox|staging/i);
    }
  });
});
