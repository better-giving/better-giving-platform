---
category: Form
---

# Slider

A number, a pair, or a position along a named scale, picked by dragging thumbs along a track, in the field anatomy (label, hint, track, ends).

Controlled: `value` + `on_change(next)` — a number for one thumb, `[lower, upper]` for two (two need `thumb_labels`). `min`/`max`/`step` set the scale (0–100 by 1), or `stops` names every position. `label` names it (`hide_label` keeps it for screen readers only); `hint` sits under it. `format` shapes the value as read; `show_readout` draws it at the end of the label row, `show_ends` draws the ends under the track. `name` submits it with its form. `classes` is appended on the root.

Not for a precise figure a donor types (that is `Input`).
