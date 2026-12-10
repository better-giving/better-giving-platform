---
name: platform-typecheck-heap
description: apps/platform `tsc --noEmit` OOMs at node's default heap in this sandbox; run it with NODE_OPTIONS=--max-old-space-size=6144
metadata:
  type: reference
---

`pnpm exec tsc --noEmit -p tsconfig.json` in apps/platform dies with "JavaScript heap out of memory" after about 70s at the default heap. With `NODE_OPTIONS=--max-old-space-size=6144` it completes, in a few minutes. Run it alone: the sandbox budget is shared, and no test suite should run beside it.
