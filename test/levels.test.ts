import { describe, expect, it } from "vitest";
import { createGame, visibleHelps } from "../lib/engine.ts";
import { mirrorLevel } from "../lib/mirror.ts";
import { checkRoute } from "../lib/route-check.ts";
import { perfectLimit } from "../lib/rules.ts";
import { validateLevel } from "../lib/validate.ts";
import { loadBase } from "./helpers.ts";

// Camera bounds and start/goal origins from the layout specification.
const BOUNDS: [number, number, number, number][] = [
  [-90, 2610, -720, 540], [-90, 2250, -270, 1260], [90, 1980, -90, 1350],
  [0, 2880, 180, 1350], [0, 3150, -810, 720], [-90, 2430, -180, 810],
  [-90, 2970, -450, 810], [-90, 2970, -360, 900], [-180, 3240, -810, 900],
  [-90, 2970, -450, 810], [-2.4, 1530, -160, 1260], [0, 1980, -1620, 360],
  [90, 2070, -75.2, 1575], [90, 3510, 0, 1295], [-270, 3195, 90, 2825],
];
const STARTS: [number, number][] = [
  [90, 270], [90, 270], [331, 1170], [582.1, 1080], [180, 540],
  [46, 89.1], [180, 270], [180, 270], [53, 268.3], [180, 453.1],
  [90, 270], [154.1, 270], [180, 450], [195, 438.1], [134.1, 350.1],
];

describe("converted levels", () => {
  it("validates all 15 base levels against the schema", () => {
    for (let level = 1; level <= 15; level++) {
      const data = loadBase(level);
      expect(data.level).toBe(level);
      expect(data.goals.length).toBeGreaterThanOrEqual(1);
      expect(data.switches.length).toBe(data.doors.length);
    }
  });

  it("matches the specified camera bounds, starts, and goals", () => {
    for (let level = 1; level <= 15; level++) {
      const data = loadBase(level);
      const [left, right, top, bottom] = BOUNDS[level - 1] as [number, number, number, number];
      expect(data.cameraBounds.left).toBeCloseTo(left, 5);
      expect(data.cameraBounds.right).toBe(right);
      expect(data.cameraBounds.top).toBe(top);
      expect(data.cameraBounds.bottom).toBe(bottom);
      const [sx, sy] = STARTS[level - 1] as [number, number];
      expect(data.start.x).toBeCloseTo(sx, 5);
      expect(data.start.y).toBeCloseTo(sy, 5);
    }
    expect(loadBase(7).goals[0]).toMatchObject({ x: 2880, y: 90 });
    expect(loadBase(13).goals).toHaveLength(1);
    expect(loadBase(15).goals).toHaveLength(1);
  });

  it("rejects schema violations", () => {
    const data = loadBase(7);
    expect(() => validateLevel({ ...data, version: 2 })).toThrow();
    expect(() => validateLevel({ ...data, goals: [] })).toThrow();
    expect(() => validateLevel({ ...data, doors: [] })).toThrow();
    expect(() =>
      validateLevel({
        ...data,
        solids: [{ ...data.solids[0], kind: "mystery" }],
      }),
    ).toThrow();
  });
});

describe("all 30 internal levels", () => {
  it("loads, connects start to goal, and keeps targets consistent", () => {
    for (let internal = 1; internal <= 30; internal++) {
      const base = loadBase(internal > 15 ? internal - 15 : internal);
      const game = createGame(base, internal);
      const route = checkRoute(game.data);
      expect(route.goalReachable, `level ${internal} goal`).toBe(true);
      expect(route.switchesReachable, `level ${internal} switches`).toBe(true);
      expect(route.doorsReachable, `level ${internal} doors`).toBe(true);
      expect(game.perfectLimit).toBe(perfectLimit(internal));
      // Mandatory targets never exceed what the limit can cover: each door
      // needs its switch, and levels with switches allow at least one throw.
      if (game.switches.length > 0) {
        expect(game.perfectLimit, `level ${internal} limit`).toBeGreaterThanOrEqual(1);
      }
      expect(game.player.facing).toBe(internal > 15 ? -1 : 1);
    }
  });

  it("mirrors reverse levels without swapping start and goal", () => {
    const base = loadBase(7);
    const mirrored = mirrorLevel(base);
    expect(mirrored.start.x).toBe(-180);
    expect(mirrored.goals[0]?.x).toBe(-2880);
    expect(mirrored.cameraBounds.left).toBe(-2970);
    expect(mirrored.cameraBounds.right).toBe(90);
    expect(mirrored.enemies).toHaveLength(base.enemies.length);
    for (const [i, enemy] of mirrored.enemies.entries()) {
      expect(enemy.facing).toBe(-(base.enemies[i]?.facing ?? 0));
    }
    const game = createGame(base, 22);
    expect(game.reverse).toBe(true);
    expect(visibleHelps(game)).toEqual([]);
    const normal = createGame(loadBase(1), 1);
    expect(visibleHelps(normal).length).toBeGreaterThan(0);
  });
});
