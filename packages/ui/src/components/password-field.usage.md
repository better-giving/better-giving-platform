# password-field

Registry item `password-field` (file: `components/password-field.tsx`). Needs the `tokens` item, the `bare-icon-button` item, `react`, `@ark-ui/react` and `lucide-react`. The plain-CSS look is `password-field-css`.

## API

`import { PasswordField } from "./components/password-field"`. A password in the field anatomy with a show and hide toggle at its end, on Ark UI's password input.

```tsx
<PasswordField label="Password" name="password" error={error} />
<PasswordField
  label="New password"
  hint="At least 12 characters, with a number."
  name="password"
  autoComplete="new-password"
/>
```

- `label`: the field's name, above the control.
- `hint`: help under the label; the input is described by it.
- `error`: the message right under the control. The edge turns destructive and the input is `aria-invalid`. The component writes no copy: pass the app's ("Incorrect email or password.", "The passwords don't match.").
- `autoComplete`: `"current-password"` (the default) on sign-in; `"new-password"` on sign-up and reset, so a password manager offers to generate and save one instead of filling the old one.
- `id`: the input's own id, for an outside `<label for>` or an error summary's link. It goes to Ark's `ids.input`, so the label's `for` and the toggle's `aria-controls` follow it. Absent, one is minted.
- `name`: the value submits with the form under it.
- `required`: the label's star and `aria-required` on the input. Native `required` is withheld, so the browser's bubble does not run before the app's own check.
- `disabled`: the input and the toggle are both off.
- `readOnly`: the fill is muted, the input stays focusable and selectable, and the toggle stays live, so the value can be read and copied.
- `ref`: the input.
- Any other input prop (`value`, `onChange`, `defaultValue`, `placeholder`) goes to the input.
- `classes`: appended last, on the field's root.

## States

- Rest: masked, the eye at the end in gray-11 (gray-12 under the pointer). No lock glyph before the value.
- Focus in the input: the house ring on the field, 2px of `--ring`, 2px out.
- Focus on the toggle (Tab from the input): the ring on the eye alone; the field draws none.
- Revealed: the value as text, the eye-off glyph, the label "Hide password".
- Invalid: the destructive edge, the message under the control.
- Disabled: gray-3 fill, gray-11 ink, no pointer, the eye at 60% and off.
- Read-only: the same fill, with the eye live.
- The field is 42px tall, with 10px of padding on every side. Its 14px text is 16px on a coarse pointer, so a phone does not zoom on focus.

Only whether the value shows is the component's own state. It hides the value again when the form is submitted or reset.

No strength meter, and no copy in the component.

## Accessibility

- The input is named by the label and described by the hint. While an error shows, its id is the input's `aria-errormessage` and joins `aria-describedby`; both drop it when it clears.
- The toggle is a real button in the tab order after the input, named "Show password" or "Hide password" for what it will do, with `aria-controls` naming the input. Enter and Space flip it and focus stays on it; a press with the pointer flips it and puts the caret back in the input.
- The toggle's hit area is `--ds-hit-target`: 24px, 44px on a coarse pointer.

## Theming

Every color is a role: `--surface`, `--input`, `--input-hover`, `--ring`, `--destructive`, `--destructive-subtle-fg`, `--gray-3`, `--gray-11` and `--gray-12`. A theme or `.dark` recolors it.
