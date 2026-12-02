# top-bar

Registry item `top-bar` (file: `components/top-bar.tsx`). Needs the `tokens` item, the `button` item, the `avatar` item (the account button), the `menu` item (its menu), `react`, `react-router` and `lucide-react`.

The app's header: where you are, the page's actions, the account and the route-load line. `Crumbs`, the trail of pages above this one, ships here too; the `page-header` item uses it.

## API

`import { TopBar, Crumbs, RouteProgress, type Crumb, type Account } from "./components/top-bar"`.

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
```

`TopBar`:

- `crumbs`: `Crumb[]`, the pages above this one, the current page last. Under 768px they fold to a ghost icon back button to the page above (`arrow-left`, mirrored in a right-to-left page, named "Back to <label>") and the current page's name at 16px, cut with an ellipsis.
- `title`: a title in place of crumbs, the display face at 18px on the tight tracking, cut with an ellipsis. Inside an app shell this is the organization's name; the page header below owns the page's `h1`, so this is a `<p>`.
- `brand`: the app's mark, for a signed-out bar. The registry ships no logo.
- `actions`: kept at every width, such as the primary button.
- `secondary`: out of sight under 768px, such as a notification bell (a `BareIconButton`) or a secondary button.
- `account`: signed in, `{ name, src?, label?, menu }`: a 32px `Avatar as="button"` (`--secondary`, `--accent-12` initials) named by `label` or the name, with `aria-haspopup="menu"` and `aria-expanded`, opening the `menu` rows (the `menu` item) bottom-end under it. `"pending"` while the session is unknown: the avatar's 32px is held empty, so nothing shifts when it lands. Leave it out inside an app shell, whose sidebar holds the account.
- `signed_out`: what the account's slot holds signed out: "Log in" and the sign-up button.
- `phone_title`: a title under 768px only (18px, like `title`): where a phone is, when the sidebar is a drawer. It is hidden from 768px and is not content there: an `app-shell` with only this draws no bar from 768px (its `app-shell` note has the rule). `TopBar` itself always draws its `<header>`.
- `progress`: the route-load line, 0 to 100, or `null` for none (below).
- `labels`: `{ breadcrumb, back, loading }`, the bar's fixed words: the crumbs' `<nav>` name ("Breadcrumb"), the back button's name (`back(label)`, "Back to <label>") and the route-load line's name ("Loading page"). Pass the product's language here, or a distinct crumbs name where two bars share a page.
- `classes`: appended last, on the `<header>`.

The bar is a `<header>`, 4rem tall on `--background` with a 1px `--hairline` under it, 40px in from 768px and 12px under it, where a labelled button in it takes 16px of padding. Its controls are 8px apart, and 12px from what is on the left.

`Crumbs`: `items` (`Crumb[]`), `heading` (below), `label` (the `<nav>`'s name, default "Breadcrumb") and `classes`. A `<nav aria-label="Breadcrumb">` holding an `<ol>`: each `Crumb` is `{ label, to }` (a react-router `Link`, needs a router above it) or `{ label, href }` (a plain `<a>`), in `--gray-11`, `--gray-12` hovered, 14px, 4px either side of a 14px `chevron-right`, mirrored in a right-to-left page. The last is the current page: plain text, `--gray-12` at 600, `aria-current="page"`, cut with an ellipsis when the row runs out of room while the links keep their width. The `<ol>` clips for that ellipsis and is padded 4px (with a -4px margin, so nothing moves), so a link's ring is drawn whole.

`Crumbs` with `heading` is a nested page's title (the `page-header` item draws its `h1` this way): `items` holds only the pages above, and the last item is `heading`, whatever you pass, drawn at 14px, weight 600, in the body face and `--gray-12` with none of the current crumb's ellipsis or nowrap. Pass the page's `h1` with `aria-current="page"` on it, and a status beside it if the page has one. The parents are 14px `--gray-11` with a 14px `chevron-right`, 8px between link, chevron and name, and the row aligns on first baselines. The row wraps instead of clipping, and nothing folds at any width: the heading's item has an 8rem basis, so a long name wraps, hanging under its own first word, and drops under the parents only when less than that is left on their line. A parent keeps its width on the first line and never truncates; one wider than the line wraps inside its link, and a name with no break points (a slug) breaks anywhere, so the page never scrolls sideways. A chevron stays on its parent's first line when the name wraps. A parent with no link is plain text. Links in the trail have a pressed state (the color of a hover, a 0.97 scale). With `heading` and no `items` the trail is the heading alone, in a `nav` of one item. Without `heading` nothing above changes.

The trail belongs to the page header: when a `PageHeader` shows `parents`, the top bar shows only its `title`, never a second trail.

`RouteProgress`: `value`, 0 to 100, and `label` (default "Loading page"). A 2px `--primary` line across the top of the nearest positioned ancestor (the bar is one), on the top layer of the stacking ladder (`z-top`), `role="progressbar"` named "Loading page" with `aria-valuenow`. It grows to the value over `--duration-slow` and, at 100, fades out over the same speed; under `prefers-reduced-motion` both happen at once, so the line steps.

The app drives the value: set 5 when a navigation starts, raise it toward 95 while the navigation runs, set 100 when it lands, and `null` once the fade is over (300ms). The item ships no trickle, so the pace is the app's.

## Accessibility

- One `banner` landmark; the crumbs are a `navigation` named "Breadcrumb", the current page marked `aria-current="page"` (with `heading`, the page's `h1` carries it).
- The back button is a link named "Back to <page>"; the folded crumbs and the left-out actions are `display: none` at the width that hides them, so they are not read or tabbed to.
- The account button announces `aria-haspopup="menu"` and `aria-expanded`; its menu returns focus to it on Escape, Tab or a selection.
- Focus shows the 2px `--ring` outline 2px out on every control.

## Theming

Reads `--background`, `--hairline`, `--gray-11`, `--gray-12`, `--primary` and `--ring` (and what the button, avatar and menu items read), which alias scale steps, so a theme or `.dark` recolors it.
