#!/usr/bin/env node
// Convert the original layout XML into level JSON under lib/level-data/.
// The XML is not in this repository; the script expects it at
// ../work/level_design/ relative to the repository root.
// Regenerable: `pnpm convert-levels`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "..", "work", "level_design");
const outDir = join(here, "..", "lib", "level-data");

const CELL = 90;

// Fixed hit bounds (origin-relative) per assetId.
const SOLID_BOUNDS = {
  block1: { kind: "block", rect: [-1, 0, 92, 91], breakable: false },
  block1_verre: { kind: "glass-block", rect: [-1, 0, 92, 91], breakable: true },
  plateforme_haut: { kind: "platform-top", rect: [-1, 0, 92, 41], breakable: false },
  plateforme_bas: { kind: "platform-bottom", rect: [-1, 50, 92, 41], breakable: false },
  plateforme_verre_haut: {
    kind: "glass-platform-top",
    rect: [-1, 0, 92, 41],
    breakable: true,
  },
  plateforme_verre_bas: {
    kind: "glass-platform-bottom",
    rect: [-1, 50, 92, 41],
    breakable: true,
  },
};

const DECO_IDS = new Set(
  [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
   27, 28, 29, 30, 31, 32, 33, 35, 36, 40, 41, 43, 44, 48, 50, 51, 52, 53, 54, 60, 61, 70, 71]
    .map((n) => `_Deco_${n}`),
);
const REFLET_IDS = new Set(Array.from({ length: 12 }, (_, i) => `_Reflet_${i + 1}`));
const BG_IDS = new Set([
  ...Array.from({ length: 10 }, (_, i) => `_BG1_${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `_BG2_${i + 1}`),
  ...Array.from({ length: 15 }, (_, i) => `_BG3_${i + 1}`),
  ...Array.from({ length: 8 }, (_, i) => `_BG4_${i + 1}`),
  "_BG_file2_plan2",
  "_BG_file3_plan5",
]);
const HELP_IDS = new Set(Array.from({ length: 14 }, (_, i) => `Help${i + 1}`));

// Residual cells left outside the play area in the source layouts: a row of
// sample pieces above levels 13 and 15 and a stray column in level 15.
// They sit outside the camera bounds and are excluded by this explicit list.
const EXCLUDED_CELLS = [
  // Level 13, sample row at j=-7.
  [13, "instance48312"], [13, "instance48314"], [13, "instance48316"],
  [13, "instance48318"], [13, "instance48320"], [13, "instance48322"],
  [13, "instance48326"],
  // Level 15, sample row at j=-4/-6.
  [15, "instance53127"], [15, "instance53129"], [15, "instance53131"],
  [15, "instance53133"], [15, "instance53135"], [15, "instance53137"],
  [15, "instance53139"], [15, "instance53141"], [15, "instance53143"],
  // Level 15, stray column at i=-7.
  [15, "instance54701"], [15, "instance54703"], [15, "instance54705"],
  [15, "instance54707"], [15, "instance54709"], [15, "instance54711"],
  [15, "instance54713"], [15, "instance54715"],
];
const excluded = new Set(EXCLUDED_CELLS.map(([level, id]) => `${level}:${id}`));
const excludedFound = new Set();

// A block1 cell in level 14 carries a door meca id with no matching switch.
// It is a plain wall; only its meca registration is dropped.
const MECA_EXCLUDED = new Set(["14:Door1_SI_Meca1_SI_"]);

function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  if (!m) throw new Error(`missing <${tag}> in cell block`);
  return m[1];
}

function parseLevel(xml, level) {
  const sections = {};
  for (const name of ["cells", "bg1", "bg2"]) {
    const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
    sections[name] = m ? m[1] : "";
  }
  const viewMatch = sections.cells.match(
    /<initialView>\s*<x>([^<]*)<\/x>\s*<y>([^<]*)<\/y>\s*<\/initialView>/,
  );
  if (!viewMatch) throw new Error(`level ${level}: missing initialView`);
  const initialView = { x: Number(viewMatch[1]), y: Number(viewMatch[2]) };

  const cells = [];
  for (const layer of ["cells", "bg1", "bg2"]) {
    const re = /<cell id="([^"]+)" i="(-?\d+)" j="(-?\d+)">([\s\S]*?)<\/cell>/g;
    let m;
    while ((m = re.exec(sections[layer])) !== null) {
      const [, id, i, j, body] = m;
      const rectBody = body.match(/<rect>([\s\S]*?)<\/rect>/)[1];
      cells.push({
        layer,
        id,
        i: Number(i),
        j: Number(j),
        assetId: tagText(body, "assetId"),
        depth: Number(tagText(body, "depth")),
        reg: ["imin", "imax", "jmin", "jmax"].map((k) => Number(tagText(rectBody, k))),
        dx: Number(tagText(body, "dx")),
        dy: Number(tagText(body, "dy")),
        matrix: ["a", "b", "c", "d"].map((k) => Number(tagText(body, k))),
      });
    }
  }
  return { initialView, cells };
}

function mecaKey(id) {
  const m = id.match(/_SI_(Meca\d+)_SI_/);
  return m ? m[1] : null;
}

function modeValue(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = null;
  for (const [v, n] of counts) {
    if (best === null || n > best[1] || (n === best[1] && v < best[0])) best = [v, n];
  }
  return best[0];
}

function switchRect(cell, x, y) {
  const [a, b, c, d] = cell.matrix.map((v) => Math.round(v));
  const rotation =
    a === 1 && d === 1 ? 0
    : b === 1 && c === -1 ? 90
    : b === -1 && c === 1 ? -90
    : a === -1 && d === -1 ? 180
    : null;
  if (rotation === null) {
    throw new Error(`switch ${cell.id}: unexpected matrix ${cell.matrix}`);
  }
  const corners = [[8, 0], [88, 0], [8, 30], [88, 30]].map(([lx, ly]) => [
    x + a * lx + c * ly,
    y + b * lx + d * ly,
  ]);
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return {
    rotation,
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  };
}

function convert(level) {
  const xml = readFileSync(join(srcDir, `level_design_level_${level}.xml`), "utf8");
  const { initialView, cells } = parseLevel(xml, level);

  const data = {
    version: 1,
    level,
    initialView,
    start: null,
    goals: [],
    cameraBounds: null,
    solids: [],
    doors: [],
    switches: [],
    enemies: [],
    bonuses: [],
    helps: [],
    decor: [],
  };
  const camera = { CameraL: [], CameraR: [], CameraT: [], CameraB: [] };
  const seenCameraCells = new Set();

  for (const cell of cells) {
    const key = `${level}:${cell.id}`;
    if (excluded.has(key)) {
      excludedFound.add(key);
      continue;
    }
    const x = cell.i * CELL + cell.dx;
    const y = cell.j * CELL + cell.dy;
    const base = { id: cell.id, cell: [cell.i, cell.j], reg: cell.reg };
    const asset = cell.assetId;

    if (asset in SOLID_BOUNDS) {
      const { kind, rect, breakable } = SOLID_BOUNDS[asset];
      data.solids.push({
        ...base,
        kind,
        assetId: asset,
        x: x + rect[0],
        y: y + rect[1],
        w: rect[2],
        h: rect[3],
        breakable,
      });
    } else if (asset === "Door") {
      const meca = mecaKey(cell.id);
      if (!meca) throw new Error(`level ${level}: door ${cell.id} has no meca key`);
      data.doors.push({ ...base, meca, x, y, w: 90, h: 90 });
    } else if (asset === "_Switch") {
      const meca = mecaKey(cell.id);
      if (!meca) throw new Error(`level ${level}: switch ${cell.id} has no meca key`);
      data.switches.push({ ...base, meca, ...switchRect(cell, x, y) });
    } else if (asset === "EnnemyPatrol") {
      data.enemies.push({ ...base, x, y, facing: cell.matrix[0] >= 0 ? 1 : -1 });
    } else if (asset === "Heros") {
      if (data.start) throw new Error(`level ${level}: multiple Heros cells`);
      data.start = { x, y, cell: [cell.i, cell.j] };
    } else if (asset === "WinArea") {
      data.goals.push({ ...base, x, y });
    } else if (asset === "_AimBonus" || asset === "_ShieldBonus") {
      data.bonuses.push({
        ...base,
        kind: asset === "_AimBonus" ? "aim" : "shield",
        x,
        y,
      });
    } else if (HELP_IDS.has(asset)) {
      data.helps.push({ ...base, assetId: asset, x, y, depth: cell.depth });
    } else if (asset in camera) {
      // Level 15 holds one exact duplicate CameraL cell; register it once.
      const dupKey = `${asset}:${cell.i},${cell.j},${cell.dx},${cell.dy}`;
      if (seenCameraCells.has(dupKey)) continue;
      seenCameraCells.add(dupKey);
      camera[asset].push(asset === "CameraL" || asset === "CameraR" ? x : y);
    } else if (DECO_IDS.has(asset) || REFLET_IDS.has(asset) || BG_IDS.has(asset)) {
      data.decor.push({
        ...base,
        assetId: asset,
        layer: cell.layer,
        x,
        y,
        depth: cell.depth,
        matrix: cell.matrix,
      });
    } else {
      throw new Error(`level ${level}: unknown assetId ${asset} (${cell.id})`);
    }
    if (MECA_EXCLUDED.has(key) && asset !== "block1") {
      throw new Error(`level ${level}: meca-excluded cell ${cell.id} is not block1`);
    }
  }

  if (!data.start) throw new Error(`level ${level}: no Heros cell`);
  if (data.goals.length === 0) throw new Error(`level ${level}: no WinArea cell`);
  for (const [name, values] of Object.entries(camera)) {
    if (values.length === 0) throw new Error(`level ${level}: no ${name} cells`);
  }
  data.cameraBounds = {
    left: modeValue(camera.CameraL),
    right: modeValue(camera.CameraR),
    top: modeValue(camera.CameraT),
    bottom: modeValue(camera.CameraB),
  };

  const doorKeys = data.doors.map((d) => d.meca).sort();
  const switchKeys = data.switches.map((s) => s.meca).sort();
  if (JSON.stringify(doorKeys) !== JSON.stringify(switchKeys)) {
    throw new Error(
      `level ${level}: switch/door keys differ (${switchKeys} vs ${doorKeys})`,
    );
  }
  return data;
}

mkdirSync(outDir, { recursive: true });
for (let level = 1; level <= 15; level++) {
  const data = convert(level);
  const name = `level-${String(level).padStart(2, "0")}.json`;
  writeFileSync(join(outDir, name), `${JSON.stringify(data, null, 1)}\n`);
  console.log(
    `${name}: solids=${data.solids.length} doors=${data.doors.length} ` +
      `switches=${data.switches.length} enemies=${data.enemies.length} ` +
      `bonuses=${data.bonuses.length} goals=${data.goals.length} decor=${data.decor.length}`,
  );
}
const missing = [...excluded].filter((k) => !excludedFound.has(k));
if (missing.length > 0) throw new Error(`excluded cells not found: ${missing.join(", ")}`);
console.log(`excluded ${excludedFound.size} residual cells`);
