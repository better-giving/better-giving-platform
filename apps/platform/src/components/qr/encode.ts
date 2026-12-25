/** error correction: `L` stays readable with about 7% of the code covered or
 *  damaged, `H` with about 30% and a denser picture */
export type EccLevel = "L" | "H";

/** a level's two format bits, then per version (index 0 is version 1) the error
 *  correction bytes in each block and the number of blocks: ISO/IEC 18004,
 *  table 9 */
const LEVELS: Record<
  EccLevel,
  { bits: number; ecc_bytes: number[]; blocks: number[] }
> = {
  L: {
    bits: 0b01,
    ecc_bytes: [
      7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28,
      28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
      30, 30, 30,
    ],
    blocks: [
      1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10,
      12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
    ],
  },
  H: {
    bits: 0b10,
    ecc_bytes: [
      17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28,
      26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
      30, 30, 30, 30,
    ],
    blocks: [
      1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25,
      34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77,
      81,
    ],
  },
};

/** the eight masks: whether the module at row `r`, column `c` flips */
const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const size_of = (version: number) => version * 4 + 17;

/** where the centres of the small alignment squares fall, on both axes */
function alignment_centres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step =
    version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const last = size_of(version) - 7;
  return [
    6,
    ...Array.from({ length: count - 1 }, (_, i) => last - step * i).reverse(),
  ];
}

/** a grid with everything but the data on it; `undefined` is a data module */
function frame_of(version: number): (boolean | undefined)[][] {
  const size = size_of(version);
  const grid = Array.from({ length: size }, () =>
    Array.from({ length: size }, (): boolean | undefined => undefined)
  );
  // concentric squares around a centre, `light` naming the light rings
  const square = (r0: number, c0: number, reach: number, light: number[]) => {
    for (let r = Math.max(0, r0 - reach); r <= r0 + reach && r < size; r++) {
      for (let c = Math.max(0, c0 - reach); c <= c0 + reach && c < size; c++) {
        const ring = Math.max(Math.abs(r - r0), Math.abs(c - c0));
        grid[r][c] = !light.includes(ring);
      }
    }
  };

  for (let i = 0; i < size; i++) {
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }
  const centres = alignment_centres(version);
  const last = centres.length - 1;
  centres.forEach((r, i) => {
    centres.forEach((c, j) => {
      const in_corner =
        (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && !j);
      if (!in_corner) square(r, c, 2, [1]);
    });
  });
  square(3, 3, 4, [2, 4]);
  square(3, size - 4, 4, [2, 4]);
  square(size - 4, 3, 4, [2, 4]);

  // holds the format's place; each mask writes its own
  write_format(grid, 0);
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const near = Math.floor(i / 3);
      const far = size - 11 + (i % 3);
      grid[near][far] = dark;
      grid[far][near] = dark;
    }
  }
  return grid;
}

/** both copies of the level and mask, around the corner squares */
function write_format(grid: (boolean | undefined)[][], data: number) {
  const size = grid.length;
  let rest = data;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  const bits = ((data << 10) | rest) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    // down column 8 and out along row 8, past the timing lines at 6
    if (i < 8) grid[i < 6 ? i : i + 1][8] = dark;
    else grid[8][i === 8 ? 7 : 14 - i] = dark;
    if (i < 8) grid[8][size - 1 - i] = dark;
    else grid[size - 15 + i][8] = dark;
  }
  grid[size - 8][8] = true;
}

/** products in the field the error correction works in */
function times(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    if ((b >>> bit) & 1) product ^= a;
  }
  return product;
}

/** the Reed-Solomon bytes that follow `data`, `count` of them */
function ecc_of(data: number[], count: number): number[] {
  // the product of (x - 2^i), highest power first and its leading 1 left out
  let divisor = [1];
  let root = 1;
  for (let i = 0; i < count; i++) {
    const next = [...divisor, 0];
    divisor.forEach((coef, j) => {
      next[j + 1] ^= times(coef, root);
    });
    divisor = next;
    root = times(root, 2);
  }
  const rest = Array.from({ length: count }, () => 0);
  for (const byte of data) {
    const factor = byte ^ (rest.shift() ?? 0);
    rest.push(0);
    for (let j = 0; j < count; j++) rest[j] ^= times(divisor[j + 1], factor);
  }
  return rest;
}

/** how much a pattern would trouble a reader; the mask with the least wins */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  const rows = grid.map((row) => row.map((dark) => (dark ? 1 : 0)).join(""));
  const cols = rows.map((_, c) => rows.map((row) => row[c]).join(""));
  for (const line of [...rows, ...cols]) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) score += run.length - 2;
    // looks like a corner square, with the light margin on either side
    const wide = `0000${line}0000`;
    score += 40 * [...wide.matchAll(/(?=00001011101|10111010000)/g)].length;
  }
  for (let r = 1; r < size; r++) {
    for (let c = 1; c < size; c++) {
      const dark = grid[r][c];
      if (
        grid[r - 1][c] === dark &&
        grid[r][c - 1] === dark &&
        grid[r - 1][c - 1] === dark
      )
        score += 3;
    }
  }
  const dark = rows.join("").replaceAll("0", "").length;
  return score + 10 * Math.floor(Math.abs((dark / size ** 2) * 20 - 10));
}

/**
 * a QR code of `text`, as rows of modules, `true` for dark, without the light
 * margin around it. it is the smallest that holds the text's UTF-8 bytes.
 *
 * throws a RangeError past what the largest holds: 2953 bytes at `L`, 1273 at
 * `H`.
 */
export function encode_qr(text: string, ecc: EccLevel): boolean[][] {
  const level = LEVELS[ecc];
  const bytes = [...new TextEncoder().encode(text)];

  for (let version = 1; version <= 40; version++) {
    const frame = frame_of(version);
    const slots = frame.flat().filter((dark) => dark === undefined).length;
    const total = Math.floor(slots / 8);
    const blocks = level.blocks[version - 1];
    const ecc_bytes = level.ecc_bytes[version - 1];
    const room = total - blocks * ecc_bytes;
    // the mode takes 4 bits and the length 8 or 16, then 4 bits end the text
    const length_bytes = version < 10 ? 1 : 2;
    if (bytes.length + length_bytes + 1 > room) continue;

    const nibbles = [
      0b0100,
      ...(length_bytes === 2
        ? [bytes.length >>> 12, (bytes.length >>> 8) & 15]
        : []),
      (bytes.length >>> 4) & 15,
      bytes.length & 15,
      ...bytes.flatMap((byte) => [byte >>> 4, byte & 15]),
      0,
    ];
    const data = Array.from(
      { length: nibbles.length / 2 },
      (_, i) => (nibbles[i * 2] << 4) | nibbles[i * 2 + 1]
    );
    for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);

    // the last blocks are a byte longer when the data doesn't divide evenly
    const short = Math.floor(room / blocks);
    const longer = room % blocks;
    let at = 0;
    const split = Array.from({ length: blocks }, (_, i) => {
      const end = at + short + (i < blocks - longer ? 0 : 1);
      const part = data.slice(at, end);
      at = end;
      return { part, ecc: ecc_of(part, ecc_bytes) };
    });
    const woven: number[] = [];
    for (let i = 0; i <= short; i++)
      for (const { part } of split) if (i < part.length) woven.push(part[i]);
    for (let i = 0; i < ecc_bytes; i++)
      for (const block of split) woven.push(block.ecc[i]);

    return best_mask(frame, woven, level.bits);
  }
  throw new RangeError("Text too long for a QR code");
}

function best_mask(
  frame: (boolean | undefined)[][],
  bytes: number[],
  level_bits: number
): boolean[][] {
  const size = frame.length;
  // two columns at a time from the right, up then down, over the timing column
  const path: [r: number, c: number][] = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1])
        if (frame[r][c] === undefined) path.push([r, c]);
    }
  }

  let best: { grid: boolean[][]; score: number } | undefined;
  MASKS.forEach((flips, mask) => {
    const grid = frame.map((row) => row.slice());
    path.forEach(([r, c], i) => {
      const dark = (((bytes[i >>> 3] ?? 0) >>> (7 - (i & 7))) & 1) === 1;
      grid[r][c] = dark !== flips(r, c);
    });
    write_format(grid, (level_bits << 3) | mask);
    const full = grid as boolean[][];
    const score = penalty(full);
    if (!best || score < best.score) best = { grid: full, score };
  });
  return (best as { grid: boolean[][] }).grid;
}
