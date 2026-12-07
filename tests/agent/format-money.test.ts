import { describe, expect, it } from "vitest";
import { formatCents } from "../../src/agent/tools/format-money.js";

describe("formatCents", () => {
  it("écrit les centimes en euros, à la française", () => {
    expect(formatCents(102528)).toBe("1 025,28 €");
    expect(formatCents(2880)).toBe("28,80 €");
    expect(formatCents(5)).toBe("0,05 €");
  });
});