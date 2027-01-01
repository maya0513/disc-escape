import type { LevelData } from "./types.ts";

const CELL = 90;

/**
 * Mechanical connectivity check over layout cells.
 *
 * A cell is passable when no unbreakable block fills it. Glass and doors are
 * treated as passable because the disc and switches open them; platforms
 * occupy only part of a cell, so their cells are passable. Movement allows
 * walking, falling, and a two-cell rise (double jump reaches about 203px).
 * This checks that the layout connects start to goal and that every switch
 * and door can be approached; it does not prove a throw count.
 */
export function checkRoute(data: LevelData): {
  goalReachable: boolean;
  switchesReachable: boolean;
  doorsReachable: boolean;
  reachableCells: number;
} {
  const blocked = new Set<string>();
  for (const s of data.solids) {
    if (s.kind === "block") blocked.add(`${s.cell[0]},${s.cell[1]}`);
  }
  const passable = (i: number, j: number) => !blocked.has(`${i},${j}`);
  const start: [number, number] = [
    Math.floor(data.start.x / CELL),
    Math.floor((data.start.y - 40) / CELL),
  ];
  const seen = new Set<string>([`${start[0]},${start[1]}`]);
  const queue: [number, number][] = [start];
  const minI = Math.floor(data.cameraBounds.left / CELL) - 3;
  const maxI = Math.ceil(data.cameraBounds.right / CELL) + 3;
  const minJ = Math.floor(data.cameraBounds.top / CELL) - 3;
  const maxJ = Math.ceil(data.cameraBounds.bottom / CELL) + 3;
  while (queue.length > 0) {
    const [i, j] = queue.shift() as [number, number];
    const moves: [number, number][] = [
      [i - 1, j], [i + 1, j],
      [i, j + 1], [i - 1, j + 1], [i + 1, j + 1],
      [i, j - 1], [i - 1, j - 1], [i + 1, j - 1],
      [i, j - 2], [i - 1, j - 2], [i + 1, j - 2],
      [i - 2, j - 1], [i + 2, j - 1], [i - 2, j], [i + 2, j],
    ];
    for (const [ni, nj] of moves) {
      if (ni < minI || ni > maxI || nj < minJ || nj > maxJ) continue;
      const key = `${ni},${nj}`;
      if (seen.has(key) || !passable(ni, nj)) continue;
      // Rising two cells needs the cell above to be passable too.
      if (nj === j - 2 && !passable(i, j - 1)) continue;
      seen.add(key);
      queue.push([ni, nj]);
    }
  }
  const near = (cell: [number, number]) => {
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        if (seen.has(`${cell[0] + di},${cell[1] + dj}`)) return true;
      }
    }
    return false;
  };
  return {
    goalReachable: data.goals.some((g) => near(g.cell)),
    switchesReachable: data.switches.every((s) => near(s.cell)),
    doorsReachable: data.doors.every((d) => near(d.cell)),
    reachableCells: seen.size,
  };
}
