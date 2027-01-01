/** Throw limits for a PERFECT (3 stars), internal levels 1-30. */
export const PERFECT_LIMITS: readonly number[] = [
  1, 7, 5, 5, 5, 6, 9, 9, 7, 8, 6, 5, 3, 7, 11,
  0, 5, 2, 4, 3, 3, 4, 5, 4, 8, 4, 2, 2, 2, 9,
];

export function perfectLimit(internalLevel: number): number {
  const limit = PERFECT_LIMITS[internalLevel - 1];
  if (limit === undefined) throw new Error(`internal level out of range: ${internalLevel}`);
  return limit;
}

/** Stars for clearing with `throws` throws against PERFECT limit `limit`. */
export function starsFor(throws: number, limit: number): number {
  if (throws <= limit) return 3;
  if (limit === 0) return Math.max(0, 3 - throws);
  const h = Math.floor(limit / 2);
  if (throws <= limit + h) return 2;
  if (throws <= limit + 2 * h) return 1;
  return 0;
}

export type LevelState = "lock" | "unlock" | "win";

export interface SaveEntry {
  state: LevelState;
  stars: number;
  played: boolean;
}

export interface SaveData {
  v: "0.3";
  entries: SaveEntry[];
}

export function initialSave(): SaveData {
  return {
    v: "0.3",
    entries: Array.from({ length: 30 }, (_, i) => ({
      state: i === 0 ? ("unlock" as const) : ("lock" as const),
      stars: 0,
      played: false,
    })),
  };
}

const STATE_TO_CHAR: Record<LevelState, string> = { lock: "l", unlock: "u", win: "w" };
const CHAR_TO_STATE: Record<string, LevelState> = { l: "lock", u: "unlock", w: "win" };

export function encodeSave(save: SaveData): { v: string; l: string } {
  validateSave(save);
  const l = save.entries
    .map((e) => `${STATE_TO_CHAR[e.state]}${e.stars}${e.played ? "1" : "0"}`)
    .join("");
  return { v: save.v, l };
}

export function decodeSave(raw: unknown): SaveData {
  if (typeof raw !== "object" || raw === null) throw new Error("save is not an object");
  const { v, l } = raw as { v?: unknown; l?: unknown };
  if (v !== "0.3") throw new Error(`unsupported save version: ${String(v)}`);
  if (typeof l !== "string" || l.length !== 90) {
    throw new Error("save level string must be 90 characters");
  }
  const entries: SaveEntry[] = [];
  for (let i = 0; i < 30; i++) {
    const state = CHAR_TO_STATE[l[i * 3] ?? ""];
    const stars = Number(l[i * 3 + 1]);
    const playedChar = l[i * 3 + 2];
    if (state === undefined) throw new Error(`bad state char at level ${i + 1}`);
    if (!Number.isInteger(stars) || stars < 0 || stars > 3) {
      throw new Error(`bad stars at level ${i + 1}`);
    }
    if (playedChar !== "0" && playedChar !== "1") {
      throw new Error(`bad played flag at level ${i + 1}`);
    }
    entries.push({ state, stars, played: playedChar === "1" });
  }
  const save: SaveData = { v: "0.3", entries };
  validateSave(save);
  return save;
}

export function validateSave(save: SaveData): void {
  if (save.v !== "0.3") throw new Error(`unsupported save version: ${String(save.v)}`);
  if (!Array.isArray(save.entries) || save.entries.length !== 30) {
    throw new Error("save must hold 30 level entries");
  }
  for (const [i, e] of save.entries.entries()) {
    if (e.state !== "lock" && e.state !== "unlock" && e.state !== "win") {
      throw new Error(`bad state at level ${i + 1}`);
    }
    if (!Number.isInteger(e.stars) || e.stars < 0 || e.stars > 3) {
      throw new Error(`bad stars at level ${i + 1}`);
    }
    if (typeof e.played !== "boolean") throw new Error(`bad played flag at level ${i + 1}`);
    if (e.state === "lock" && e.stars > 0) throw new Error(`locked level ${i + 1} has stars`);
  }
}

function entryAt(save: SaveData, internalLevel: number): SaveEntry {
  const entry = save.entries[internalLevel - 1];
  if (entry === undefined) throw new Error(`internal level out of range: ${internalLevel}`);
  return entry;
}

export function canPlay(save: SaveData, internalLevel: number): boolean {
  return entryAt(save, internalLevel).state !== "lock";
}

/** The reverse-mode button is enabled once normal level 15 is won. */
export function isReverseUnlocked(save: SaveData): boolean {
  return entryAt(save, 15).state === "win";
}

/**
 * Record a clear. Returns a new save: the level becomes win, the next
 * internal level (up to 30) unlocks, and stars keep the best result.
 */
export function applyWin(save: SaveData, internalLevel: number, throws: number): SaveData {
  validateSave(save);
  const stars = starsFor(throws, perfectLimit(internalLevel));
  const entries = save.entries.map((e) => ({ ...e }));
  const entry = entries[internalLevel - 1];
  if (entry === undefined) throw new Error(`internal level out of range: ${internalLevel}`);
  entry.state = "win";
  entry.played = true;
  entry.stars = Math.max(entry.stars, stars);
  const next = entries[internalLevel];
  if (next !== undefined && next.state === "lock") next.state = "unlock";
  return { v: "0.3", entries };
}

export function markPlayed(save: SaveData, internalLevel: number): SaveData {
  const entries = save.entries.map((e) => ({ ...e }));
  const entry = entries[internalLevel - 1];
  if (entry === undefined) throw new Error(`internal level out of range: ${internalLevel}`);
  entry.played = true;
  return { v: "0.3", entries };
}

export function isFullNormalPerfect(save: SaveData): boolean {
  return save.entries.slice(0, 15).every((e) => e.stars === 3);
}

export function isFullReversePerfect(save: SaveData): boolean {
  return save.entries.slice(15, 30).every((e) => e.stars === 3);
}

export function isFullPerfect(save: SaveData): boolean {
  return isFullNormalPerfect(save) && isFullReversePerfect(save);
}
