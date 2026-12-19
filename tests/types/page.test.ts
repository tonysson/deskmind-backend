import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../../src/types/page.js";

describe("curseur de pagination", () => {
  it("fait l'aller-retour sans rien perdre (microsecondes comprises)", () => {
    const key = { sortKey: "2026-12-19 10:00:00.000123+00", id: "factura/a" };
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
  });

  it("refuse un curseur abîmé ou inventé", () => {
    expect(decodeCursor("abc")).toBeNull();
    expect(decodeCursor(Buffer.from('["pas une date","x"]').toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from('{"a":1}').toString("base64url"))).toBeNull();
  });
});