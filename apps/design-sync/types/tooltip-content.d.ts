// `entry.tsx` exports `Content` as `TooltipContent` on the bundle the previews
// see as `@better-giving/ui`. the package's own barrel has no such name (see
// NOTES.md, the `Arrow`/`Content` collision), so it is declared here. importing
// `@better-giving/ui/tooltip` in a preview would bundle a second copy, whose
// `Content` never hears from the first one's `Tooltip`.
export {};

declare module "@better-giving/ui" {
  export const TooltipContent: typeof import("@better-giving/ui/tooltip").Content;
}
