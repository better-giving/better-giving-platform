# nav-list

Registry item `nav-list` (file: `components/nav-list.tsx`). Needs the `tokens` item, the `badge` item (for the count), the `tooltip` item (the rail's tips, and the flyout's motion in `components/popup.ts`), `react`, `react-router`, `@ui-sdk/react`, `@ui-sdk/core` and `lucide-react` (a parent's chevron).

A list of navigation links, not tabs: each row is a link to a page of its own and the current one carries `aria-current="page"`; a link whose page holds the page shown (Applications while an application is open) carries `aria-current="true"`, and a link whose page is loading carries `aria-busy="true"`. One item serves the app sidebar's rows, with a parent row over a section's pages (Settings over Profile, Page, Notifications, …), and a page's own section nav. Sections that switch panels in place on one page are the `tabs` item's (a page header's `tabs`).

## API

`import { NavList, type NavItem, type NavLink, type NavParent, type NavGroup } from "./components/nav-list"`.

```tsx
<NavList
  aria-label="Sidebar"
  groups={[
    { items: [
      { label: "Dashboard", to: "/", icon: <LayoutDashboard /> },
      { label: "Inbox", to: "/inbox", icon: <Inbox />, count: 12, pending: true },
      { label: "Campaigns", to: "/campaigns", icon: <Megaphone />, current: "ancestor" },
    ] },
    { title: "Manage", items: [
      { label: "Settings", icon: <Settings />, children: [
        { label: "Profile", to: "/settings/profile", icon: <UserRound />, current: true },
        { label: "Notifications", to: "/settings/notifications", icon: <Bell /> },
      ] },
    ] },
  ]}
/>

<NavList aria-label="Settings sections" variant="section" items={[
  { label: "Profile", to: "/settings/profile", current: true },
  { label: "Notifications", to: "/settings/notifications" },
]} />
```

- `aria-label` (required): names the `<nav>`.
- `variant`: `"rows" | "section"`, default `"rows"`.
  - `rows` takes `groups`, and `tips`: the sidebar's vertical rows, groups 20px apart. A group with a `title` is a `role="group"` named by its `h2` (12px, bold, uppercase on the label tracking, `--gray-11`); a group without one is a plain list.
  - `section` takes `items`: one list. From 768px it is the same rows, stacked, with the same marks. Under 768px it is a sideways-scrolling row on a hairline under a 28px fade at its end (the left end under `dir="rtl"`); the `<nav>` scrolls and the list, as wide as its links, draws the hairline, so the current link's underline covers it whole: 44px links, 14px semibold, `--gray-11`, the current one underlined 2px in `--primary` and inked `--accent-11`, the ancestor inked `--accent-11` on a 2px `--accent-7` underline, no hover, press or pending fill (a pending link there shows only the progress cursor). The scrollbar is hidden; the row scrolls by touch, wheel and Tab. As it mounts, and whenever the current link changes, the row scrolls sideways to centre the current link (the ancestor, when no link is the page) as far as it can, so the reader sees where they are; only the row moves, never the page. It moves at once on mount and under `prefers-reduced-motion`, and smoothly otherwise.
- `NavItem` is a `NavLink` or, in `rows`, a `NavParent`.
- `NavLink`: `label`; `to` (a react-router `Link`, needs a router above it) or `href` (a plain `<a>`); `icon`, a lucide glyph element, drawn 16px in the label's ink and centred on the label's first line (a glyph may be an `img` in the same 16px box: contained, `--radius` corner, no tint. Use transparent or already-rounded colour marks; a monochrome mark stays an `svg`. The row fill shows around it); `count`, a neutral `Badge` at the row's end, on the label's first line (the `lead-row` and `lead-1lh` rule), drawn only when above 0; `current`: `"page"` (or `true`, the same) for the page shown, which writes `aria-current="page"`, or `"ancestor"` for a link whose page holds the page shown (a list whose detail page is open, a section whose nested page is open), which writes `aria-current="true"`; `pending`, which writes `aria-busy="true"` while the link's page loads after a press. The app decides which link is current, which is the ancestor and when a link is pending: set `pending` from the router's navigation state on the link being navigated to and drop it when the page lands (there `current` moves to it). The link keeps its name, focus, count and tip while pending; nothing is announced, and no string is added.
- `NavParent` (rows only): `label`, `icon`, and `children`, the `NavLink`s of a section's pages; `children_label` names their list and the rail's flyout, default `"<label> sections"` ("Settings sections"). The parent holds no page of its own, so it takes no `to`, `href`, `count`, `current` or `pending`:
  - In the open sidebar (and the app shell's drawer) it is a link to its first child (`to` or `href`) with `aria-expanded`, the row's look, a 16px chevron at its end pointing to the inline end while closed and turned down while open. The route alone opens it: while one of its children is current (`"page"` or `"ancestor"`) the list is in the page, the link says `aria-expanded="true"` and `aria-current="true"`, takes the ancestor's mark (`--accent-11` glyph, label and chevron at 600, no fill) and its `aria-controls` names the list; off its pages the list is not in the page and the link says `aria-expanded="false"`. Closed, a child set `pending` (the first, after a press on the parent, or any other) is out of sight, so the parent takes the pending mark in its place: `aria-busy="true"` and pending's look; open, the child shows its own and the parent takes none. A press follows the link (to the first child, which opens it) and toggles nothing itself. Its children are a list named by `children_label` under it (a `<ul>`, not a second landmark), 2px apart and 4px under it, with no indent, no padding and no edge: each child is the same row, its glyph and label on the top-level rows' edges and its fill as wide as theirs (at a 256px sidebar with the nav 12px in, glyphs at 24px and labels at 52px from the panel's edge).
  - With `tips` (the icon-only rail) it is a link to its first child, `aria-current="true"` and marked as the ancestor (its glyph `--accent-11`, no fill) while one of its children is current, `aria-busy="true"` with pending's look (over the ancestor's ink, still 600) while a child is `pending` and not the page, with a flyout of all of them, each row in its own state (the page filled, an ancestor inked): a `nav` named by `children_label`, the floating shell (`--popover`, a 1px `--hairline` edge, `--shadow-floating`, the card corner) 8px in and at least 12rem wide, 8px past the rail's edge with its title (the parent's label, 14px 600, `aria-hidden` since the nav's name says it) on the row and on the rows' 12px inset. It opens on hover (where the pointer can hover and is fine) and on keyboard focus only: a tap or a click on the link follows it to the first child and opens nothing, and the focus it gives the link opens nothing either; its rows show their labels and counts, so a count's dot stays hidden there; Tab from the link moves into its links, Escape closes it however it opened, focus inside it moving back to the link and focus anywhere else staying put (the focus Escape leaves on the link opens nothing until the link is left), Enter on one of its links follows it and closes it the same way, focus back on the link where the page stays, and focus or a press elsewhere closes it. It stays in the page beside its row and is drawn in the browser's top layer, positioned `fixed`, so nothing clips it; the pointer crosses the gap from the row into it without closing it. A rule an app writes for the rail's own links (`nav a`) reaches the flyout's too: add `:not([popover] *)` to its selector to skip them. The flyout's rows carry no `data-part`.
- `tips` (rows only): each row gets a tooltip at its inline end (the right, or the left in a right-to-left page, read from the row's direction), centred on it and 8px past the rail's edge (the end of the `<aside>` the nav sits in, so the nav's own padding never puts the tip over the rail; outside an `<aside>`, 8px past the row), naming it on hover and keyboard focus, its count after it in `--gray-11`, set apart by a gap. It is the floating shell (`--popover`, a 1px `--hairline` edge, `--shadow-floating`, the card corner, 16px in, 14px text), the `tooltip` item's panel, drawn beside its row in the browser's top layer, so a themed rail's tip keeps its theme. Turn it on for an icon-only rail, whose labels are out of sight (an app shell passes its `collapsed`); the link keeps its own name, so the tip only shows it.
- `classes`: appended last, on the `<nav>`. Padding around the list is the container's.

A row is 36px at least (2.25rem): 8px by 12px, 14px medium, the glyph 12px before the label, the 6px corner. Hovered it fills `--gray-4`, pressed `--gray-5`; current it fills `--secondary-active`, hovered or pressed too. A long label wraps; its count stays on the first line. States:

| State | Attribute | Fill | Glyph and label |
| --- | --- | --- | --- |
| Top-level (and a parent), at rest or hovered | none | none, `--gray-4` hovered | `--gray-12` |
| A parent's child (and a flyout row), at rest | none | none | `--gray-11` |
| A parent's child (and a flyout row), hovered | none | `--gray-4` | `--gray-12` |
| Current, the page | `aria-current="page"` | `--secondary-active` | `--gray-12` |
| Ancestor (and an open parent, and a rail parent over the page) | `aria-current="true"` | none, `--gray-4` hovered, `--gray-5` pressed | `--accent-11` at 600, hovered too |
| Pending (and a closed parent or a rail parent over a pending child) | `aria-busy="true"` | `--gray-5`, hovered too | `--gray-11`, the progress cursor; over the ancestor's ink, still 600 |
| Current and pending | both | `--secondary-active` | `--gray-12`: pending changes nothing on the page |
| The section variant's rows from 768px | as above | as above | label as above, glyph `--gray-11` (`--gray-12` when current, `--accent-11` as the ancestor) |

Pending is the press held: the hover's `--gray-4` and pending's `--gray-5` are one step apart, so the ink and the cursor tell them apart. No opacity and no spinner: the row keeps its name, its count, its focus ring and its tip.

In the example theme's dark look a child's resting `--gray-11` on the sidebar's `--card` measures Lc 59.8, a miss pinned by name in the APCA ledger. Pinned there too: the ancestor's `--accent-11` on `--card` in example dark (59.2) and on `--gray-4` in both darks and on `--gray-5` pressed in both darks and default light (the sidebar's and, from 768px, the section's), pending's `--gray-11` on `--gray-5` in both darks, and the section's `--accent-7` underline on the page in both darks.

### The collapsed rail's hook

Each part carries `data-part`: `label`, `count`, and `dot`, a `--primary` 8px dot at the row's top end that stands in for the count. The dot draws only under an ancestor with `data-collapsed` (an app shell's icon-only rail, which draws the rest of that look: the label and the count out of sight but kept in the accessible name). Nothing else here changes under `data-collapsed`. The collapsed rail of the Ark UI `app-shell` also restyles the flyout: update it with this item.

## Accessibility

- A `<nav>` named by `aria-label`, holding lists of links; the current page is `aria-current="page"`, never a selected tab. A link whose page holds the page shown is `aria-current="true"` ("current" without "page"), so a reader hears where they are inside without a second current page. A pending link is `aria-busy="true"` with its name unchanged; there is no live region (the page that lands says what loaded). Arrow keys do nothing special; Tab moves through the links.
- A parent is a link to its first child with `aria-expanded` (and `aria-controls` while its list is in the page), and `aria-current="true"` while open; its list is named, so a reader hears "Settings sections" without a second landmark. In the rail, the parent's link carries `aria-current="true"` while a child is current, and is a disclosure of its flyout, a `nav` of its own: `aria-expanded`, and `aria-controls` while the flyout is in the page, but no `aria-haspopup`, whose values name a menu, listbox, tree, grid or dialog and never a `nav`; the flyout's title is `aria-hidden`.
- A link's name is its label and its count ("Inbox 12"); the glyph and the dot are `aria-hidden`.
- Focus shows the 2px `--ring` outline 2px inside the row, so a scrolling or clipping container does not cut it.
- Under forced colors the fills and inks are gone, so a ring 2px inside marks each state by its shape: the page a 2px solid `Highlight` ring, the ancestor a 2px dashed `Highlight` ring, a pending row a 2px dotted `CanvasText` ring (over the ancestor's; the page keeps its own). The focus ring takes each one's place while the row has focus. Under 768px the section row draws no ring: its underline is `Highlight` on the current link, dashed `Highlight` on the ancestor.

## From the Ark UI version

This version runs on UI SDK, not Ark UI. Props and looks are the same. A selector on Ark's `data-scope` or `data-state` finds nothing now: the rail's flyout is `[data-slot="hover-card-content"]`, with `data-open` and `data-closed`. `helpers/theme-host.ts` no longer comes with any item. If `update` lists that file as no longer shipped, delete it, unless your own code imports it.

## Theming

Reads `--gray-4`, `--gray-5`, `--gray-11`, `--gray-12`, `--secondary-active`, `--primary`, `--accent-7`, `--accent-11`, `--hairline`, `--ring`, `--radius`, and for the flyout `--popover`, `--shadow-floating` and `--radius-card`, which alias scale steps, so a theme or `.dark` recolors it. Under forced colors the narrow row's underline is `Highlight` on the current link, dashed `Highlight` on the ancestor and `Canvas` on the others.
