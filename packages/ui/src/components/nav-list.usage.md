# nav-list

Registry item `nav-list` (files: `components/nav-list.tsx`, `helpers/theme-host.ts`). Needs the `tokens` item, the `badge` item (for the count), the `tooltip` item (the rail's tips and flyouts share its popup shell and motion in `components/popup.ts`), `react`, `react-router`, `@ark-ui/react` and `lucide-react` (a parent's chevron).

A list of navigation links, not tabs: each row is a link to a page of its own and the current one carries `aria-current="page"`. One item serves the app sidebar's rows, with a parent row over a section's pages (Settings over Profile, Page, Notifications, …), and a page's own section nav. Sections that switch panels in place on one page are the `tabs` item's (a page header's `tabs`).

## API

`import { NavList, type NavItem, type NavLink, type NavParent, type NavGroup } from "./components/nav-list"`.

```tsx
<NavList
  aria-label="Sidebar"
  groups={[
    { items: [
      { label: "Dashboard", to: "/", icon: <LayoutDashboard /> },
      { label: "Inbox", to: "/inbox", icon: <Inbox />, count: 12 },
      { label: "Campaigns", to: "/campaigns", icon: <Megaphone />, current: true },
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
  - `section` takes `items`: one list. From 768px it is the same rows, stacked. Under 768px it is a sideways-scrolling row on a hairline under a 28px fade at its end (the left end under `dir="rtl"`); the `<nav>` scrolls and the list, as wide as its links, draws the hairline, so the current link's underline covers it whole: 44px links, 14px semibold, `--gray-11`, the current one underlined 2px in `--primary` and inked `--accent-11`, no hover fill. The scrollbar is hidden; the row scrolls by touch, wheel and Tab. As it mounts, and whenever the current link changes, the row scrolls sideways to centre the current link as far as it can, so the reader sees where they are; only the row moves, never the page. It moves at once on mount and under `prefers-reduced-motion`, and smoothly otherwise.
- `NavItem` is a `NavLink` or, in `rows`, a `NavParent`.
- `NavLink`: `label`; `to` (a react-router `Link`, needs a router above it) or `href` (a plain `<a>`); `icon`, a lucide glyph element, drawn 16px in the label's ink and centred on the label's first line (a glyph may be an `img` in the same 16px box: contained, `--radius` corner, no tint. Use transparent or already-rounded colour marks; a monochrome mark stays an `svg`. The row fill shows around it); `count`, a neutral `Badge` at the row's end, on the label's first line (the `lead-row` and `lead-1lh` rule), drawn only when above 0; `current`, which writes `aria-current="page"`. The app decides which link is current.
- `NavParent` (rows only): `label`, `icon`, and `children`, the `NavLink`s of a section's pages; `children_label` names their list and the rail's flyout, default `"<label> sections"` ("Settings sections"). The parent holds no page of its own, so it takes no `to`, `href`, `count` or `current`:
  - In the open sidebar (and the app shell's drawer) it is a link to its first child (`to` or `href`) with `aria-expanded`, the row's look, a 16px chevron at its end pointing to the inline end while closed and turned down while open, 600 and no fill while open. The route alone opens it: while one of its children is current the list is in the page, the link says `aria-expanded="true"` and its `aria-controls` names the list; off its pages the list is not in the page and the link says `aria-expanded="false"`. A press follows the link (to the first child, which opens it) and toggles nothing itself. Its children are a list named by `children_label` under it (a `<ul>`, not a second landmark), 2px apart and 4px under it, with no indent, no padding and no edge: each child is the same row, its glyph and label on the top-level rows' edges and its fill as wide as theirs (at a 256px sidebar with the nav 12px in, glyphs at 24px and labels at 52px from the panel's edge).
  - With `tips` (the icon-only rail) it is a link to its first child, `aria-current="true"` and filled `--secondary-active` while one of its children is the page, with a flyout of all of them: a `nav` named by `children_label`, the floating shell (`--popover`, a 1px `--hairline` edge, `--shadow-floating`, the card corner) 8px in and at least 12rem wide, 8px past the rail's edge with its title (the parent's label, 14px 600, `aria-hidden` since the nav's name says it) on the row and on the rows' 12px inset. It opens on hover (where the pointer can hover and is fine) and on keyboard focus only: a tap or a click on the link follows it to the first child and opens nothing, and the focus it gives the link opens nothing either; its rows show their labels and counts, so a count's dot stays hidden there; Tab from the link moves into its links, Escape closes it however it opened, focus inside it moving back to the link and focus anywhere else staying put (the focus Escape leaves on the link opens nothing until the link is left), Enter on one of its links follows it and closes it the same way, focus back on the link where the page stays, and focus or a press elsewhere closes it. It is Ark UI's popover, controlled, in a portal like the tips (so the rail's rules for its own labels never reach it), and positioned `fixed`. A 26px strip on its start edge reaches back over the gap (the flyout's own 1px edge, the 8px, the rail's 1px edge and 14px inset) and 2px over the row's end, so the pointer crosses from the row into it.
- `tips` (rows only): each row gets a tooltip at its inline end (the right, or the left in a right-to-left page, read from the row's direction), centred on it and 8px past the rail's edge (the end of the `<aside>` the nav sits in, so the nav's own padding never puts the tip over the rail; outside an `<aside>`, 8px past the row), naming it on hover and keyboard focus, its count after a middle dot ("Gifts · 12"). It is the floating shell (`--popover`, a 1px `--hairline` edge, `--shadow-floating`, the card corner, 16px in, 14px text) on Ark UI's tooltip, in a portal: in the nearest element above the row that sets a theme (`data-theme`, `.dark` or `.light`) or is an open modal dialog, else at the end of `<body>`, and positioned `fixed`, so a themed rail's tip keeps its theme, as the `menu` item's panel does. Turn it on for an icon-only rail, whose labels are out of sight (an app shell passes its `collapsed`); the link keeps its own name, so the tip only shows it.
- `classes`: appended last, on the `<nav>`. Padding around the list is the container's.

A row is 36px at least (2.25rem): 8px by 12px, 14px medium, the glyph 12px before the label, the 6px corner. Hovered it fills `--gray-4`; current it fills `--secondary-active`, hovered too. A long label wraps; its count stays on the first line. Inks:

| Row | Glyph and label |
| --- | --- |
| Top-level (and a parent), at rest, hovered or current | `--gray-12` |
| A parent's child (and a flyout row), at rest | `--gray-11` |
| A parent's child (and a flyout row), hovered or current | `--gray-12` |
| The section variant's rows from 768px | label `--gray-12`, glyph `--gray-11` (`--gray-12` when current) |

In the example theme's dark look a child's resting `--gray-11` on the sidebar's `--card` measures Lc 59.8, a miss pinned by name in the APCA ledger.

### The collapsed rail's hook

Each part carries `data-part`: `label`, `count`, and `dot`, a `--primary` 8px dot at the row's top end that stands in for the count. The dot draws only under an ancestor with `data-collapsed` (an app shell's icon-only rail, which draws the rest of that look: the label and the count out of sight but kept in the accessible name). Nothing else here changes under `data-collapsed`.

## Accessibility

- A `<nav>` named by `aria-label`, holding lists of links; the current page is `aria-current="page"`, never a selected tab. Arrow keys do nothing special; Tab moves through the links.
- A parent is a link to its first child with `aria-expanded` (and `aria-controls` while its list is in the page); its list is named, so a reader hears "Settings sections" without a second landmark. In the rail, the parent's link carries `aria-current="true"` while a child is the page, and is a disclosure of its flyout, a `nav` of its own: `aria-expanded`, and `aria-controls` while the flyout is in the page, but no `aria-haspopup`, whose values name a menu, listbox, tree, grid or dialog and never a `nav`; the flyout's title is `aria-hidden`.
- A link's name is its label and its count ("Inbox 12"); the glyph and the dot are `aria-hidden`.
- Focus shows the 2px `--ring` outline 2px inside the row, so a scrolling or clipping container does not cut it.
- Under forced colors the current row's fill is gone, so it draws a 2px `Highlight` ring 2px inside instead (the focus ring takes its place while it has focus); under 768px the section row keeps its underline in `Highlight` instead.

## Theming

Reads `--gray-4`, `--gray-11`, `--gray-12`, `--secondary-active`, `--primary`, `--accent-11`, `--hairline`, `--ring`, `--radius`, and for the flyout `--popover`, `--shadow-floating` and `--radius-card`, which alias scale steps, so a theme or `.dark` recolors it. Under forced colors the narrow row's underline is `Highlight` on the current link and `Canvas` on the others.
