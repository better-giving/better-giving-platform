---
category: Form
---

# FileDropzone

Pick or drop one file, a picture or a document.

Turn `facts` on: the empty box then lists the accepted types and the size limit, read from `accept` and `max_size`. For a picture, pass the best dimensions as a phrase, `facts={{ dimensions }}`. Keep `hint` for a sentence that says something else.

The error stands at the bottom of the field and names the rule that was broken: "harbor-van.jpg is 8.4 MB, over the 5 MB limit." Nothing else goes under the box.

A held picture takes the field's shape (`aspect`, or `round`) over Replace, Crop and Remove. A held document is its name, a link when `file.href` is set. The part uploads nothing: report the upload through `upload` and the result through `file` or `error`.
The drag-over state is interaction-only and does not appear on a static card.
