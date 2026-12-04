# spam-check

Registry item `spam-check` (file: `components/spam-check.tsx`). Needs the `tokens` item, the `spinner` item (the verifying ring), the `text-button` item (Try again and Reload), `react` and `lucide-react`.

A provider-agnostic spam check for a public form: the slot it sits in, the box a check is drawn in, its six states, the message a send before a pass shows, and one status for what changed. It ships no widget script and no endpoint: the app runs the provider (ALTCHA, Turnstile, its own proof of work) and passes `state`.

## API

`import { SpamCheck, useLoadOnFocus } from "./components/spam-check"`.

```tsx
const box = useRef<HTMLInputElement>(null);
const lazy = useLoadOnFocus(() => load_provider_script());
<form {...lazy} noValidate onSubmit={(e) => {
  if (state !== "verified") {
    e.preventDefault();
    set_missing(true);
    box.current?.focus();
  }
}}>
  {/* the fields */}
  <SpamCheck
    ref={box}
    state={state}
    invalid={missing}
    on_check={() => { set_missing(false); start_check(); }}
    on_retry={start_check}
    on_reload={() => location.reload()}
    provider={<>Protected by <a href="https://altcha.org/">ALTCHA</a></>}
  />
  <Button variant="primary" type="submit">Send</Button>
</form>
```

- `state` (required): `"unverified" | "verifying" | "verified" | "error" | "expired" | "unavailable"`, ALTCHA's state names plus the script not loading. Map your provider's events onto them.
- `on_check`: the box pressed (unverified or expired). Start the check and set `verifying`.
- `on_retry`: draws Try again after a failed check. `on_reload`: draws Reload when the script did not load.
- `provider`: the provider's line at the end of the box, "Protected by" and its link.
- `invalid`: the form was sent before a pass (see below).
- `invisible`: the provider runs without a box. The slot holds the `provider` line alone, or nothing when there is none.
- `children`: a widget that draws itself (Turnstile's iframe, ALTCHA's custom element), mounted in the slot in place of the box. The slot keeps its 65px for it.
- `labels`: any of `check` ("I'm not a robot"), `verifying` ("Checking…"), `verified` ("Verified"), `error` ("Verification failed."), `expired` ("Verification expired. Check the box again."), `unavailable` ("The check couldn't load."), `retry`, `reload` and `required` ("Confirm you're not a robot before sending."). Pass the product's words here.
- `ref`: the box (an `<input type="checkbox">`), for the focus a refused send moves to it.
- `classes`: appended last, on the slot.
- `useLoadOnFocus(load)`: returns `{ onFocus }` for the `<form>`. `load` runs once, on the first focus anywhere inside the form, so a form nobody touches never fetches the provider's script.

## Where it sits

The last block before the actions: after the last field and its note, with the form's gap on either side, the full width of the form column and never beside the buttons. The box is at least 65px tall (4.0625rem, Turnstile's height), so mounting the widget does not move the page.

## States

| `state` | Look |
| --- | --- |
| `unverified` | a 22px checkbox on `--surface` with the `--input` edge, the label, the provider's line |
| `verifying` | the `spinner` item's ring in place of the box and the `verifying` line in gray-11; the box takes `aria-busy` |
| `verified` | `--success-subtle` fill, `--success-6` edge, `--success-subtle-fg` ink and a `CircleCheck` |
| `error` | `--destructive-subtle` fill, `--destructive-6` edge, `--destructive-subtle-fg` ink, a `CircleX`, and Try again |
| `expired` | the unverified look with the `expired` line |
| `unavailable` | the error look with the `unavailable` line and Reload |

The box has a 1px `--input` edge and the control corner, 12px by 16px padding, `text-sm`; the label is weight 500. Under 768px the provider's line wraps under the label, on the label's start edge.

## A send before a pass

The send button is never disabled, so the reason can be read. When the form is sent before `verified`: stop the submit, set `invalid`, and move focus to the box (`ref`). The box takes the `--destructive` edge (`data-invalid`), the checkbox `aria-invalid`, and the `required` line shows under the slot in the field's error ink (`field-err`, `role="alert"`), joined to the checkbox by `aria-describedby`. Clear `invalid` when the check starts.

## Accessibility

- The checkbox is a native `<input type="checkbox">` named by its `<label>`; Space checks it. Glyphs are `aria-hidden`.
- The 22px box takes a press across a `--ds-hit-target` square at least (24px, 44px on a coarse pointer), an empty `aria-hidden` label for the box centred on it (not a `::after` on the `<input>`, which Firefox does not draw); the drawn box does not grow.
- When the box is replaced (the check starts, passes or fails) and focus was in it, focus moves to what the new state offers: the box again, Try again or Reload, or the box's frame (`tabindex="-1"`), never the page.
- One polite `role="status"` region says `verifying`, `verified` and `expired`; one `role="alert"` region says `error` and `unavailable`. Both are mounted with the slot and speak only on a change: the state it mounts in is never said.

## Theming a provider's widget

A widget mounted as `children` draws itself. Point its own variables at the roles so it follows the theme and `.dark`.

ALTCHA (v3) reads CSS variables on its element. The names below come from ALTCHA's documentation: check them against the version you install, since a renamed variable fails silently.

```css
altcha-widget {
  --altcha-color-base: var(--surface);
  --altcha-color-base-content: var(--gray-12);
  --altcha-border-color: var(--input);
  --altcha-border-radius: var(--radius);
  --altcha-color-primary: var(--primary);
  --altcha-color-success: var(--success);
  --altcha-color-error: var(--destructive);
  --altcha-max-width: 100%;
}
```

Turnstile draws inside an iframe the page cannot style: give it `data-size="flexible"` and `data-theme` ("light" or "dark", following the page), and let the slot supply the frame and the loading and failure states.

## Theming

Reads `--surface`, `--input`, `--input-hover`, `--gray-11`, `--gray-12`, `--success-subtle`, `--success-6`, `--success-subtle-fg`, `--destructive-subtle`, `--destructive-6`, `--destructive-subtle-fg`, `--destructive`, `--ring`, `--link` and the corner `--radius`, so a theme or `.dark` recolors it. The plain-CSS look is `spam-check-css`.
