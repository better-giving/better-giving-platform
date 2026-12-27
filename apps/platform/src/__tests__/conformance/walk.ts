import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** the shared corpus the `*-conformance.node.test.ts` sweeps read. these run in
 *  the `node` vitest project: the rest of the suite is browser mode, which has
 *  no `node:fs`. */

const repo = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  ".."
);

const ROOTS = ["apps/platform/src", "packages/ui/src"];
const EXTS = [".ts", ".tsx", ".css"];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXTS.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

/** the class is assembled from its parts: the sweeps read every source file,
 *  this one included, and would flag the class spelled whole */
function k(file: string, family: string, value: string) {
  return `${file} ${family}-${value}`;
}

/** registry-owned spellings in the copied files (packages/ui/bg-design.json,
 *  items `app-shell`, `nav-list`, `top-bar`, `menu`, `avatar`, `input`,
 *  `file-dropzone`, `filter-chips`, `ext-link`, `progress`), as `file token`
 *  pairs: the registry changes them by a release, so a sweep that disagrees
 *  with one reports a registry gap to the design-system PM and not drift here.
 *  a pair that stops being spelled is dead weight, so each sweep fails on an
 *  unused one. */
export const REGISTRY_SPELLINGS = {
  // the ladder has no 1.375 / 2.75 / 2.875 rung and the shell uses calc()
  spacing: [
    k("app-shell.tsx", "pe", "4.25"),
    k("app-shell.tsx", "px", "2.75"),
    k("app-shell.tsx", "px", "[calc(var(--spacing)*1.375)]"),
    k("app-shell.tsx", "my", "[calc(0.5lh-var(--spacing)*2)]"),
    k("app-shell.tsx", "ms", "[calc(var(--spacing)*1.375)]"),
    k("app-shell.tsx", "ps", "[calc(var(--spacing)*2.875)]"),
    k("avatar.tsx", "me", "[calc(var(--avatar-overlap)+var(--avatar-ring-w))]"),
    k("nav-list.tsx", "my", "[calc(0.5lh-var(--spacing)*2)]"),
    // the search input's icon inset: 10px icon inset + 20px icon + 8px gap, 38px
    k("form/input.tsx", "ps", "9.5"),
    // the dropzone's 2px drag edge takes 1px of its padding
    k("file-dropzone.tsx", "px", "[calc(var(--spacing)*4-1px)]"),
    k("file-dropzone.tsx", "px", "[calc(var(--spacing)*3-1px)]"),
    k("file-dropzone.tsx", "py", "[calc(var(--spacing)*5-1px)]"),
    k("file-dropzone.tsx", "py", "[calc(var(--spacing)*3-1px)]"),
    k("file-dropzone.tsx", "py", "[calc(var(--spacing)*2-1px)]"),
    // a filter chip is 28px tall: a 20px line, 3px above and below, its edge
    k("filter-chips.tsx", "py", "0.75"),
    // the new-tab icon scales with the text it follows
    k("ext-link.tsx", "ms", "[.25em]"),
  ],
  // the sidebar's width transition names the house curve out loud
  motion: [k("app-shell.tsx", "ease", "in-out")],
  // the phone drawer is a full-height sheet on --card, not a popover
  surface: [k("app-shell.tsx", "shadow", "floating")],
  // reduced motion swaps the progress fill for flat stripes
  elevation: [k("progress.tsx", "shadow", "none")],
};

/** `file token` for a repo-relative path inside the registry's components */
export const registry_key = (file: string, token: string) =>
  `${file.replace("packages/ui/src/components/", "")} ${token}`;

export interface Source {
  /** repo-relative, "/"-separated */
  file: string;
  text: string;
}

/** repo-relative path + text of every scanned file, sorted. the calling sweep
 *  is skipped — it spells its own needles out — so pass its `import.meta.url`.
 *  `transform` is how a sweep that reads raw text rather than `className=`
 *  attributes blanks comments before the search runs. `roots` are
 *  repo-relative; a dot-named one (`packages/core/.server`) is walked, though
 *  dot-named entries below a root are not. */
export function sources_of(
  meta_url: string,
  transform: (text: string) => string = (t) => t,
  roots: string[] = ROOTS
): Source[] {
  const self = relative(repo, fileURLToPath(meta_url)).split(sep).join("/");
  return roots
    .flatMap((r) => walk(join(repo, r)))
    .map((f) => ({
      file: relative(repo, f).split(sep).join("/"),
      text: transform(readFileSync(f, "utf8")),
    }))
    .filter((x) => x.file !== self)
    .sort((a, b) => a.file.localeCompare(b.file));
}
