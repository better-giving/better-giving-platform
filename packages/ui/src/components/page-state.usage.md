# page-state

Registry item `page-state` (file: `components/page-state.tsx`). Needs the `tokens` item, the `spinner` item (the loading ring), the `bare-icon-button` item (the reference's copy button), the `input` item (its `useDone` holds the copy's done state), `react` and `lucide-react`.

A state that fills the content area in place of the page: an error (404, 403, 500), a list with nothing in it yet or nothing matching, or the page's content on its way. A state inside a card or a list is the `state-card` item's.

## API

`import { PageState } from "./components/page-state"`.

```tsx
<PageState
  kind="404"
  title="Page not found"
  body="It may have been moved, or the address may be wrong."
  actions={<><Button variant="secondary" onClick={back}>Go back</Button><Button variant="primary" to="/">Go to dashboard</Button></>}
  focusOnMount
/>

<PageState
  kind="500"
  title="Something went wrong"
  body="This page could not load. Nothing was lost."
  reference={error.id}
  busy={retrying}
  actions={
    <>
      <Button variant="secondary" href="/support">Contact support</Button>
      <Button variant="primary" onClick={retry} is_loading={retrying} loading_text="Trying again…">Try again</Button>
    </>
  }
  focusOnMount
/>

<PageState
  kind="empty"
  heading="h2"
  title="No campaigns yet"
  body="Drafts stay private until you publish them."
  actions={<Button variant="primary" to="/campaigns/new"><Plus aria-hidden="true" />Create a campaign</Button>}
  aside={<TextButton tone="primary" onClick={open_help}>How campaigns work</TextButton>}
/>

<PageState kind="filtered" heading="h2" title="No campaigns match these filters" actions={<Button variant="secondary" onClick={clear}>Clear filters</Button>} />

<PageState kind="loading" line="Loading campaigns…" />
```

- `kind` (required):
  - `"404"`, `"403"`: an error page, its code in mono over the title. A 403 has one way out.
  - `"500"`: the code, the title in `--destructive-subtle-fg` and the body in `--gray-12`, `role="alert"` on the title and the body alone; usually Contact support (secondary), then Try again (primary).
  - `"empty"`: nothing yet ("… yet"): one primary action and, under it, one text button. No code.
  - `"filtered"`: nothing matches ("No … match these filters"): Clear filters. No code.
  - `"loading"`: the content on its way. Takes only `line` (required, the line beside the spinner) and `classes`.
- `title` (required): what happened, or what is missing.
- `body`: a sentence under it. A command in it is a `<code>`: it wraps, with the corner repeated on each wrapped line, and one press selects all of it.
- `actions`: the buttons (the `button` item), the primary last, wrapping on a narrow screen.
- `aside`: one `TextButton` (the `text-button` item) on its own row under the actions.
- `reference` (500): the incident's reference, in mono after "Reference", selected whole by one press, with a 16px copy bare icon button (`copy`). A copy that lands shows the check for 2000ms and a `role="status"` region says "Copied"; a copy the browser refuses, or a browser with no `navigator.clipboard` (an insecure origin), shows nothing.
- `labels` (500): `{ reference, copy, copied }`, the reference's words, defaults "Reference", "Copy reference" and "Copied".
- `busy` (500): a retry is in flight, `aria-busy="true"` on the state. Put the Try again button in flight yourself (`is_loading`, `loading_text`).
- `heading`: the title's element, `"h1"` (default) where the state is the page, `"h2"` under the page's own header (an empty or filtered list below a `PageHeader`).
- `titleSize`: `"md"` (default), the 24px title; `"sm"`, 16px on a 24px line, for a state inside a page whose text stops at 16px. Face, weight, tracking and color stay the same.
- `focusOnMount`: move focus to the title once the state mounts.
- `classes`: appended last, on the root.

The title, body, actions and loading line are the app's words; the registry's only defaults are the reference's `labels`.

## Look

A column that centres its content in what the user sees, a little above the middle: the first child's top margin and the last child's bottom margin are `auto` (a flex column), so the block takes the free space on both sides, and `align-items: safe center` with auto margins that go to 0 let content taller than the view start at the top instead of being cut off. The view is the viewport below the bar: on a bare page `min-block-size` is `100svh` less `--ds-bar-h` (unset there), and in an app shell's `<main>`, which sets `--ds-page-min: 0px` and `--ds-view-h` (`100dvh` less the bar), `flex: 1` takes the rest of the page. 56px above, 56px plus `--ds-view-lift` (0.2, from `variables`; fallback 0.2) of the view's height below (so the block's middle sits at 40% of the view, between 38% and 42%), 20px at the sides, its parts 8px apart, `--gray-11` text: the code (12px mono), the title (the display face, bold, 24px on the tight tracking, or 16px on a 24px line with `titleSize="sm"`, `--gray-12`, balanced), the body (16px, 28rem at most), the actions 16px further down and 12px apart, the aside 4px under them at 14px, the reference 8px under them (12px mono). Loading is the `spinner` item's 20px ring over its 14px line, as `state-card`'s loading line is.

## Focus on a route change

When a navigation lands on a page state, focus would stay on the link that was pressed, which has left the page, or fall to `<body>`. The title is `tabindex="-1"` so it can take focus: pass `focusOnMount` where the state replaces the page after a navigation (the router's error boundary, a 404 route, an empty list reached from the nav), so a screen reader starts at the title. Leave it off for a state that appears where the reader already is (the list emptied by a filter they changed), and for the first load of the app. The title draws no ring when focused this way.

## Accessibility

- On the 500 the title and the body are a `role="alert"` and are announced when it appears; the code, the buttons, the reference and its "Copied" status sit outside it, so they are not read as part of it and a copy or a retry does not set it off again. 404, 403, empty and filtered have no live role; `focusOnMount` is how they are found.
- Loading is `role="status"` with `aria-live="polite"`; the spinner is `aria-hidden`, and the line is drawn from the first paint but written into the region after mount, so it arrives as a change and is announced (see `state-card`).
- Retrying sets `aria-busy` on the state while the new attempt runs.
- The copy button is named "Copy reference"; its tooltip says so on hover and focus.

## Theming

Reads `--gray-11`, `--gray-12` and `--destructive-subtle-fg` (and what the spinner, the buttons and the copy button read), which alias scale steps, so a theme or `.dark` recolors it.
