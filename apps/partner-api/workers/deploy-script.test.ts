import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };

// Workers Builds runs this script inside the platform's build, where these name
// the platform's worker and `cf` would deploy under that name
test("deploys under the partner worker's own name inside the platform's build", () => {
  const bin = mkdtempSync(join(tmpdir(), "partner-deploy-"));
  try {
    const cf = join(bin, "cf");
    writeFileSync(
      cf,
      '#!/bin/sh\necho "args: $*"\nenv | grep -E "^(CLOUDFLARE|WRANGLER)_CI_"\nexit 0\n'
    );
    chmodSync(cf, 0o755);
    const out = execFileSync("sh", ["-c", pkg.scripts["deploy:prebuilt"]], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CLOUDFLARE_CI_OVERRIDE_WORKER_NAME: "platform",
        CLOUDFLARE_CI_MATCH_WORKER_TAG: "platform-tag",
        WRANGLER_CI_OVERRIDE_NAME: "platform",
        WRANGLER_CI_MATCH_TAG: "platform-tag",
      },
    });
    expect(out).toBe("args: deploy --prebuilt\n");
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
