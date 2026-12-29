# app-shell

Registry item `app-shell` (file: `components/app-shell.tsx`). Needs the `tokens` item, the `nav-list` item (the sidebar's links), the `avatar` item and the `menu` item (the account, and New's menu), the `bare-icon-button` item (the collapse toggle, the rail's search and New, and the drawer's close), the `button` item (the menu button), the `dialog` item (the drawer), `react` and `lucide-react`.

The app's frame for a signed-in area: a sidebar with the product mark and the collapse toggle, an optional search button and New row, the links and the account, a mobile menu bar under 768px, `<main>`, and an optional footer line under it. From 768px there is no bar over the page and the sidebar collapses to an icon-only rail; under 768px the bar holds a menu button and an optional title; the button opens the sidebar as a drawer carrying the same head, tools and links (a parent and its open list included).

## API

`import { AppShell, type ShellAccount } from "./components/app-shell"`.

```tsx
const [collapsed, set_collapsed] = useState(() => localStorage.getItem("rail") === "1");

<AppShell
  brand={<a href="/" aria-label="Home"><img src={logo} alt="" className="h-9" /></a>}
  search={{ label: "Search supporters, gifts", onPress: open_search }}
  create={{
    label: "New",
    menu: (
      <>
        <MenuItem value="campaign" icon={<Megaphone />} to="/campaigns/new">Campaign</MenuItem>
        <MenuItem value="form" icon={<Blocks />} to="/forms/new">Form</MenuItem>
      </>
    ),
  }}
  groups={[
    { items: [
      { label: "Dashboard", to: "/", icon: <LayoutDashboard /> },
      { label: "Gifts", to: "/gifts", icon: <CircleDollarSign />, count: 12 },
      { label: "Campaigns", to: "/campaigns", icon: <Megaphone />, current: true },
    ] },
    { title: "Manage", items: [
      { label: "Settings", icon: <Settings />, children: [
        { label: "Profile", to: "/settings/profile", icon: <UserRound /> },
        { label: "Page", to: "/settings/page", icon: <FileText /> },
        { label: "Notifications", to: "/settings/notifications", icon: <Bell /> },
        { label: "Members", to: "/settings/members", icon: <UsersRound /> },
      ] },
    ] },
  ]}
  account={{
    name: "Amara Lindqvist",
    org: "Greenfield Food Bank",
    menu: (
      <>
        <MenuHeader title="Amara Lindqvist" meta="amara@example.org" />
        <MenuSeparator />
        <MenuItem value="settings" icon={<Settings />} to="/settings">Account settings</MenuItem>
        <MenuItem value="out" icon={<LogOut />} onSelect={log_out}>Log out</MenuItem>
      </>
    ),
  }}
  phone_title="Campaigns"
  collapsed={collapsed}
  onCollapsedChange={(c) => {
    set_collapsed(c);
    localStorage.setItem("rail", c ? "1" : "0");
  }}
>
  {progress !== undefined && <RouteProgress value={progress} />}
  <PageHeader title="Campaigns" … />
  …
</AppShell>
```

with a footer, passed beside the other props:

```tsx
footer={
  <>
    <span>© 2026 Greenfield Food Bank</span>
    <a href="/terms">Terms</a>
    <a href="/privacy">Privacy</a>
    <a href="/help">Help centre</a>
  </>
}
```

- `brand` (required): the product mark, linking home. The registry ships no logo; the slot is 2.25rem tall in the design (an `img` of that height). The open sidebar and the drawer show it at the start of a head the bar's height (4rem; the drawer, in a portal, declares `--ds-bar-h` itself); the rail shows no mark. A mark wider than the head's room (about 190px open, 220px in the drawer) never pushes the button off the end: an `img` scales down to fit, whole, on its start edge (`object-fit: contain`), and a word ends in an ellipsis. The box clips, yet holds 6px of room around the link, taken back by a negative margin, so the link's keyboard focus ring (2px, 2px off) shows whole.
- `search`: `{ label, onPress }`. A 36px search button under the head (the `search` glyph and `label`, on `--surface` with the `--input` edge) that opens the app's own search: the shell ships none. In the rail it is the glyph alone, named `label`, with its tip. Pressed in the drawer, it closes the drawer first (focus back on the menu button), then calls `onPress`, so the app's search, a dialog of its own, keeps the focus it takes. A drawer opened again before that close has finished drops the pending call.
- `create`: `{ label, menu }` or `{ label, onPress }`, one or the other. This label and `search`'s have no "…", even though the buttons open a menu or a dialog. A New row under search (the `plus` glyph and `label`, a `nav-list` row on a button): with `menu` it opens the `menu` item's panel of those rows (`MenuItem`, `MenuSeparator`) under it; with `onPress` it runs that. In the rail it is the glyph alone, named `label`, opening the same menu or running the same action. A `create` whose `menu` is empty (`false`, `null`, `undefined` or an empty array: gated on a permission, or its rows still loading) and has no `onPress` draws as none, with no row and no glyph, so `menu: can_create && <Rows />` is safe. Both `onPress` calls (search and New) get no arguments, wherever they are pressed. In the drawer, a New with `onPress`, and a row of its menu that is no link (a `MenuItem` with `onSelect`), close the drawer first, as search does, then run `onPress` or the row's `onSelect`; a link row just navigates, and the drawer closes behind it. A drawer opened again before that close has finished drops the pending action. From 768px, in the open sidebar and the rail, each runs at once.
- With neither `search` nor a `create` that draws, the sidebar draws no tools block: the links start under the head.
- `groups` (required): the sidebar's links, the `nav-list` item's `NavGroup[]`: untitled or titled groups of rows with a 16px glyph, the label and a count, and parent rows over a section's pages (`children`): Settings over Profile, Page, Notifications and the rest is the sidebar's, so a settings page needs no section nav of its own (the `settings-layout` item holds only the cards). The app marks the current link.
- `account` (required): `{ name, org?, src?, menu }`. A button at the sidebar's foot (a 32px avatar, the name, the organization under it, `chevrons-up-down`) opening the `menu` rows upward (`top-start`).
- `phone_title`: optional `ReactNode`, drawn beside the menu button inside the mobile bar under 768px only (`undefined`, `null`, `false` and `""` draw nothing).
- The route-load line: one per page, the page's own. Place `RouteProgress` (from the `top-bar` item) as a direct child of `children` (not inside a wrapper). The shell pins that line across the top of the page column while the page scrolls: under 768px across the frame's top edge, over the mobile bar; from 768px from the sidebar's edge to the frame's end, over `<main>`'s top edge.
- `collapsed` and `onCollapsedChange` (required): the rail, controlled. The registry ships no storage; the app keeps the choice (local storage, a cookie, the user's settings) and passes it back. The collapse toggle asks for the other state. It sits at the end of the sidebar's head, after the mark.
- `children`: the page, inside `<main>`. Its blocks are 20px apart.
- `footer`: the app's footer line, inside a `<footer>` after `<main>`, drawn only when passed (`null`, `undefined` and `false` draw none, so `footer={signed_in && <Legal />}` is safe). The app decides what it holds, a copyright, its links (`<a>` or the router's `Link`), plain text, each child one item of the line; the shell lays them out and inks them. Text and a link that belong together go in one `<span>`, so they stay one item.
- `main_id`: the id of `<main>`, which the skip link moves focus to. Default `"main"`.
- `labels`: the shell's own words, `{ skip, menu, close, collapse, expand }`, defaults "Skip to content", "Menu", "Close menu", "Collapse sidebar" and "Expand sidebar".
- `classes`: appended last, on the shell's root.

## Look

- The root declares the shell's sizes: `--ds-sidebar-w` 16rem, `--ds-sidebar-w-collapsed` 3.5rem, `--ds-bar-h` 4rem and `--ds-footer-h`, the footer's height: 0 without a footer, and with one what the shell measures (a `ResizeObserver` on the footer, set before the first paint and followed as the footer wraps or unwraps; one 44px line until then, as on the server). It is a grid at least the viewport tall on `--background`: from 768px its rows are `<main>` (`minmax(0, 1fr)`) and the footer (`auto`, empty without one), with the sidebar in the first column across both rows and the page and footer in the second; under 768px it is one column whose rows are the mobile bar (`--ds-bar-h`), `<main>` (`minmax(0, 1fr)`) and the footer (`auto`). The page's row takes what the rest leaves, so on a short page the footer sits at the foot of the view, and on a long one it follows the content.
- The sidebar: the full viewport height, pinned while the page scrolls, on `--card`, with no line on its end edge: its fill marks it, and forced colors, which drop the fill, draw a 1px line there. Its head is the bar's height, 16px in at the start and 18px at the end: the mark at the start (a 2.25rem mark sits 14px from the top) and the collapse toggle at the end, at least 12px past the mark, its centre 28px from the sidebar's end. The toggle is a 20px bare icon button (`panel-left`) with its 24px hit area (44px on a coarse pointer), keeping the resting and hover inks (`--gray-11`, `--gray-12` hovered) whether the sidebar is open or a rail: a layout control, not a held-open popup, so the shell outranks `bare-icon-button`'s accent and forced-colors ring for `aria-expanded` on this one button (doubled attribute selectors in its classes), and every other bare icon button keeps them. Its tip opens 8px past the sidebar's edge. Search and New sit under the head, 8px in and over and 12px under, 4px apart: search's glyph and New's share the links' glyph line, 20px in. The links scroll their own height, 8px over and in, 16px under. The account has a 1px `--hairline` over it while more links are below it, which is transparent at the links' end or when they all fit, the 1px kept, so nothing moves; a browser without scroll timelines draws it all the time, and so do forced colors. The account is 12px over and under and 8px in: the button 8px by 4px inside, `--gray-4` hovered, `--gray-5` while its menu is open, its text on the tight line-height (the name 14px semibold, the organization 12px `--gray-11`, each cut with an ellipsis).
- Search: 36px, on `--surface` with a 1px `--input` edge and the control corner, the `search` glyph 16px and `label` at 14px in `--gray-11`, cut with an ellipsis; the edge is `--input-hover` hovered, the fill `--gray-3` pressed, and focus draws the 2px ring 2px out. New: a `nav-list` row (14px medium `--gray-12`, the `plus` glyph), `--gray-4` hovered, `--gray-5` pressed and while its menu is open.
- The mobile bar: under 768px only (`display: none` from 768px), sticky at the top above the page (`z-sticky`), `--ds-bar-h` (4rem) tall on `--background`, 12px inline padding and an 8px gap. A 1px `--hairline` shows under it while content is scrolled under it and is transparent at the top, the 1px kept, so nothing moves. It follows the box the bar is pinned in: the page, or a wrapper that scrolls. A browser without scroll timelines draws the line all the time, and so do forced colors. It holds the 36px ghost icon menu button and, when `phone_title` is drawn, a single truncated line in `--font-display` at 16px bold in `--gray-12`.
  - While the bar shows, the page keeps 7rem of `scroll-padding-block-start` on the root (`tokens` 2.12.0 or later), so a field focused by code stops clear of the bar, its label too, and a linked heading stops 3rem below it. The app needs none of its own: drop a `scroll-padding-top` on `html`, or a `scroll-margin` on fields and rows, that made room for the bar under 768px (a margin adds to the padding). With something of the app's own pinned under the bar, what scrolls below it needs `scroll-margin-block-start: calc(var(--ds-bar-h) + <its height> + 3rem - var(--ds-scroll-pad, 0px))`: 3rem is the label's room, and the root already keeps the last part. The pinned part also needs `:root:has(<its selector> :focus) { --ds-scroll-pad: 0px; }`, or focus and typing inside it move the page. With a checklist in the shell, update `checklist` to 1.2.2 or later in the same step.
- `<main>`: 24px by 20px, 32px by 40px from 768px, a column of blocks 20px apart. It sets `--ds-page-min: 0px` and `--ds-view-h` (`100dvh` less `--ds-bar-h` and `--ds-footer-h`), and from 768px sets `--ds-bar-h` to `0px` (the sidebar's head keeps the root's 4rem), so a `page-state` in `<main>` fills the view between `<main>`'s top edge and the footer, and anything sticky under `--ds-bar-h` (such as the `checklist` item's status card and its linked rows) pins at the top edge instead of 64px below it; under 768px `--ds-view-h` subtracts both the mobile bar and `--ds-footer-h`. A `RouteProgress` that is its direct child is fixed to the top of the view, from the sidebar's edge from 768px (it follows `--ds-sidebar-w`, so during the collapse it takes the new width at once while the column eases), on the top layer above the mobile bar.
- The footer: a wrapping row of its items, 20px apart and 4px between lines, at 14px on a 20px line in `--gray-11`, inset like `<main>` (20px, 40px from 768px), 24px under, no padding over (`<main>`'s own bottom padding parts them), no hairline and no fill. Its links lead the text beside them in `--gray-12`, with no underline until hovered (where the pointer can hover and is fine), and focus draws the 2px `--ring` outline 2px out on the control corner. At 375 a copyright and three links wrap to two lines (68px).
- The rail (`collapsed`, from 768px): the sidebar is 3.5rem. Labels, group titles, counts and the account's text leave sight but stay in each accessible name; a link's glyph sits at its row's start, 6px in; a count becomes the `nav-list` item's 8px `--primary` dot; groups part on 24px of room instead of their titles, with nothing drawn (a line between them under forced colors); the head is the bar's height and holds the toggle alone, the same button at the same end, which lands on the rail's 28px line; search and New become their glyphs, 16px, on 36px rows 4px apart, 8px under the head and 28px over the links' first row (without tools the links start 8px under the head); the links sit 14px in from each side, so every glyph shares the rail's centre line, at the rows' 38px pitch; the account shows its avatar only. Hovering or focusing a link, search or New shows its tooltip 8px past the rail's edge: its name, and a link's count after it in `--gray-11`, set apart by a gap. A parent row is a link to its first child there, `aria-current="true"` and inked as the ancestor (its glyph `--accent-11`, no fill) while one of its children is the page, and hovering or focusing it opens its flyout of all of them 8px past the rail's edge instead of a tip (the `nav-list` note has its keys); the rail's rules for its own labels stop at the sidebar, so the flyout's labels show.
- The collapse: the sidebar's width eases between 16rem and 3.5rem over `--duration-slow` on `--ease-in-out`, the one layout that animates; the toggle, at the head's end, rides the edge to the rail's line, and the glyphs (the links', the tools' and the avatar) stay on theirs, held by padding at the start of their rows and never centred in a width still moving; a label keeps to one line until the width is done. The mark fades out over `--duration-fast` (`--ease-out`) from the press, cut by the edge as it passes; the rail's search and New glyphs and the count dots fade in over `--duration-fast` after one `--duration-fast`. Expanding runs the same way back: the width first, the mark fading in last, once the width is done (after `--duration-slow`), so a mark that fits the open head is never seen cut by a head still growing; the glyphs and dots leave at once, so they never show beside the full rows. Under `prefers-reduced-motion` the theme's guard drops every one of those durations and delays to 0.01ms, so the toggle jumps to its line and the mark comes and goes at once. The rail's glyphs and dots fade in from `@starting-style`, so they also fade in when a page loads as a rail.
- Under 768px: one column. The sidebar leaves the grid, and a 36px ghost icon button (`menu`) at the start of the bar opens it as a drawer: 18rem or 85% of the viewport, whichever is narrower, the full height at the inline start, on `--card` with `--shadow-floating`, over the `--overlay` scrim, which marks its edge (forced colors, which drop the dimming, draw a 1px line there). It slides in from its own edge over `--duration-base` and out again; under `prefers-reduced-motion` it appears and leaves at once. The drawer's head holds the mark at the start and a close button (`x`) at the end, 16px in each side and at least 8px past the mark, with no tooltip: focus lands on it as the drawer opens, and a tip would hang over the head. Its glyph and its name (`close`) say what it is; the collapse toggle keeps its tip, which a press on it closes, as it does on any `bare-icon-button` that acts. Search and New show in full in the drawer, never as glyphs.

## Accessibility

- The skip link is the first tab stop: hidden until focused, then `site-nav`'s chip (the `--popover` fill, `--shadow-floating`, the control corner, 8px by 16px, 14px semibold, the ring 2px out) at the top start. It moves focus to `<main>` (`tabindex="-1"`).
- Landmarks: the `<nav aria-label="Sidebar">` of links, the mobile bar's `banner` (under 768px only; `display: none` from 768px), `main`, and the footer's `contentinfo`. A titled group is a `role="group"` named by its `h2`. A parent's children are a named list inside the sidebar's nav, not a landmark; in the rail its flyout is a `nav` of its own, named like the list.
- The collapse toggle, in the sidebar's head after the mark, names the action ("Collapse sidebar", "Expand sidebar") and carries `aria-expanded` (open while the sidebar is wide) and `aria-controls` (the sidebar). It is one button in both states: a press flips its name and `aria-expanded`, and focus stays on it. Keyboard order from 768px: the skip link, the mark, the toggle, search, New, the links, the account, then `<main>` (skipping the hidden mobile bar) and the footer. In the rail the mark is hidden and out of the order, so the toggle follows the skip link.
- Search is a button named by its `label`, and so is its rail glyph; New is a button named by its `label` that, with `menu`, announces `aria-haspopup="menu"` and `aria-expanded`, and returns focus to itself on Escape, Tab or a choice. Only the open sidebar's pair or the rail's glyphs are shown at a time; the others are `display: none`, so each is read and tabbed to once.
- The menu button carries `aria-expanded`, and `aria-controls` (the drawer) while the drawer is open. The drawer is Ark UI's dialog (`role="dialog"`, `aria-modal`), named "Menu". Opening it moves focus to its close button; focus is trapped inside; Escape, a press on the scrim, the close button, a press on any of its links (the mark in its head included) and the choice of a link row (`MenuItem` with `to` or `href`) in its account menu, by pointer or Enter, close it, and focus returns to the menu button. Closed, the drawer is not in the page, so nothing in it is read or tabbed to. Widening the window past 768px closes it.
- The account button announces `aria-haspopup="menu"` and `aria-expanded`; its menu opens upward and returns focus to it on Escape, Tab or a selection. Inside the drawer the menu renders in the drawer, so the modal does not hide it.
- Focus on a link, New, the account, the toggle and the rail's search and New glyphs draws the 2px `--ring` outline (2px inside a row); on search it sits 2px out.
- Under forced colors the account button held open (`aria-expanded`) draws a 2px `Highlight` ring 2px inside in place of its fill.

## Migrating from 2.x

3.0 removes the desktop bar so `<main>` starts at the top edge from 768px and the bar renders only under 768px for the menu button and an optional title.

- Delete `bar` and `brand_collapsed` (both removed; `brand_collapsed` no longer compiles).
- Move desktop titles, breadcrumbs and bar actions into the page header inside `<main>` (`PageHeader` from `page-header`, or `top-bar` only on standalone pages without `AppShell`).
- Pass `phone_title` for an optional short title beside the menu button under 768px.
- Pass `<RouteProgress>` (from `top-bar`) as a direct child of `<AppShell>` instead of `bar.progress`.

## Migrating from 1.x

2.0 moves the collapse toggle back into the sidebar's head and draws no mark in the rail.

- Delete `brand_collapsed`: it is ignored. The rail's head holds the expand toggle alone.
- Nothing to move for the toggle: the shell puts it at the end of the sidebar's head. Pages that pointed people at the toggle in the top bar (a tour, a help note) point at the sidebar's head now. In the keyboard order the toggle comes before the links, no longer in the bar.
- The open sidebar's links and the account sit 8px in (12px before), so a link's glyph sits 20px from the edge (24px before) and the account's avatar 12px (20px before): check a page that lined something up against them.
- Optional: pass `search` and `create` for the search button and the New row.

## Theming

Reads `--background`, `--card`, `--surface`, `--input`, `--input-hover`, `--hairline`, `--gray-3`, `--gray-4`, `--gray-5`, `--gray-11`, `--gray-12`, `--accent-11`, `--popover`, `--overlay`, `--shadow-floating`, `--radius`, `--radius-card`, `--ring`, `--duration-fast`, `--duration-slow`, `--ease-out` and `--ease-in-out` (and what the links, the avatar and the menu read), which alias scale steps, so a theme or `.dark` recolors it.
