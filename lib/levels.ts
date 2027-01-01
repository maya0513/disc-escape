import type { LevelData } from "./types.ts";
import { validateLevel } from "./validate.ts";

const loaders: Record<number, () => Promise<unknown>> = {
  1: () => import("./level-data/level-01.json"),
  2: () => import("./level-data/level-02.json"),
  3: () => import("./level-data/level-03.json"),
  4: () => import("./level-data/level-04.json"),
  5: () => import("./level-data/level-05.json"),
  6: () => import("./level-data/level-06.json"),
  7: () => import("./level-data/level-07.json"),
  8: () => import("./level-data/level-08.json"),
  9: () => import("./level-data/level-09.json"),
  10: () => import("./level-data/level-10.json"),
  11: () => import("./level-data/level-11.json"),
  12: () => import("./level-data/level-12.json"),
  13: () => import("./level-data/level-13.json"),
  14: () => import("./level-data/level-14.json"),
  15: () => import("./level-data/level-15.json"),
};

/** Load and validate a base level (1-15). Reverse mode mirrors it in the engine. */
export async function loadLevel(level: number): Promise<LevelData> {
  const loader = loaders[level];
  if (!loader) throw new Error(`level out of range: ${level}`);
  const mod = (await loader()) as { default?: unknown };
  return validateLevel(mod.default ?? mod);
}
