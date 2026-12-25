import { expect, test } from "vitest";
import { type EccLevel, encode_qr } from "./encode";

const parse = (hex: string) => {
  const rows = hex.split(" ");
  return rows.map((row) =>
    [...BigInt(`0x${row}`).toString(2).padStart(rows.length, "0")].map(
      (bit) => bit === "1"
    )
  );
};

// each code as another encoder draws it, one hex number per row. the first is
// a single block; the second is long enough for several blocks and the
// version marks beside the corner squares
test.each<[text: string, ecc: EccLevel, rows: string]>([
  [
    "https://better.giving/org/1",
    "L",
    "1fd557f 104f941 175c95d 175dc5d 1753f5d 1046841 1fd557f 5300 1e5659d 205922 1bcf800 1bacaac 95ccd7 700671 a4d596 1606471 4c4dff 1e315 1fccd57 104d311 17485f9 175a8df 175aa56 1052c94 1fd8c7f",
  ],
  [
    "https://better.giving/campaigns/6f1c2a7e-5a0b-4a52-9d53-0c6f6d8f7c11",
    "H",
    "1fdc5f153397f 10527d1bed741 1758b8536a35d 174934520325d 1740f97f1b85d 105ea94527c41 1fd555555557f 1d30c48f000 757ebfc01be7 7300b8843054 add9bfe8df03 e14bc19589db 10c8d5e147307 a8f3b168a2f4 1fc467b887f0f 158e374bd6f77 36c8c5dcd4e8 1c88f372b7e6c 1cc6dceb5a0d9 4889c1620e70 6c073307bf65 980091b400c4 dfefa7f457ff 5188bc424911 553825483d5f 111c4d4462313 15f60f7d457f5 e8a7731801a3 afa4dabf7acd 16171eb050b38 ce391a5bd6d1 1216eba7c193a 126a11f07aab5 58925859818a 1726827f6e79 1f1bed28ca583 c764c8c4139e 1b087c1a68ae8 8cbb9fec7543 e2fbb0d3808b 1c4723fcc1bf1 12c144a8112 1fcfbfd4a195b 104e57c552f13 17588bfcc9ff7 175992b2a2af1 175318286d527 1049fbd7d8f51 1fc46de9ebdbf",
  ],
])("%s at %s", (text, ecc, rows) => {
  expect(encode_qr(text, ecc)).toEqual(parse(rows));
});

test("the longest text fits the largest code, and one more byte is refused", () => {
  expect(encode_qr("a".repeat(1273), "H")).toHaveLength(177);
  expect(() => encode_qr("a".repeat(1274), "H")).toThrow(RangeError);
});
