import { describe, expect, test } from "vitest";
import { from_full, to_full_or_anonymous } from "./name";

describe("from_full", () => {
  test.each([
    ["Cher", { fn: "Cher", ln: undefined }],
    ["John Doe", { fn: "John", ln: "Doe" }],
    ["Mary Ann Van Dyke", { fn: "Mary", ln: "Ann Van Dyke" }],
    ["  Mary   Ann\tVan   Dyke  ", { fn: "Mary", ln: "Ann Van Dyke" }],
    ["  Cher  ", { fn: "Cher", ln: undefined }],
    ["", { fn: undefined, ln: undefined }],
    ["   \t ", { fn: undefined, ln: undefined }],
    [undefined, { fn: undefined, ln: undefined }],
    [null, { fn: undefined, ln: undefined }],
  ])("splits %j into %o", (input, expected) => {
    expect(from_full(input)).toStrictEqual(expected);
  });
});

describe("to_full_or_anonymous", () => {
  test.each([
    ["Mary", "Ann Van Dyke", "Mary Ann Van Dyke"],
    ["Cher", undefined, "Cher"],
    ["Cher", "", "Cher"],
    ["  Mary  ", "  Ann  ", "Mary Ann"],
    [undefined, undefined, "Anonymous"],
    ["", "   ", "Anonymous"],
  ])("joins (%j, %j) into %j", (first, last, expected) => {
    expect(to_full_or_anonymous(first, last)).toBe(expected);
  });
});
