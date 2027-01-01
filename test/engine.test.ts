import { describe, expect, it } from "vitest";
import { createGame, stepGame, type GameState } from "../lib/engine.ts";
import type { LevelData } from "../lib/types.ts";
import { input, loadBase, place, stepN, stepUntil, syntheticLevel } from "./helpers.ts";

function fresh(overrides: Partial<LevelData> = {}): GameState {
  const game = createGame(syntheticLevel(overrides), 1);
  place(game, 0, 300, 1);
  return game;
}

describe("player movement", () => {
  it("accelerates to 18px/frame in 8 frames and stops in 5", () => {
    const game = fresh();
    const speeds: number[] = [];
    for (let f = 0; f < 8; f++) {
      stepGame(game, input({ right: true }));
      speeds.push(Math.round(game.player.vx * 100) / 100);
    }
    expect(speeds).toEqual([3.33, 6.33, 9.03, 11.46, 13.65, 15.62, 17.39, 18]);
    const stopping: number[] = [];
    for (let f = 0; f < 5; f++) {
      stepGame(game, input());
      stopping.push(Math.round(game.player.vx * 100) / 100);
    }
    expect(stopping).toEqual([11.82, 7.77, 5.1, 3.35, 0]);
  });

  it("jumps about 78px on a tap and 135px held, then double-jumps", () => {
    const tap = fresh();
    let minY = tap.player.y;
    stepGame(tap, input({ up: true }));
    for (let f = 0; f < 40; f++) {
      stepGame(tap, input());
      minY = Math.min(minY, tap.player.y);
    }
    expect(302 - minY).toBeGreaterThan(80);
    expect(302 - minY).toBeLessThan(88);
    expect(tap.player.grounded).toBe(true);

    const held = fresh();
    minY = held.player.y;
    for (let f = 0; f < 50; f++) {
      stepGame(held, input({ up: true }));
      minY = Math.min(minY, held.player.y);
    }
    expect(302 - minY).toBeGreaterThan(128);
    expect(302 - minY).toBeLessThan(142);

    const dbl = fresh();
    minY = dbl.player.y;
    stepGame(dbl, input({ up: true }));
    stepN(dbl, input(), 8);
    for (let f = 0; f < 60; f++) {
      stepGame(dbl, input({ up: true }));
      minY = Math.min(minY, dbl.player.y);
    }
    expect(302 - minY).toBeGreaterThan(195);
    expect(302 - minY).toBeLessThan(215);
  });

  it("slides about 177px from full speed and crouches at low speed", () => {
    const game = fresh();
    place(game, -600, 300, 1);
    stepN(game, input({ right: true }), 20);
    expect(game.player.vx).toBe(18);
    const startX = game.player.x;
    stepGame(game, input({ down: true }));
    expect(game.player.mode).toBe("slide");
    stepUntil(game, input({ down: true }), (g) => g.player.mode === "duck", 60);
    expect(game.player.x - startX).toBeGreaterThan(160);
    expect(game.player.x - startX).toBeLessThan(195);

    const slow = fresh();
    stepGame(slow, input({ down: true }));
    expect(slow.player.mode).toBe("duck");
    expect(slow.player.vx).toBe(0);
  });

  it("does not cascade sideways when landing flush against a step", () => {
    // Level 1: run right, jump, and land against the step at x=1440. The
    // side point ends up inside the floor platform; resolving every
    // containing rectangle in order used to teleport the player across
    // the row of blocks to x>2100.
    const game = createGame(loadBase(1), 1);
    let jumpedAt = -1;
    let prevX = game.player.x;
    let maxStep = 0;
    for (let f = 0; f < 140; f++) {
      const p = game.player;
      if (jumpedAt < 0 && p.grounded && p.x >= 1100) jumpedAt = f;
      const up = jumpedAt >= 0 && f - jumpedAt < 8;
      stepGame(game, input({ right: true, up }));
      maxStep = Math.max(maxStep, Math.abs(game.player.x - prevX));
      prevX = game.player.x;
    }
    expect(maxStep).toBeLessThanOrEqual(25);
    expect(game.player.x).toBeLessThan(1600);
    expect(game.status).toBe("playing");
  });

  it("falls to death far below the camera bounds", () => {
    const game = fresh();
    game.player.y = game.data.cameraBounds.bottom + 500;
    game.player.mode = "fall";
    game.player.grounded = false;
    stepGame(game, input());
    expect(game.status).toBe("lost");
  });
});

describe("disc", () => {
  it("throws in the three fixed directions at speed 35", () => {
    const ground = fresh();
    stepGame(ground, input({ attack: true }));
    const disc = ground.discs[0];
    expect(disc).toBeDefined();
    expect(Math.hypot(disc?.vx ?? 0, disc?.vy ?? 0)).toBeCloseTo(35, 5);
    expect(disc?.vy).toBeGreaterThan(0);
    expect(ground.throws).toBe(1);
    expect(ground.player.canShoot).toBe(false);

    const duck = fresh();
    place(duck, 0, 300, 1, "duck");
    stepGame(duck, input({ down: true, attack: true }));
    expect(duck.discs[0]?.vy).toBeLessThan(0);

    const air = fresh();
    air.player.mode = "fall";
    air.player.grounded = false;
    air.player.y = 100;
    stepGame(air, input({ attack: true }));
    const airDisc = air.discs[0];
    expect((airDisc?.vy ?? 0) / (airDisc?.vx ?? 1)).toBeCloseTo(2, 5);
  });

  it("bounces, counts bounce frames, returns, and can be caught", () => {
    const wall = {
      id: "wall",
      kind: "block" as const,
      assetId: "block1",
      x: 200,
      y: 0,
      w: 92,
      h: 300,
      cell: [2, 0] as [number, number],
      reg: [0, 1, 0, 3] as [number, number, number, number],
      breakable: false,
    };
    const game = fresh({ solids: [...syntheticLevel().solids, wall] });
    const events = stepGame(game, input({ attack: true }));
    events.push(...stepUntil(game, input(), (g) => g.player.canShoot, 200));
    expect(events.some((e) => e.kind === "discBounce")).toBe(true);
    expect(events.some((e) => e.kind === "discCatch")).toBe(true);
    expect(game.discs).toHaveLength(0);
    expect(game.throws).toBe(1);
  });

  it("pierces enemies and glass in one throw", () => {
    const glass = {
      id: "glass",
      kind: "glass-block" as const,
      assetId: "block1_verre",
      x: 300,
      y: 210,
      w: 92,
      h: 91,
      cell: [3, 2] as [number, number],
      reg: [0, 1, 0, 1] as [number, number, number, number],
      breakable: true,
    };
    const game = fresh({
      solids: [...syntheticLevel().solids, glass],
      enemies: [
        { id: "e1", x: 150, y: 319, cell: [1, 3], reg: [-2, 2, -2, 1], facing: -1 },
        { id: "e2", x: 500, y: 319, cell: [5, 3], reg: [-2, 2, -2, 1], facing: -1 },
      ],
    });
    // Keep enemies from shooting back during the test.
    for (const e of game.enemies) e.lastShootFrame = -1000;
    stepGame(game, input({ attack: true }));
    stepN(game, input(), 30);
    expect(["explode", "destroyed"]).toContain(game.enemies[0]?.mode);
    expect(game.solids.find((s) => s.id === "glass")?.broken).toBe(true);
  });

  it("does not throw into a wall it is pressed against", () => {
    const wall = {
      id: "wall",
      kind: "block" as const,
      assetId: "block1",
      x: 30,
      y: 0,
      w: 92,
      h: 300,
      cell: [0, 0] as [number, number],
      reg: [0, 1, 0, 3] as [number, number, number, number],
      breakable: false,
    };
    const game = fresh({ solids: [...syntheticLevel().solids, wall] });
    stepGame(game, input({ attack: true }));
    expect(game.throws).toBe(0);
    expect(game.discs).toHaveLength(0);
  });
});

describe("enemies", () => {
  it("patrols, waits 35 frames at the edge, and turns", () => {
    const game = fresh({
      enemies: [
        { id: "e1", x: 400, y: 319, cell: [4, 3], reg: [-2, 2, -2, 1], facing: 1 },
      ],
    });
    place(game, -600, 300, 1);
    const enemy = game.enemies[0] as NonNullable<(typeof game.enemies)[0]>;
    enemy.active = true;
    // Floor ends at x=1000; the enemy walks right, stops, waits, turns.
    let stoppedAt = -1;
    let turnedAt = -1;
    for (let f = 0; f < 400; f++) {
      stepGame(game, input());
      if (stoppedAt < 0 && enemy.vx === 0 && enemy.x > 900) stoppedAt = f;
      if (stoppedAt >= 0 && enemy.facing === -1) {
        turnedAt = f;
        break;
      }
    }
    expect(stoppedAt).toBeGreaterThan(0);
    expect(turnedAt - stoppedAt).toBeGreaterThanOrEqual(34);
    expect(turnedAt - stoppedAt).toBeLessThanOrEqual(37);
    expect(enemy.x).toBeLessThan(1000);
  });

  it("shoots a horizontal disc that hurts, unless crouching or shielded", () => {
    const make = () => {
      const game = fresh({
        enemies: [
          { id: "e1", x: 300, y: 319, cell: [3, 3], reg: [-2, 2, -2, 1], facing: -1 },
        ],
      });
      return game;
    };
    const hurt = make();
    stepUntil(hurt, input(), (g) => g.player.mode === "hurt", 200);
    expect(hurt.player.mode).toBe("hurt");
    stepUntil(hurt, input(), (g) => g.status === "lost", 60);
    expect(hurt.status).toBe("lost");

    const ducking = make();
    place(ducking, 0, 300, 1, "duck");
    stepN(ducking, input({ down: true }), 85);
    expect(ducking.player.mode).toBe("duck");
    expect(ducking.status).toBe("playing");

    const shielded = make();
    shielded.player.hasShield = true;
    const events = stepUntil(shielded, input(), (g) => !g.player.hasShield, 200);
    expect(events.some((e) => e.kind === "shieldBlock")).toBe(true);
    expect(shielded.status).toBe("playing");
    expect(shielded.player.mode).not.toBe("hurt");
  });

  it("contact with an enemy body is harmless", () => {
    const game = fresh({
      enemies: [
        { id: "e1", x: 10, y: 319, cell: [0, 3], reg: [-2, 2, -2, 1], facing: 1 },
      ],
    });
    const enemy = game.enemies[0] as NonNullable<(typeof game.enemies)[0]>;
    enemy.canShoot = false;
    enemy.lastShootFrame = game.frame;
    stepN(game, input(), 5);
    expect(game.status).toBe("playing");
    expect(game.player.mode).not.toBe("hurt");
  });
});

describe("switch, door, bonus, goal", () => {
  it("freezes the world while the camera visits the door, then opens it", () => {
    const game = fresh({
      doors: [
        { id: "door1", meca: "Meca1", x: 600, y: 210, w: 90, h: 90, cell: [6, 2], reg: [0, 1, 0, 1] },
      ],
      switches: [
        { id: "switch1", meca: "Meca1", x: 100, y: 240, w: 30, h: 80, cell: [1, 2], reg: [0, 1, 0, 1], rotation: 90 },
      ],
    });
    stepGame(game, input({ attack: true }));
    const events = stepUntil(game, input(), (g) => g.doors[0]?.state === "open", 400);
    expect(game.switches[0]?.activated).toBe(true);
    expect(events.some((e) => e.kind === "doorCamera")).toBe(true);
    expect(events.some((e) => e.kind === "doorOpening")).toBe(true);
    expect(events.some((e) => e.kind === "doorOpen")).toBe(true);
    expect(game.throws).toBe(1);
  });

  it("collects bonuses, previews aim, and wins on the goal", () => {
    const game = fresh({
      bonuses: [
        { id: "aim1", kind: "aim", x: 0, y: 300, cell: [0, 3], reg: [0, 1, -1, 0] },
      ],
    });
    stepN(game, input(), 3);
    expect(game.player.hasAim).toBe(true);
    stepN(game, input(), 20);
    const aim = game.discs.find((d) => d.kind === "aim");
    expect(aim).toBeDefined();
    expect(game.throws).toBe(0);
    // Throwing consumes the aim bonus.
    stepGame(game, input({ attack: true }));
    expect(game.player.hasAim).toBe(false);
    expect(game.throws).toBe(1);

    place(game, 880, 300, 1);
    stepUntil(game, input({ right: true }), (g) => g.status === "won", 60);
    expect(game.status).toBe("won");
    expect(game.stars).not.toBeNull();
  });
});
