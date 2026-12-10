---
category: Form
---

# Switch

An on/off form value: the words and the switch. A native checkbox with `role="switch"` that posts with its form.

`children` are the words and its name; `hint` is a muted sentence under them, read as its description. A switch with words is always the 26x14 track and takes no `size`; `layout="end"` (default) puts the switch at the row's far end, `layout="inline"` right after the words. A bare switch with no words, named by `aria-label` or `aria-labelledby`, takes `size` `md` (44x24), `sm` (36x20) or `xs` (26x14). Controlled with `checked` + `onChange(event)`, or uncontrolled with `defaultChecked`. `classes` is appended on the root.

A change that takes effect at once with no submit belongs to a `Button`, which can report saving and failure where it was pressed.
