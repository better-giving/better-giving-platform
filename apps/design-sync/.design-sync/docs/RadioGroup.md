---
category: Form
---

# RadioGroup

One choice out of a short, always-visible set: a fieldset of native radios sharing one `name`, with `Radio` children.

`legend` is the question the group asks, drawn above it; `name` is what every radio submits under. Each `Radio` takes its words as children (its name) and the input's own props: `value`, `checked`/`defaultChecked`, `onChange`, `disabled`. `error` is the predicate under the group, said once. One tab stop; the arrow keys move and check.

Not for switching panels of one screen (that is `Tabs`), nor for a long list (that is `Select` or `Combo`).
