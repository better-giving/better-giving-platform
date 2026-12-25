import { type ReactNode, useMemo } from "react";
import { type EccLevel, encode_qr } from "./encode";

interface Props {
  /** what a reader gets */
  value: string;
  /** use `H` when something covers the centre and the code will be printed */
  ecc?: EccLevel;
  /** any css colour: written on the drawing itself, so a copy of the svg
   * keeps it */
  color?: string;
  /** the svg's own id, for a caller that exports it */
  id?: string;
  /** size, on the svg */
  className: string;
  /** laid over the centre */
  children?: ReactNode;
}

/** a QR code on white. nothing here names it for a screen reader, so show the
 * value as text beside it. */
export function Qr({
  value,
  ecc = "L",
  color = "#000000",
  id,
  className,
  children,
}: Props) {
  const { d, size } = useMemo(() => {
    const rows = encode_qr(value, ecc);
    return {
      size: rows.length,
      // one light module around it
      d: rows
        .flatMap((row, r) =>
          row.map((dark, c) => (dark ? `M${c + 1},${r + 1}h1v1h-1z` : ""))
        )
        .join(""),
    };
  }, [value, ecc]);

  return (
    <div className="relative w-fit bg-white">
      <svg
        id={id}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${size + 2} ${size + 2}`}
        shapeRendering="crispEdges"
        aria-hidden="true"
        className={className}
      >
        <path fill={color} d={d} />
      </svg>
      {children && (
        <div className="absolute top-1/2 left-1/2 -translate-1/2">
          {children}
        </div>
      )}
    </div>
  );
}
