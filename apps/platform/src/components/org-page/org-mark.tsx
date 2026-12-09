import { Image } from "@better-giving/ui";

export type TOrgMarkSize = "sm" | "hd" | "md" | "lg";

/** sm is the campaign and program header's, hd the Better Giving page header's
 * (40px in its 64px bar); md and lg step up a size at the md breakpoint */
const BOX: Record<TOrgMarkSize, { box: string; px: number; letter: string }> = {
  sm: { box: "size-7", px: 28, letter: "text-sm" },
  hd: { box: "size-10", px: 40, letter: "text-lg" },
  md: { box: "size-12 md:size-16", px: 64, letter: "text-xl md:text-2xl" },
  lg: { box: "size-20 md:size-26", px: 104, letter: "text-3xl md:text-4_5xl" },
};

interface IOrgMark {
  name: string;
  logo?: string | null;
  size: TOrgMarkSize;
  classes?: string;
}

/** the org's logo in a square frame, or the first letter of its name in the
 * same square when it has none. decorative: whatever holds it names it */
export function OrgMark({ name, logo, size, classes = "" }: IOrgMark) {
  const { box, px, letter } = BOX[size];
  const shape = `${box} shrink-0 rounded ${classes}`;

  if (logo) {
    // fitted whole on the light fill: a legacy upload need not be square, and
    // no stored logo is re-cropped
    return (
      <Image
        src={logo}
        alt=""
        width={px}
        height={px}
        className={`${shape} bg-surface object-contain border`}
      />
    );
  }
  return (
    <span
      aria-hidden
      data-monogram
      className={`${shape} grid place-items-center bg-secondary font-bold text-gray-12 ${letter}`}
    >
      {monogram(name)}
    </span>
  );
}

/** the name's first letter or digit, so "(CLICCS)" gives C rather than ( */
function monogram(name: string): string {
  const ch = name.match(/[\p{L}\p{N}]/u)?.[0] ?? name.trim().charAt(0);
  return ch.toLocaleUpperCase();
}
