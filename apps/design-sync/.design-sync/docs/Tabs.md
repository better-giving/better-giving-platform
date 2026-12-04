---
category: Content
---

# Tabs

An underlined tab row switching between panels of one screen, in parts: `Tabs` > `TabList` > `Tab`, then one `TabPanel` per tab.

`TabList` is named with `aria-label` and carries the variants: `size` (`sm` for a tab set inside a card or a dense admin view, `md` otherwise), and either `stretch` (the tabs share the row's width) or `scroll` (the row scrolls sideways under a fade when the tabs run out of room). A tab may lead with a small icon. `TabPanel` keeps 16px under the row itself.

Uncontrolled with `defaultValue`, or controlled with `value` + `onValueChange({ value })`.

Not for a donor choosing a payment method: that is a filled, stacked selector of its own, not a tab row.
