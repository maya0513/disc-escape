import type { LevelData } from "./types.ts";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${path} must be a number`);
  return v;
}

function str(v: unknown, path: string): string {
  if (typeof v !== "string" || v.length === 0) throw new Error(`${path} must be a string`);
  return v;
}

function cell(v: unknown, path: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) throw new Error(`${path} must be a cell pair`);
  return [num(v[0], path), num(v[1], path)];
}

function reg(v: unknown, path: string): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4) throw new Error(`${path} must be a reg quadruple`);
  return [num(v[0], path), num(v[1], path), num(v[2], path), num(v[3], path)];
}

function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${path} must be an array`);
  return v;
}

const SOLID_KINDS = new Set([
  "block",
  "glass-block",
  "platform-top",
  "platform-bottom",
  "glass-platform-top",
  "glass-platform-bottom",
]);

/** Validate generated level JSON against the schema the engine relies on. */
export function validateLevel(raw: unknown): LevelData {
  if (!isRecord(raw)) throw new Error("level must be an object");
  if (raw.version !== 1) throw new Error("level version must be 1");
  const level = num(raw.level, "level");
  if (!Number.isInteger(level) || level < 1 || level > 15) {
    throw new Error("level must be an integer in 1..15");
  }
  if (!isRecord(raw.initialView)) throw new Error("initialView must be an object");
  if (!isRecord(raw.start)) throw new Error("start must be an object");
  if (!isRecord(raw.cameraBounds)) throw new Error("cameraBounds must be an object");
  const bounds = {
    left: num(raw.cameraBounds.left, "cameraBounds.left"),
    right: num(raw.cameraBounds.right, "cameraBounds.right"),
    top: num(raw.cameraBounds.top, "cameraBounds.top"),
    bottom: num(raw.cameraBounds.bottom, "cameraBounds.bottom"),
  };
  if (!(bounds.left < bounds.right && bounds.top < bounds.bottom)) {
    throw new Error("cameraBounds must be a non-empty rectangle");
  }

  const solids = arr(raw.solids, "solids").map((s, i) => {
    if (!isRecord(s)) throw new Error(`solids[${i}] must be an object`);
    const kind = str(s.kind, `solids[${i}].kind`);
    if (!SOLID_KINDS.has(kind)) throw new Error(`solids[${i}].kind is unknown: ${kind}`);
    const w = num(s.w, `solids[${i}].w`);
    const h = num(s.h, `solids[${i}].h`);
    if (w <= 0 || h <= 0) throw new Error(`solids[${i}] must have positive size`);
    if (typeof s.breakable !== "boolean") throw new Error(`solids[${i}].breakable`);
    return {
      id: str(s.id, `solids[${i}].id`),
      kind: kind as LevelData["solids"][number]["kind"],
      assetId: str(s.assetId, `solids[${i}].assetId`),
      x: num(s.x, `solids[${i}].x`),
      y: num(s.y, `solids[${i}].y`),
      w,
      h,
      cell: cell(s.cell, `solids[${i}].cell`),
      reg: reg(s.reg, `solids[${i}].reg`),
      breakable: s.breakable,
    };
  });

  const doors = arr(raw.doors, "doors").map((d, i) => {
    if (!isRecord(d)) throw new Error(`doors[${i}] must be an object`);
    return {
      id: str(d.id, `doors[${i}].id`),
      meca: str(d.meca, `doors[${i}].meca`),
      x: num(d.x, `doors[${i}].x`),
      y: num(d.y, `doors[${i}].y`),
      w: num(d.w, `doors[${i}].w`),
      h: num(d.h, `doors[${i}].h`),
      cell: cell(d.cell, `doors[${i}].cell`),
      reg: reg(d.reg, `doors[${i}].reg`),
    };
  });

  const switches = arr(raw.switches, "switches").map((s, i) => {
    if (!isRecord(s)) throw new Error(`switches[${i}] must be an object`);
    const rotation = num(s.rotation, `switches[${i}].rotation`);
    if (![0, 90, -90, 180].includes(rotation)) {
      throw new Error(`switches[${i}].rotation must be 0, 90, -90, or 180`);
    }
    return {
      id: str(s.id, `switches[${i}].id`),
      meca: str(s.meca, `switches[${i}].meca`),
      x: num(s.x, `switches[${i}].x`),
      y: num(s.y, `switches[${i}].y`),
      w: num(s.w, `switches[${i}].w`),
      h: num(s.h, `switches[${i}].h`),
      cell: cell(s.cell, `switches[${i}].cell`),
      reg: reg(s.reg, `switches[${i}].reg`),
      rotation,
    };
  });

  // Every switch key pairs with exactly one door and vice versa.
  const doorKeys = doors.map((d) => d.meca).sort();
  const switchKeys = switches.map((s) => s.meca).sort();
  if (JSON.stringify(doorKeys) !== JSON.stringify(switchKeys)) {
    throw new Error("switch and door meca keys do not pair up");
  }

  const enemies = arr(raw.enemies, "enemies").map((e, i) => {
    if (!isRecord(e)) throw new Error(`enemies[${i}] must be an object`);
    const facing = num(e.facing, `enemies[${i}].facing`);
    if (facing !== 1 && facing !== -1) throw new Error(`enemies[${i}].facing must be 1 or -1`);
    return {
      id: str(e.id, `enemies[${i}].id`),
      x: num(e.x, `enemies[${i}].x`),
      y: num(e.y, `enemies[${i}].y`),
      cell: cell(e.cell, `enemies[${i}].cell`),
      reg: reg(e.reg, `enemies[${i}].reg`),
      facing: facing as 1 | -1,
    };
  });

  const bonuses = arr(raw.bonuses, "bonuses").map((b, i) => {
    if (!isRecord(b)) throw new Error(`bonuses[${i}] must be an object`);
    const kind = str(b.kind, `bonuses[${i}].kind`);
    if (kind !== "aim" && kind !== "shield") throw new Error(`bonuses[${i}].kind`);
    return {
      id: str(b.id, `bonuses[${i}].id`),
      kind: kind as "aim" | "shield",
      x: num(b.x, `bonuses[${i}].x`),
      y: num(b.y, `bonuses[${i}].y`),
      cell: cell(b.cell, `bonuses[${i}].cell`),
      reg: reg(b.reg, `bonuses[${i}].reg`),
    };
  });

  const goals = arr(raw.goals, "goals").map((g, i) => {
    if (!isRecord(g)) throw new Error(`goals[${i}] must be an object`);
    return {
      id: str(g.id, `goals[${i}].id`),
      x: num(g.x, `goals[${i}].x`),
      y: num(g.y, `goals[${i}].y`),
      cell: cell(g.cell, `goals[${i}].cell`),
      reg: reg(g.reg, `goals[${i}].reg`),
    };
  });
  if (goals.length === 0) throw new Error("level must have at least one goal");

  const helps = arr(raw.helps, "helps").map((h, i) => {
    if (!isRecord(h)) throw new Error(`helps[${i}] must be an object`);
    return {
      id: str(h.id, `helps[${i}].id`),
      assetId: str(h.assetId, `helps[${i}].assetId`),
      x: num(h.x, `helps[${i}].x`),
      y: num(h.y, `helps[${i}].y`),
      cell: cell(h.cell, `helps[${i}].cell`),
      reg: reg(h.reg, `helps[${i}].reg`),
      depth: num(h.depth, `helps[${i}].depth`),
    };
  });

  const decor = arr(raw.decor, "decor").map((d, i) => {
    if (!isRecord(d)) throw new Error(`decor[${i}] must be an object`);
    const layer = str(d.layer, `decor[${i}].layer`);
    if (layer !== "cells" && layer !== "bg1" && layer !== "bg2") {
      throw new Error(`decor[${i}].layer`);
    }
    if (!Array.isArray(d.matrix) || d.matrix.length !== 4) {
      throw new Error(`decor[${i}].matrix`);
    }
    return {
      id: str(d.id, `decor[${i}].id`),
      assetId: str(d.assetId, `decor[${i}].assetId`),
      layer: layer as "cells" | "bg1" | "bg2",
      x: num(d.x, `decor[${i}].x`),
      y: num(d.y, `decor[${i}].y`),
      cell: cell(d.cell, `decor[${i}].cell`),
      reg: reg(d.reg, `decor[${i}].reg`),
      depth: num(d.depth, `decor[${i}].depth`),
      matrix: [
        num(d.matrix[0], `decor[${i}].matrix`),
        num(d.matrix[1], `decor[${i}].matrix`),
        num(d.matrix[2], `decor[${i}].matrix`),
        num(d.matrix[3], `decor[${i}].matrix`),
      ] as [number, number, number, number],
    };
  });

  const ids = [
    ...solids.map((s) => s.id),
    ...doors.map((d) => d.id),
    ...switches.map((s) => s.id),
    ...enemies.map((e) => e.id),
    ...bonuses.map((b) => b.id),
    ...goals.map((g) => g.id),
  ];
  if (new Set(ids).size !== ids.length) throw new Error("duplicate entity id");

  return {
    version: 1,
    level,
    initialView: {
      x: num(raw.initialView.x, "initialView.x"),
      y: num(raw.initialView.y, "initialView.y"),
    },
    start: {
      x: num(raw.start.x, "start.x"),
      y: num(raw.start.y, "start.y"),
      cell: cell(raw.start.cell, "start.cell"),
    },
    goals,
    cameraBounds: bounds,
    solids,
    doors,
    switches,
    enemies,
    bonuses,
    helps,
    decor,
  };
}
