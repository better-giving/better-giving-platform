// `entry.tsx` exports each `Content` as `TooltipContent` and `HoverCardContent`
// on the bundle the previews see as `@better-giving/ui`. the package's own
// barrel has no such names (see NOTES.md, the `Arrow`/`Content` collision), so
// they are declared here. importing `@better-giving/ui/tooltip` in a preview
// would bundle a second copy, whose `Content` never hears from the first one's
// `Tooltip`.
export {};

declare module "@better-giving/ui" {
  export const TooltipContent: typeof import("@better-giving/ui/tooltip").Content;
  export const HoverCardContent: typeof import("@better-giving/ui/hover-card").Content;
}
