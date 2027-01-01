import type { Cell, LevelData, Reg } from "./types.ts";

function mirrorCell(cell: Cell): Cell {
  return [-cell[0] - 1, cell[1]];
}

function mirrorReg(reg: Reg): Reg {
  return [-reg[1], -reg[0] + 1, reg[2], reg[3]];
}

/**
 * Reverse mode: mirror the whole layout left-right (x -> -x).
 * Start and goal stay start and goal; enemy facing flips; help is hidden.
 */
export function mirrorLevel(data: LevelData): LevelData {
  return {
    version: 1,
    level: data.level,
    initialView: { x: -data.initialView.x - 750, y: data.initialView.y },
    start: { x: -data.start.x, y: data.start.y, cell: mirrorCell(data.start.cell) },
    goals: data.goals.map((g) => ({
      ...g,
      x: -g.x,
      cell: mirrorCell(g.cell),
      reg: mirrorReg(g.reg),
    })),
    cameraBounds: {
      left: -data.cameraBounds.right,
      right: -data.cameraBounds.left,
      top: data.cameraBounds.top,
      bottom: data.cameraBounds.bottom,
    },
    solids: data.solids.map((s) => ({
      ...s,
      x: -(s.x + s.w),
      cell: mirrorCell(s.cell),
      reg: mirrorReg(s.reg),
    })),
    doors: data.doors.map((d) => ({
      ...d,
      x: -(d.x + d.w),
      cell: mirrorCell(d.cell),
      reg: mirrorReg(d.reg),
    })),
    switches: data.switches.map((s) => ({
      ...s,
      x: -(s.x + s.w),
      cell: mirrorCell(s.cell),
      reg: mirrorReg(s.reg),
      rotation: s.rotation === 180 ? 180 : -s.rotation,
    })),
    enemies: data.enemies.map((e) => ({
      ...e,
      x: -e.x,
      cell: mirrorCell(e.cell),
      reg: mirrorReg(e.reg),
      facing: e.facing === 1 ? (-1 as const) : (1 as const),
    })),
    bonuses: data.bonuses.map((b) => ({
      ...b,
      x: -b.x,
      cell: mirrorCell(b.cell),
      reg: mirrorReg(b.reg),
    })),
    helps: data.helps.map((h) => ({
      ...h,
      x: -h.x,
      cell: mirrorCell(h.cell),
      reg: mirrorReg(h.reg),
    })),
    decor: data.decor.map((d) => ({
      ...d,
      x: -d.x,
      cell: mirrorCell(d.cell),
      reg: mirrorReg(d.reg),
      matrix: [-d.matrix[0], d.matrix[1], -d.matrix[2], d.matrix[3]] as [
        number,
        number,
        number,
        number,
      ],
    })),
  };
}
