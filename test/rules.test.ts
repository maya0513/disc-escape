import { describe, expect, it } from "vitest";
import {
  applyWin,
  canPlay,
  decodeSave,
  encodeSave,
  initialSave,
  isFullPerfect,
  isReverseUnlocked,
  perfectLimit,
  starsFor,
} from "../lib/rules.ts";

describe("stars", () => {
  it("matches the star table", () => {
    // limit 4 (reverse 7): 0-4 throws 3 stars, 5-6 two, 7-8 one, 9+ zero
    expect([0, 4, 5, 6, 7, 8, 9].map((n) => starsFor(n, 4))).toEqual([3, 3, 2, 2, 1, 1, 0]);
    // limit 0 (reverse 1)
    expect([0, 1, 2, 3].map((n) => starsFor(n, 0))).toEqual([3, 2, 1, 0]);
    // limit 1: one throw or fewer is PERFECT, anything more is zero
    expect([0, 1, 2].map((n) => starsFor(n, 1))).toEqual([3, 3, 0]);
    // limit 11: h=5
    expect([11, 16, 17, 21, 22].map((n) => starsFor(n, 11))).toEqual([3, 2, 1, 1, 0]);
  });

  it("has PERFECT limits for all 30 internal levels", () => {
    const limits = Array.from({ length: 30 }, (_, i) => perfectLimit(i + 1));
    expect(limits).toEqual([
      1, 7, 5, 5, 5, 6, 9, 9, 7, 8, 6, 5, 3, 7, 11,
      0, 5, 2, 4, 3, 3, 4, 5, 4, 8, 4, 2, 2, 2, 9,
    ]);
    expect(perfectLimit(22)).toBe(4);
  });
});

describe("save", () => {
  it("starts with only level 1 unlocked", () => {
    const save = initialSave();
    expect(canPlay(save, 1)).toBe(true);
    expect(canPlay(save, 2)).toBe(false);
    expect(isReverseUnlocked(save)).toBe(false);
  });

  it("round-trips through the 90-character form", () => {
    let save = initialSave();
    save = applyWin(save, 1, 1);
    save = applyWin(save, 2, 9);
    const encoded = encodeSave(save);
    expect(encoded.v).toBe("0.3");
    expect(encoded.l).toHaveLength(90);
    expect(decodeSave(encoded)).toEqual(save);
  });

  it("keeps the best stars and unlocks the next level", () => {
    let save = initialSave();
    save = applyWin(save, 1, 1);
    expect(save.entries[0]).toEqual({ state: "win", stars: 3, played: true });
    expect(canPlay(save, 2)).toBe(true);
    save = applyWin(save, 1, 5);
    expect(save.entries[0]?.stars).toBe(3);
  });

  it("unlocks reverse mode after normal level 15", () => {
    let save = initialSave();
    save = applyWin(save, 15, 11);
    expect(isReverseUnlocked(save)).toBe(true);
    expect(canPlay(save, 16)).toBe(true);
  });

  it("rejects malformed saves", () => {
    expect(() => decodeSave(null)).toThrow();
    expect(() => decodeSave({ v: "0.2", l: "u00".repeat(30) })).toThrow();
    expect(() => decodeSave({ v: "0.3", l: "u00" })).toThrow();
    expect(() => decodeSave({ v: "0.3", l: "x00".repeat(30) })).toThrow();
    expect(() => decodeSave({ v: "0.3", l: "u40".repeat(30) })).toThrow();
    expect(() => decodeSave({ v: "0.3", l: "u02".repeat(30) })).toThrow();
    expect(() => decodeSave({ v: "0.3", l: "l10".repeat(30) })).toThrow();
  });

  it("detects full PERFECT", () => {
    let save = initialSave();
    for (let level = 1; level <= 30; level++) {
      save = applyWin(save, level, perfectLimit(level));
    }
    expect(isFullPerfect(save)).toBe(true);
  });
});
