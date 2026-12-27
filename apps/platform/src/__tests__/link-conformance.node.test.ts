import { describe, expect, test } from "vitest";
import { sources_of } from "./conformance/walk";

/**
 * the names sweep for the link primitive. `link` is ink, hover ink, the hover
 * and focus underline and the focus ring, spelled once in
 * packages/ui/src/styles/utilities.css; before it existed the treatment was
 * spelled per site, six ways across 139 of them, and every spelling was
 * on-system — so nothing but this sweep separates a link from a seventh way of
 * writing one.
 *
 * hence the `node` vitest project: the rest of the suite runs in browser mode,
 * which has no `node:fs`.
 */

const sources = sources_of(import.meta.url);

const utilities = sources.find(
  (x) => x.file === "packages/ui/src/styles/utilities.css"
);

/** `<a` / `<Link` / `<NavLink` / `<ExtLink` and everything up to its `>`, so a
 *  className reads the same here whether it is a string, a template or the
 *  `({ isActive }) => …` callback a NavLink takes. quotes and braces are
 *  tracked because a `>` inside either is not the end of the tag. */
function link_tags(text: string) {
  const out: { n: number; body: string }[] = [];
  const re = /<(?:a|Link|NavLink|ExtLink)(?=[\s/>])/g;
  let m: RegExpExecArray | null;
  // the exec loop idiom
  while ((m = re.exec(text)) !== null) {
    let depth = 0;
    let quote: string | null = null;
    let i = m.index + m[0].length;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote && text[i - 1] !== "\\") quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    out.push({
      n: text.slice(0, m.index).split("\n").length,
      body: text.slice(m.index, i),
    });
  }
  return out;
}

/** a class constant declared beside the component rather than on the tag. the
 *  tag scan cannot see one, and it is where the two largest hand-spellings
 *  live — a whole footer and a whole marketing nav each. */
function link_consts(text: string) {
  const lines = text.split("\n");
  return lines.flatMap((line, i) => {
    if (!/^const \w*link\w*\s*=/i.test(line.trim())) return [];
    // through to the end of the declaration: the marketing nav's is an arrow
    // whose template literal sits on the next line.
    const end = lines.findIndex((l, j) => j >= i && l.trimEnd().endsWith(";"));
    return [
      { n: i + 1, body: lines.slice(i, (end < 0 ? i : end) + 1).join(" ") },
    ];
  });
}

/** the class text of a tag: its `className=` value, whatever form it takes,
 *  and nothing else. a `to` or an `href` beside it is a url, and a url that
 *  happens to read `with-border` is not an edge. */
function class_text(body: string): string {
  const at = body.search(/\bclass(?:Name|es)?=/);
  if (at < 0) return body;
  let i = body.indexOf("=", at) + 1;
  if (body[i] === '"' || body[i] === "'") {
    const end = body.indexOf(body[i], i + 1);
    return body.slice(i + 1, end < 0 ? undefined : end);
  }
  if (body[i] !== "{") return body.slice(i);
  let depth = 0;
  const start = i;
  for (; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}" && --depth === 0) break;
  }
  return body.slice(start + 1, i);
}

const tokens = (value: string) =>
  value
    .replace(/[`"'{}$?()]/g, " ")
    .split(/[\s,]+/)
    .filter(Boolean);

const bare = (c: string) => c.split(":").pop() ?? c;

const hover_spellings = (text: string) =>
  [
    ...text.matchAll(
      /hover:(text-[a-z0-9-]+(?:\/\d+)?|underline|no-underline)/g
    ),
  ]
    .map((m) => m[1])
    .filter((v, i, a) => a.indexOf(v) === i);

/** every class value that holds `link`, on any element: a button wears it too. */
const link_values = (text: string) =>
  [...text.matchAll(/\bclass(?:Name|es)?=(?=["'{])/g)].flatMap((m) => {
    const body = class_text(text.slice(m.index));
    if (!tokens(body).includes("link")) return [];
    return [{ n: text.slice(0, m.index).split("\n").length, body }];
  });

/** the underline utilities written beside `link`, under any variant. */
const underlines_beside_link = (text: string) => {
  const all = tokens(text);
  if (!all.includes("link")) return [];
  return all.filter((c) =>
    /^!?(?:(?:no-)?underline!?$|underline-offset-|decoration-)/.test(bare(c))
  );
};

/** a link that paints a surface of its own — a menu row, a tile, a tab. its
 *  ink shift is one part of a treatment that also moves a fill or an edge, so
 *  it is not the text link this recipe is for, and `link`'s brand ink at rest
 *  would be wrong on every one of them. a `card` link is a tile by name: the
 *  card has no edge to firm, so its hover is a fill shift (`hover:bg-panel`)
 *  beside the ink. */
const paints_surface = (text: string) =>
  text.includes("data-highlighted") ||
  tokens(text)
    .map(bare)
    .some(
      (c) =>
        c === "card" ||
        c.startsWith("bg-") ||
        c === "border" ||
        /^border-/.test(c)
    );

/** the registry's new-tab link, never edited here: it writes `link`'s look out
 *  in its own classes, the underline included */
const REGISTRY_LINK = "packages/ui/src/components/ext-link.tsx";

/**
 * links whose ink is deliberately not the brand colour, by file and by the
 * spelling each keeps. semantic ink on a coloured ground, or a nav whose
 * current item is its ink: converting either would break a pairing the ledger
 * has measured, or erase a state the recipe has no rung for.
 */
const exempt: Record<string, string[]> = {
  // the contrast-ink ladder on a --primary fill, measured in
  // packages/brand/design-system.md → "`--primary-fg` alpha steps". the ramp
  // carries no second rung for ink on a brand ground, so these two keep the
  // treatments they have.
  "apps/platform/src/components/footer/footer.tsx": ["text-primary-fg"],
  // the registry's crumb trail inks a link's hover on its own (registry-owned,
  // `breadcrumb`), the hover step of the trail's gray-11 ink
  "packages/ui/src/components/breadcrumb.tsx": ["text-gray-12"],
  [REGISTRY_LINK]: ["underline"],
  "apps/platform/src/components/chrome/announcement-banner.tsx": ["underline"],
  // the one pillar tile filled with --primary, in a row of tinted ones: its
  // link inherits that band's contrast ink, while the tile beside it takes
  // `link` on the ordinary ground.
  "apps/platform/src/routes/_landing._index/pillars.tsx": ["underline"],
  // the error ink of a destructive row action, in a table of otherwise ordinary
  // links
  "apps/platform/src/routes/admin.$id.forms/table.tsx": [
    "text-destructive-subtle-fg",
  ],
  "apps/platform/src/routes/dashboard.forms/table.tsx": [
    "text-destructive-subtle-fg",
  ],
  // a nav that marks its current item by ink alone: `link` paints every item
  // the brand colour and the current one stops being visible. the state table
  // in packages/brand/design-system.md carries the blank.
  "apps/platform/src/components/header/marketing-header.tsx": ["text-primary"],
};

const recipe =
  utilities?.text.match(/@utility link \{\n([\s\S]*?)\n\}/)?.[1] ?? "";

describe("the link recipe", () => {
  test("carries ink, hover ink, the hover and focus underline and the focus ring, and nothing else", () => {
    // not size, not weight, not spacing, not display: those are the caller's,
    // the same split the type roles keep by holding no colour. a display or a
    // font-weight baked in here is a decision every one of the 139 call sites
    // would then have to cancel.
    // the hover rung sits in the registry's fine-pointer media query, so a
    // touch tap does not leave a stuck hover; the wrapper is unwrapped here and
    // asserted on its own below.
    const flat = recipe
      .replace("@media (hover: hover) and (pointer: fine) {", "")
      .replace("&:hover {", "");
    const decls = [...flat.matchAll(/([a-z-]+):\s*([^;]+);/g)].map(
      (m) => `${m[1]}: ${m[2]}`
    );
    expect(decls).toEqual([
      "color: var(--link)",
      "text-underline-offset: 2px",
      "color: var(--link-hover)",
      "text-decoration-line: underline",
      "text-decoration-line: underline",
      "outline: 2px solid var(--ring)",
      "outline-offset: 2px",
    ]);
    // the house focus trigger, and the only one: `:focus` here would ring a
    // link on a pointer press that no control in components.css rings.
    expect(recipe).toContain("&:focus-visible {");
    expect(recipe).not.toMatch(/&:focus\s*\{/);
  });

  test("the hover rung fires on a fine pointer only", () => {
    expect(recipe).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{\s*&:hover \{\s*color: var\(--link-hover\);/
    );
  });

  test("both rungs are the ramp's own tokens", () => {
    // --link and --link-hover are step aliases the theme generator picks per
    // appearance (accent 11/12, rest and hover, in light and in dark). a
    // color-mix or an alpha here would be a value nobody generated and nobody
    // re-measures when the ramp moves.
    expect(recipe).not.toMatch(/color-mix|oklch\(|#[0-9a-f]{3}/i);
  });

  test("the theme sets --link on accent-11 and --link-hover on accent-12, in light and in dark", () => {
    // the recipe reads var(--link): an undefined one paints nothing and
    // inherits, with no error anywhere. the rungs are radix's text steps, 11
    // at rest and 12 hovered, in both appearances. literals here, since
    // reading them back out of the theme would only compare it to itself.
    const theme =
      sources.find(
        (x) => x.file === "packages/ui/src/styles/themes/default.css"
      )?.text ?? "";
    const appearance = (scheme: "light" | "dark") => {
      const at = theme.indexOf(`color-scheme: ${scheme};`);
      const next = theme.indexOf("color-scheme:", at + 1);
      return at < 0 ? "" : theme.slice(at, next < 0 ? undefined : next);
    };
    const rung = (block: string, name: string) =>
      [...block.matchAll(new RegExp(`^\\s*--${name}:\\s*([^;]+);`, "gm"))].map(
        (m) => m[1]
      );
    for (const scheme of ["light", "dark"] as const) {
      const block = appearance(scheme);
      expect({ scheme, link: rung(block, "link") }).toEqual({
        scheme,
        link: ["var(--accent-11)"],
      });
      expect({ scheme, hover: rung(block, "link-hover") }).toEqual({
        scheme,
        hover: ["var(--accent-12)"],
      });
    }
  });
});

describe("a link does not hand-spell its own hover or underline", () => {
  test("the classifier separates a text link from a row and a button", () => {
    // the shapes the sweep has to tell apart, as the tree writes them.
    const cases: [string, boolean][] = [
      // text links: the six spellings the recipe replaces
      ['<Link className="text-primary hover:text-primary">', true],
      ['<ExtLink className="text-primary hover:text-primary/80">', true],
      ['<a className="text-primary hover:underline">', true],
      ['<NavLink className="font-medium hover:text-primary">', true],
      ['<Link className="text-gray-11 hover:text-gray-12">', true],
      ['<a className="text-primary underline hover:no-underline">', true],
      // rows, tiles and tabs: the ink moves with a fill or an edge
      [
        '<a className="hover:bg-gray-3 px-3 py-2 rounded text-gray-11 hover:text-gray-12">',
        false,
      ],
      [
        '<Link className="card flex items-center hover:bg-panel hover:text-primary">',
        false,
      ],
      ['<Link className="card flex items-center hover:text-primary">', false],
      [
        `<Link className={\`px-3 py-1 rounded \${active ? "bg-primary text-primary-fg" : "text-gray-11 hover:text-gray-12"}\`}>`,
        false,
      ],
      // a link already on the recipe
      ['<Link className="link text-sm font-medium">', false],
      // a button styled as a link is not a link: it submits, and its own
      // recipe is `.btn-ghost` or a bare glyph
      ['<button className="text-primary hover:text-primary">', false],
      ['<button type="submit" className="text-xs hover:underline">', false],
    ];
    const got = cases.filter(([src, want]) => {
      const t = link_tags(src)[0];
      const cls = t ? class_text(t.body) : "";
      const flagged =
        !!t && hover_spellings(cls).length > 0 && !paints_surface(cls);
      return flagged !== want;
    });
    expect(got).toEqual([]);
  });

  test("no link spells a hover of its own", () => {
    // `link` IS the ink and the hover ink, so a `hover:text-*` beside it is the
    // hand-spelling the name replaced — and two same-layer utilities resolve by
    // stylesheet source order, not by class-string order, so which one paints
    // is a coin flip either way.
    const offenders = sources.flatMap((x) =>
      [...link_tags(x.text), ...link_consts(x.text)].flatMap(({ n, body }) => {
        const cls = class_text(body);
        if (paints_surface(cls)) return [];
        const spellings = hover_spellings(cls);
        const allowed = exempt[x.file] ?? [];
        const bad = spellings.filter((s) => !allowed.includes(s));
        return bad.length
          ? [`${x.file}:${n} hover:${bad.join(" hover:")}`]
          : [];
      })
    );
    expect(offenders).toEqual([]);
  });

  test("the underline reader takes every form a class is written in", () => {
    const cases: [string, string[]][] = [
      ['<a className="link underline">', ["underline"]],
      ['<button type="button" className="underline link">', ["underline"]],
      [
        '<ExtLink classes="link decoration-1 underline-offset-4">',
        ["decoration-1", "underline-offset-4"],
      ],
      ['<Link className="link hover:no-underline">', ["hover:no-underline"]],
      [
        `<Link\n  className={\`link \${\n    on ? "underline" : ""\n  }\`}\n>`,
        ["underline"],
      ],
      ['const link_cls = "link underline";', ["underline"]],
      // `link` alone, and an underline on what is not one
      ['<a className="link font-medium">', []],
      ['<span className="underline">', []],
    ];
    const got = cases.map(([src]) => [
      src,
      [...link_values(src), ...link_consts(src)].flatMap(({ body }) =>
        underlines_beside_link(class_text(body))
      ),
    ]);
    expect(got).toEqual(cases);
  });

  test("nothing writes an underline beside `link`", () => {
    // `link` draws its own on hover and keyboard focus. a class written beside
    // it draws one at rest, restyles it, or takes the hover's away.
    const written = sources.filter((x) => x.file !== REGISTRY_LINK);
    const offenders = written.flatMap((x) =>
      [...link_values(x.text), ...link_consts(x.text)].flatMap(
        ({ n, body }) => {
          const bad = underlines_beside_link(class_text(body));
          return bad.length ? [`${x.file}:${n} ${bad.join(" ")}`] : [];
        }
      )
    );
    expect(offenders).toEqual([]);
  });

  test("every exemption is still a link that needs one", () => {
    // an exemption outlives the site it was written for: the file gets deleted,
    // the link gets swept, and the entry stays behind granting cover to the
    // next hand-spelled one written there.
    const stale = Object.entries(exempt).flatMap(([file, spellings]) => {
      const src = sources.find((x) => x.file === file);
      if (!src) return [`${file}: no such file`];
      const found = [...link_tags(src.text), ...link_consts(src.text)].flatMap(
        ({ body }) => hover_spellings(class_text(body))
      );
      return spellings
        .filter((s) => !found.includes(s))
        .map((s) => `${file}: hover:${s} is no longer spelled here`);
    });
    expect(stale).toEqual([]);
  });
});
