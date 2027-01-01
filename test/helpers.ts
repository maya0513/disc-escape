import { readFileSync } from "node:fs";
import { snapCamera } from "../lib/camera.ts";
import { stepGame, type GameEvent, type GameState } from "../lib/engine.ts";
import type { Input, LevelData } from "../lib/types.ts";
import { validateLevel } from "../lib/validate.ts";

export function loadBase(level: number): LevelData {
  const name = `level-${String(level).padStart(2, "0")}.json`;
  const raw = JSON.parse(
    readFileSync(new URL(`../lib/level-data/${name}`, import.meta.url), "utf8"),
  ) as unknown;
  return validateLevel(raw);
}

export function input(partial: Partial<Input> = {}): Input {
  return { left: false, right: false, up: false, down: false, attack: false, ...partial };
}

export function stepN(
  state: GameState,
  inp: Input,
  frames: number,
): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < frames; i++) events.push(...stepGame(state, inp));
  return events;
}

export function stepUntil(
  state: GameState,
  inp: Input,
  done: (state: GameState) => boolean,
  maxFrames = 600,
): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < maxFrames && !done(state); i++) {
    events.push(...stepGame(state, inp));
  }
  return events;
}

/** Place the player standing on a floor top, with the camera snapped. */
export function place(
  state: GameState,
  x: number,
  floorTop: number,
  facing: 1 | -1,
  mode: "run" | "duck" = "run",
): void {
  const p = state.player;
  p.x = x;
  p.y = floorTop + 2;
  p.vx = 0;
  p.vy = 0;
  p.facing = facing;
  p.mode = mode;
  p.modeFrame = 0;
  p.grounded = true;
  p.usedDoubleJump = false;
  p.pfTimer = 0;
  p.slideEndTimer = 0;
  state.prevInput = input();
  state.camera = snapCamera(state.data.cameraBounds, p, facing);
}

/** Minimal synthetic level: one long floor with its top at y=300. */
export function syntheticLevel(overrides: Partial<LevelData> = {}): LevelData {
  const base: LevelData = {
    version: 1,
    level: 1,
    initialView: { x: 0, y: 0 },
    start: { x: 0, y: 300, cell: [0, 3] },
    goals: [{ id: "goal", x: 900, y: 210, cell: [10, 2], reg: [0, 1, 0, 1] }],
    cameraBounds: { left: -1500, right: 1500, top: -750, bottom: 750 },
    solids: [
      {
        id: "floor",
        kind: "block",
        assetId: "block1",
        x: -1000,
        y: 300,
        w: 2000,
        h: 91,
        cell: [-11, 3],
        reg: [0, 22, 0, 1],
        breakable: false,
      },
    ],
    doors: [],
    switches: [],
    enemies: [],
    bonuses: [],
    helps: [],
    decor: [],
  };
  return { ...base, ...overrides };
}
