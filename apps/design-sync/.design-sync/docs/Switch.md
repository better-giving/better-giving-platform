---
category: Form
---

# Switch

An on/off form value: the words, then the switch at the row's end. A native checkbox with `role="switch"` that posts with its form.

`children` are the words and its name; `hint` is a muted sentence under them, read as its description. `size="md"` (default) is the form row, 44x24 on a row at least 50px tall; `size="sm"` is 36x20 for dense lists. Controlled with `checked` + `onChange(event)`, or uncontrolled with `defaultChecked`. `classes` is appended on the root.

A change that takes effect at once with no submit belongs to a `Button`, which can report saving and failure where it was pressed.
