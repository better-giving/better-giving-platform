import { flat_colors } from "@better-giving/brand/flat";

export interface IUtcDate {
  /** `to_pretty_utc`'s "2026-12-24 22:41:07 (UTC)"; any other form shows as is */
  children: string;
}

export function UtcDate({ children }: IUtcDate) {
  const [, stamp] = /^(.+) \(UTC\)$/.exec(children) ?? [];
  if (!stamp) return <>{children}</>;
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      {stamp}{" "}
      <span style={{ fontSize: 12, color: flat_colors.gray_11 }}>UTC</span>
    </span>
  );
}
