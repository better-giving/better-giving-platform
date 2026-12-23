import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

/** a new copy of the worker answers its first partner call fast because the
 * partner api loads none of the pages. one import can undo that, so this walks
 * every module it loads and names the import that reaches too far */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ALIASES = { "#/": "src/", "@/": "lib/", "$/": ".server/" };
const ENDINGS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** the server half of checkout, which sits beside its own route */
const SHARED_WITH_CHECKOUT = "src/routes/api.donation-intents/";

const refused_file = (file: string) =>
  file.endsWith(".tsx") ||
  /^src\/(pages|components|hooks)\//.test(file) ||
  /^src\/(root|routes|entry\.\w+)\.ts$/.test(file) ||
  (file.startsWith("src/routes/") &&
    (!file.startsWith(SHARED_WITH_CHECKOUT) || file.endsWith("/route.ts")));

const refused_package = (name: string) =>
  /^(react|react-dom|react-router|better-auth|@better-giving\/ui)(\/|$)|^@react-router\/|^virtual:/.test(
    name
  );

/** what a module loads when it runs: types are erased, and a dynamic import
 * waits for its caller */
function loads(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(ROOT, file), "utf8"),
    ts.ScriptTarget.Latest
  );
  const found: string[] = [];
  for (const s of source.statements) {
    if (ts.isImportDeclaration(s)) {
      const clause = s.importClause;
      const named = clause?.namedBindings;
      const only_types =
        clause?.isTypeOnly ||
        (clause !== undefined &&
          !clause.name &&
          named !== undefined &&
          ts.isNamedImports(named) &&
          named.elements.length > 0 &&
          named.elements.every((e) => e.isTypeOnly));
      if (!only_types) found.push((s.moduleSpecifier as ts.StringLiteral).text);
    }
    if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly) {
      found.push((s.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return found;
}

/** the app's own file a specifier names, or null for a package */
function file_of(from: string, specifier: string): string | null {
  const alias = Object.entries(ALIASES).find(([a]) => specifier.startsWith(a));
  if (!alias && !specifier.startsWith(".")) return null;
  const base = alias
    ? join(ROOT, alias[1], specifier.slice(alias[0].length))
    : join(ROOT, dirname(from), specifier);
  const hit = ENDINGS.map((e) => base + e).find(
    (f) => existsSync(f) && statSync(f).isFile()
  );
  if (!hit) throw new Error(`${from} imports ${specifier}, which has no file`);
  return relative(ROOT, hit);
}

test("the partner api loads no page, component, route or server build", () => {
  const start = ".server/partner-api/app.ts";
  const importer = new Map<string, string | null>([[start, null]]);
  const refused: string[] = [];
  const path_to = (file: string) => {
    const path: string[] = [];
    for (let f: string | null = file; f; f = importer.get(f) ?? null) {
      path.unshift(f);
    }
    return path.join(" > ");
  };

  for (const file of importer.keys()) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const specifier of loads(file)) {
      const target = file_of(file, specifier);
      if (target === null) {
        if (refused_package(specifier)) {
          refused.push(`${path_to(file)} > ${specifier}`);
        }
        continue;
      }
      if (importer.has(target)) continue;
      if (refused_file(target)) refused.push(`${path_to(file)} > ${target}`);
      else importer.set(target, file);
    }
  }

  expect(refused).toEqual([]);
  // the walk went through the route modules, into the code they call
  expect([...importer.keys()]).toContain(
    ".server/partner-api/routes/payments.ts"
  );
  expect([...importer.keys()]).toContain(".server/partner/gate.ts");
});
