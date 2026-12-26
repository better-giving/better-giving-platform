# page-header

Registry item `page-header` (file: `components/page-header.tsx`). Needs the `tokens` item, the `top-bar` item (for `Crumbs`), the `button` item, the `menu` item 1.5.0 (More's menu), `react`, `react-router` and `lucide-react`.

The top of a page's content: its actions and its sections, a registry `TabList` the page passes in, and, on a nested page, the trail of pages above it ending in the page's name.

**No visible page title.** The tab title and the active sidebar row already say where the reader is, so a page with a sidebar entry (a top-level page, or a sub-item such as Settings › Profile) shows no title, no status line and no crumbs: its `h1` is in the page, visually hidden, and the header is one end-aligned row of actions with the tabs under it, or just the hidden `h1` when it has neither. Only a nested or hidden page (one campaign's own page, with no sidebar entry) shows a trail, and then there is no separate title: the trail's last item, the current page's name at 14px, is the page's one `h1`.

## API

`import { PageHeader, type PageAction } from "./components/page-header"`.

A page with a sidebar entry passes `title` for its hidden `h1`, and its actions and tabs if it has any:

```tsx
<PageHeader
  title="Campaigns"
  secondary={[{ label: "Share your page", icon: <Share />, onSelect: share }]}
  primary={<Button variant="primary">New campaign</Button>}
/>
```

A nested page passes `parents`:

```tsx
<Tabs value={section} onValueChange={(d) => set_section(d.value)}>
  <PageHeader
    parents={[{ label: "Campaigns", to: "/campaigns" }]}
    title="Spring clean-up fund"
    badge={<Badge variant="success">Live</Badge>}
    description="Ends 30 Nov"
    primary={<Button variant="primary" is_loading={publishing} loading_text="Publishing…" onClick={publish}>Publish</Button>}
    more={
      <>
        <MenuItem value="preview" icon={<Eye />} to="/campaigns/spring/preview">Preview</MenuItem>
        <MenuItem value="share" icon={<Share />} onSelect={share}>Share</MenuItem>
        <MenuItem value="duplicate" icon={<Copy />} onSelect={duplicate}>Duplicate</MenuItem>
        <MenuSeparator />
        <MenuItem value="delete" icon={<Trash />} destructive onSelect={confirm_delete}>Delete campaign</MenuItem>
      </>
    }
    tabs={
      <TabList aria-label="Campaign sections">
        <Tab value="overview">Overview</Tab>
        <Tab value="updates">Updates</Tab>
      </TabList>
    }
  />
  <TabPanel value="overview">…</TabPanel>
  <TabPanel value="updates">…</TabPanel>
</Tabs>
```

- `title` (required): the page's name, its one `h1`. Without `parents` it is visually hidden (`sr-only`), so a screen reader still gets one page heading. With `parents` it is the current crumb: 14px at 600 in `--gray-12` and the body face, with `aria-current="page"` on the `h1`; a long name wraps, hanging under its own first word, and is never cut with an ellipsis.
- `parents`: `[Crumb, ...Crumb[]]` (the `top-bar` item's `Crumb`), only the pages above this one, nearest last, at least one. The current page is `title`, never an item. It was `crumbs` before 2.0.0; the old name is a type error, even through a spread (`crumbs?: never`). Leave it out on a page with a sidebar entry. The trail is 14px: parents in `--gray-11` (`--gray-12` hovered, pressed too), each followed by a 14px chevron, 8px between link, chevron and name, all on first baselines. Nothing folds at any width: the trail wraps. A parent keeps its width on the first line and never truncates; one wider than the line wraps inside its link, so the page never scrolls sideways. The name's item has an 8rem basis, so it drops under the parents only when less than that is left on their line. See `Crumbs`' `heading` in the `top-bar` note.
- `crumbs_label`: the trail's `<nav>` name, default "Breadcrumb"; pass the page language's word.
- `badge` (only with `parents`; a type error without): a status after the current crumb, a `Badge`. It sits in the `lead-1lh` box on the name's first line, so it stays there when the name wraps.
- `description` (only with `parents`; a type error without): the status line under the trail, 14px in `--gray-11`, 4px under it. Give it one fact or one short sentence, not facts joined by a character.
- `secondary`: `PageAction[]`, each `{ label, icon?, onSelect? }` with `to` or `href` for a link. From 640px they are secondary buttons before the primary. Under 640px they leave the bar and become the More menu's first rows, above the page's own rows (Duplicate) and ahead of the destructive one. Use it for one other action. A page with a primary and several other actions shows the primary beside More and lists the rest in `more`, at every width: a row of equal buttons hides which one matters.
- `primary`: the primary `Button`. Under 640px it fills the row beside More.
- `primary_width`: `"fill" | "own"`, default `"fill"`. The primary's width under 640px. `"own"` keeps the button as wide as its label, at the end of the row, 8px before More, for an app whose phone pages keep one small action there. Use one or the other across an app. More's menu is still as wide as the row. From 640px it changes nothing.
- `more`: the More menu's rows (the `menu` item's `MenuItem` and `MenuSeparator`), behind a secondary icon button (`ellipsis`) named `more_label` (default "More actions"), opening bottom-end. More shows when there are rows for it: from 640px only with `more`, under 640px also when `secondary` moved in. Under 640px the menu is as wide as the row of actions, both edges on the row's, so it lines up with the page's content whatever its gutter; from 640px it is as wide as its rows, up to 20rem.
- `tabs`: the `tabs` item's `TabList`, inside the page's `Tabs`, 16px under the row of actions or the trail (the header's 12px gap and 4px more). It scrolls sideways when it runs out of room, and under 640px its end fades out over 28px (the left end under `dir="rtl"`). The scroller is padded 4px (negative margins take it back), so a tab's ring is drawn whole. Its hairline is the header's only rule: without tabs there is none.
  - Tabs or links: `tabs` are for sections that are panels of this page, switched in place: one tab stop, the arrow keys between them, a `TabPanel` each. When each section is a page of its own, with its own URL, use the `nav-list` item's `section` variant under the header instead: links, the current one `aria-current="page"`, each reached by Tab.
- `classes`: appended last, on the `<header>`. With no actions and no tabs and no `parents` there is no `<header>`, only the hidden `h1`, so nothing to append to.

The parts are 12px apart. On a page with a sidebar entry the page starts at the main area's own top padding (32px from 768px, 24px under it): nothing is added for the missing title, and with no actions or tabs the header is the hidden `h1` alone, so it adds no box and no gap to the main area. With actions they are one row at the end (`justify-end`, 36px buttons) and the tabs sit under it. On a nested page the trail and the status line under it (the trail block) are the start of the row and the actions its end, centered on that block (on the trail alone when there is no status line); the actions wrap under it when the row runs out of room. Every part but the title is optional, and an absent part leaves no space.

## Accessibility

- One `h1`, the title, in both shapes: visually hidden without `parents`, and with them the trail's last item, in a `navigation` named `crumbs_label` ("Breadcrumb"), with `aria-current="page"` on the `h1` itself. Without `parents` there is no `navigation` and no `aria-current`.
- Focus on a parent shows the 2px `--ring` outline 2px out; the 8px between link, chevron and name keeps the ring off the chevron.
- The More button announces `aria-haspopup="menu"` and `aria-expanded`, and its menu returns focus to it; the secondary actions that move into it under 640px are `display: none` as buttons there, so each is reached once.
- A busy primary is the `button` item's `is_loading`: `aria-busy`, its own "…" label, focus kept. A disabled tab is the `tabs` item's `disabled`, skipped by the arrows.
- The status reads after the current crumb, in source order.
- Under forced colors the selected tab keeps its underline in `Highlight` and the others take `Canvas` (the `tabs` item, 1.0.1 or later).

## Theming

Reads `--gray-11`, `--gray-12` and `--hairline` (and what the button, menu and tabs items read), which alias scale steps, so a theme or `.dark` recolors it.

## Migrating from 1.x

2.0.0 has two shapes. A page with a sidebar entry passes `title` only (its hidden `h1`); a nested page passes `parents`. The old `crumbs` prop is a type error (even through a spread), so an update cannot compile green and show each nested page's name twice. Needs `top-bar` 1.1.0.

- Pages with a sidebar entry (a top-level page, or a sub-item such as Settings › Profile): drop `crumbs`, `description` and `badge` (the type check refuses them) and keep `title`, now the hidden `h1`. The visible title and its status line are gone; the tab title and the active nav row say where the reader is.
- Nested or hidden pages: rename `crumbs` to `parents` and drop the current page from it. `crumbs={[{ label: "Campaigns", to: "/campaigns" }, { label: "Spring clean-up fund" }]}` with `title="Spring clean-up fund"` becomes `parents={[{ label: "Campaigns", to: "/campaigns" }]}`. `badge` and `description` stay, as the status after the current crumb and the status line under the trail.
- When the page header shows `parents`, give the top bar `title` only and drop its `crumbs`. A 3.x app that showed a trail in the top bar above a page header still has two `Breadcrumb` navs, the page's name twice and two back controls on a phone after the steps above.
- Expect the nested page's name to be 14px: it sits in the trail after the parents, with no large heading anywhere.
