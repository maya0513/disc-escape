import { decodeSave, encodeSave, initialSave, type SaveData } from "./rules.ts";

/**
 * Save persistence. The stored form is exactly the `encodeSave` output from
 * rules.ts; anything unreadable (missing, truncated, hand-edited, from an
 * older version) falls back to a fresh save so the game always starts.
 */

export const SAVE_KEY = "disc-escape-save-v1";

export function loadSave(storage: Pick<Storage, "getItem"> | null): SaveData {
  try {
    const raw = storage?.getItem(SAVE_KEY);
    if (!raw) return initialSave();
    return decodeSave(JSON.parse(raw) as unknown);
  } catch {
    return initialSave();
  }
}

export function persistSave(
  storage: Pick<Storage, "setItem"> | null,
  save: SaveData,
): void {
  try {
    storage?.setItem(SAVE_KEY, JSON.stringify(encodeSave(save)));
  } catch {
    // Storage can be unavailable; progress then lasts for this session only.
  }
}
