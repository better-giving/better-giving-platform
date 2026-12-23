import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

/** a new copy of the worker answers its first call fast because it loads none of
 * the site's pages or email templates. one import can undo that, so this walks
 * every module it loads and names the import that reaches too far */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ALIASES = { "@/": "packages/core/lib/", "$/": "packages/core/.server/" };
const ENDINGS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

const refused_file = (file: string) =>
  file.endsWith(".tsx") ||
  !/^(apps\/partner-api\/(src|workers)|packages\/core\/(lib|\.server))\//.test(
    file
  );

const refused_package = (name: string) =>
  /^(react|react-dom|react-router|react-email|emails|better-auth|@better-giving\/ui)(\/|$)|^@react-(router|email)\/|^virtual:/.test(
    name
  );

/** what a module loads when it runs: types are erased, and a dynamic import
 * waits for its caller, so it is added only when `lazy` */
function loads(file: string, lazy: boolean): string[] {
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
  if (!lazy) return found;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** the repo file a specifier names, or null for a package */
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

/** every file the worker loads, and the path to each import `refuse` names */
function walk(refuse: {
  file: typeof refused_file;
  package: typeof refused_package;
  lazy: boolean;
}) {
  const start = "apps/partner-api/workers/app.ts";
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
    for (const specifier of loads(file, refuse.lazy)) {
      const target = file_of(file, specifier);
      if (target === null) {
        if (refuse.package(specifier)) {
          refused.push(`${path_to(file)} > ${specifier}`);
        }
        continue;
      }
      if (importer.has(target)) continue;
      if (refuse.file(target)) refused.push(`${path_to(file)} > ${target}`);
      else importer.set(target, file);
    }
  }

  return { files: [...importer.keys()], refused };
}

test("the worker loads only its own code and packages/core, and no component", () => {
  const { files, refused } = walk({
    file: refused_file,
    package: refused_package,
    lazy: false,
  });
  expect(refused).toEqual([]);
  // the walk went through the route modules, into the code they call
  expect(files).toContain("apps/partner-api/src/routes/payments.ts");
  expect(files).toContain("packages/core/.server/pg/db.ts");
});

// loading that file throws without secrets this worker isn't given, so a lazy
// import of it fails the call that waited for it
test("no code of the worker reaches the site's own secrets, even lazily", () => {
  const { files, refused } = walk({
    file: (file) => file === "packages/core/.server/env-site.ts",
    package: () => false,
    lazy: true,
  });
  expect(refused).toEqual([]);
  expect(files.length).toBeGreaterThan(200);
});
