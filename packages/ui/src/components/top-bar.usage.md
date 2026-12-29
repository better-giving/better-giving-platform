# top-bar

Registry item `top-bar` (file: `components/top-bar.tsx`). Needs the `tokens` item, the `breadcrumb` item (the trail), the `button` item, the `avatar` item (the account button), the `menu` item (the account's menu and the title's), `react`, `react-router` and `lucide-react`.

The app's header: where you are, the page's actions, the account and the route-load line. `Crumbs`, the trail of pages above this one, is exported from here too, as a thin wrapper over the `breadcrumb` item (same props), so the bar's trail and the page header's can never differ; the `page-header` item uses it.

## API

`import { TopBar, Crumbs, RouteProgress, bar_has_content, type Crumb, type Account, type TitleMenu, type TitleBack } from "./components/top-bar"`.

```tsx
<TopBar
  crumbs={[{ label: "Campaigns", to: "/campaigns" }, { label: "Spring clean-up fund" }]}
  progress={progress}
  secondary={<BareIconButton aria-label="Notifications" icon={<Bell />} />}
  actions={<Button variant="primary">New campaign</Button>}
  account={{
    name: "Amara Lindqvist",
    src: photo_url,
    menu: (
      <>
        <MenuHeader title="Amara Lindqvist" meta="amara@example.org" />
        <MenuSeparator />
        <MenuItem value="settings" icon={<Settings />} to="/settings">Account settings</MenuItem>
        <MenuItem value="out" icon={<LogOut />} onSelect={log_out}>Log out</MenuItem>
      </>
    ),
  }}
/>

<TopBar
  brand={<a href="/" aria-label="Home"><img src={mark} alt="" /></a>}
  signed_out={<><Button variant="secondary" to="/login">Log in</Button><Button variant="primary" to="/signup">Sign up</Button></>}
/>

<TopBar
  title={org.name}
  phone_title={org.short_name}
  title_menu={{
    label: "switch organization",
    menu: orgs.map((o) => (
      <MenuItem key={o.id} value={o.id} onSelect={() => switch_to(o.id)}>{o.name}</MenuItem>
    )),
  }}
  crumbs={[{ label: "Applications", to: "/applications" }, { label: "Maria Okafor" }]}
/>

<TopBar title="Applications" title_back={{ to: "/applications" }} />
```

`TopBar`:

- `crumbs`: `Crumb[]`, the pages above this one, the current page last. Under 768px they fold to a ghost icon back button to the page above (`arrow-left`, mirrored in a right-to-left page, named "Back to <label>") and the current page's name at 16px, cut with an ellipsis.
- `title`: a title in place of crumbs, the display face at 18px on the tight tracking, cut with an ellipsis. Inside an app shell this is the organization's name; the page header below owns the page's `h1`, so this is a `<p>`.
- `title_menu`: `{ label, menu }`, the title drawn as the button that opens `menu` (the `menu` item's rows): the organization switcher. `title` must be a string: the button is named "<title>, <label>" ("Greenfield Food Bank, switch organization"), or under 768px "<phone_title>, <label>" when `phone_title` is given, and the menu "<Label>" ("Switch organization", the label with its first letter raised). The title keeps its display type and ellipsis, a 16px `chevrons-up-down` in `--gray-11` 8px after it.
- `title_back`: `{ to }` (react-router's `Link`) or `{ href }` (a plain `<a>`), the title drawn as a link back to that page: `arrow-left` (16px, `--gray-11`, mirrored in a right-to-left page) 8px before the destination's name. `title` must be a string, the destination's name; the link is named `labels.back(title)`, "Back to <title>", or under 768px `labels.back(phone_title)` when `phone_title` is given. A page with a back link has no switcher and no `crumbs`: `title_back` excludes both in the types (beside `crumbs`, the folded back button would make two back controls under 768px), and switching organization stays in the app shell's account menu.
- `phone_title`: drawn under 768px only, in the folded slot, in the same 16px bold display face with an ellipsis as the folded current page's name. Beside `crumbs` it takes the place of that name (the back button stays); beside `title` it takes the place of the title under 768px, and from 768px the bar shows `title` unchanged. Pass a shorter form of the name: in a shell, the organization's short name when `title` is its full name, or the page's short name when `crumbs` end in a long one. Leave it out and the folded name, or `title`, shows as before. With `title_menu` or `title_back` it is the control's text under 768px instead (16px, a 32px row), a string, since the control's name there is built from it, and the folded crumbs keep the current page's name.
- `brand`: the app's mark, for a signed-out bar. The registry ships no logo.
- `actions`: kept at every width, such as the primary button.
- `secondary`: out of sight under 768px, such as a notification bell (a `BareIconButton`) or a secondary button.
- `account`: signed in, `{ name, src?, label?, menu }`: a 32px `Avatar as="button"` (`--secondary`, `--accent-12` initials) named by `label` or the name, with `aria-haspopup="menu"` and `aria-expanded`, opening the `menu` rows (the `menu` item) bottom-end under it. `"pending"` while the session is unknown: the avatar's 32px is held empty, so nothing shifts when it lands. Leave it out inside an app shell, whose sidebar holds the account.
- `signed_out`: what the account's slot holds signed out: "Log in" and the sign-up button.
- `progress`: the route-load line, 0 to 100, or `null` for none (below). It does not keep an otherwise empty bar (see "Nothing to draw").
- `menu_button`: the app shell's drawer button, drawn under 768px, where it always keeps the bar. The `app-shell` item sets it; leave it out elsewhere.
- `labels`: `{ breadcrumb, back, loading }`, the bar's fixed words: the crumbs' `<nav>` name ("Breadcrumb"), the back button's name (`back(label)`, "Back to <label>") and the route-load line's name ("Loading page"). Pass the product's language here, or a distinct crumbs name where two bars share a page.
- `classes`: appended last, on the `<header>`.

The bar is a `<header>`, 4rem tall on `--background`, 40px in from 768px and 12px under it, where a labelled button in it takes 16px of padding. Its controls are 8px apart, and 12px from what is on the left. A 1px `--hairline` shows under it once the box it is in has scrolled and is transparent before that, the 1px kept, so nothing moves. That box is the nearest one around it that scrolls: the page, or a wrapper of yours. A wrapper with `overflow: hidden` counts too, and the line never shows in one; use `overflow: clip` there. A pane that scrolls beside the bar is not followed. A browser without scroll timelines draws the line all the time, and so do forced colors. The line is an animation, so a border color of your own in `classes` doesn't win: recolor it with `[--hairline:var(--gray-7)]`, keep it on with `animate-none`, or drop it with `border-0!`.

### The title as a control

With `title_menu` or `title_back` the title is one control, one tab stop, never a `<p>`: a 36px row, 8px in at the sides and 4px at the top and bottom, its corner `--radius`, transparent at rest, `--gray-4` hovered where the pointer can hover, `--gray-5` pressed and while its menu is open (under forced colors, which drop that fill, a 2px `Highlight` outline 2px out while open), and the 2px `--ring` outline 2px out on focus. It is at most 24rem wide; a longer title is cut with an ellipsis, and a short one keeps its own width. It is pulled back 8px, so its text sits on the page's edge as a plain title's would; after the `brand` it is not, nor under 768px after the shell's `menu_button` (8px from it). With `crumbs` (beside `title_menu`; `title_back` takes none) it comes first, then a 14px `chevron-right` in `--gray-11`, then the trail, 4px from the chevron; under 768px the chevron and the trail fold as before, and the control stays beside the folded back button and name. The menu opens under the control, starts aligned.

What the app decides: the menu's rows and what choosing one does (a `MenuItem` per organization with `onSelect` or `to`, and an "Add an organization" row if it has one), the `label` in its language, `phone_title` (a short name), and when a page shows `title_back` in place of the switcher.

### Nothing to draw

A bar with no `crumbs`, no `title`, no `brand`, no `actions`, no `secondary` and no `account` or `signed_out` draws no row from 768px: `TopBar` returns nothing, and in an app shell `<main>` starts at the frame's top edge. `phone_title` and the shell's `menu_button` draw under 768px only: with either, a bar with nothing else is there under 768px and gone from it. `secondary` draws from 768px only: a bar with nothing else is there from 768px and gone under it, so a standalone bar of a bell alone leaves no empty row on a phone. `progress` alone does not keep the bar: place the route-load line in the page's own column with `RouteProgress` (it fills the top edge of its nearest positioned ancestor; give the page's column `position: relative`, or in an `app-shell` place it as a direct child of the page, which the shell pins), so it shows whether or not the bar does, and pass no `progress` beside it.

`bar_has_content(props)` answers the 768px-and-up half of that: it takes the bar's props and returns `true` when any of `crumbs` (one or more), `title`, `brand`, `actions`, `secondary`, `account` (`"pending"` included) or `signed_out` draws something. `null`, `undefined`, `false` and `""` draw nothing, so `actions={can_edit && <Button … />}` counts only when it renders. A component element counts even when it renders `null` (a permission wrapper, a feature flag): the bar cannot see inside it, so it keeps an empty row, and the gate belongs at the call site (`secondary={can_notify && <NotificationsBell />}`). `phone_title`, `menu_button` and `progress` do not count. The `app-shell` item uses it to drop the bar's row from its grid; a shell of your own can do the same.

`Crumbs` takes the `breadcrumb` item's props (`items`, `heading`, `label`, `classes`) and draws the same trail; its note has the rules, including the `heading` form that the `page-header` item draws its `h1` in.

The trail belongs to the page header: when a `PageHeader` shows `parents`, the top bar shows only its `title`, never a second trail.

`RouteProgress`: `value`, 0 to 100, and `label` (default "Loading page"). A 2px `--primary` line across the top of the nearest positioned ancestor (the bar is one), on the top layer of the stacking ladder (`z-top`), `role="progressbar"` named "Loading page" with `aria-valuenow`. It grows to the value over `--duration-slow` and, at 100, fades out over the same speed; under `prefers-reduced-motion` both happen at once, so the line steps. Under forced colors the line is `Highlight`, where its `--primary` fill would be forced to `Canvas` and vanish.

The app drives the value: set 5 when a navigation starts, raise it toward 95 while the navigation runs, set 100 when it lands, and `null` once the fade is over (300ms). The item ships no trickle, so the pace is the app's.

## Accessibility

- One `banner` landmark; the crumbs are a `navigation` named "Breadcrumb", the current page marked `aria-current="page"` (with `heading`, the page's `h1` carries it).
- The back button is a link named "Back to <page>"; the folded crumbs and the left-out actions are `display: none` at the width that hides them, so they are not read or tabbed to.
- The account button announces `aria-haspopup="menu"` and `aria-expanded`; its menu returns focus to it on Escape, Tab or a selection.
- The `title_menu` button is named "<title>, <label>" with `aria-haspopup="menu"` and `aria-expanded`, and its menu is named "<Label>"; Escape, Tab or a choice closes the menu and returns focus to the button. The `title_back` link is named "Back to <title>". The name follows the text shown at each width (label in name): with `phone_title`, under 768px it is "<phone_title>, <label>" and "Back to <phone_title>". The shown texts are `aria-hidden` and a visually hidden span after each carries its width's name, swapped by the same `display` toggle as the text, so there is no live region and no shift. Neither sits in a `<p>`.
- Focus shows the 2px `--ring` outline 2px out on every control.

## Theming

Reads `--background`, `--hairline`, `--gray-4`, `--gray-5`, `--gray-11`, `--gray-12`, `--primary`, `--radius` and `--ring` (and what the button, avatar and menu items read), which alias scale steps, so a theme or `.dark` recolors it.
