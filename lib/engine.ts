import {
  snapCamera,
  updateCamera,
  updateMecaCamera,
  VIEW_H,
  VIEW_W,
  type CameraState,
} from "./camera.ts";
import { mirrorLevel } from "./mirror.ts";
import { perfectLimit, starsFor } from "./rules.ts";
import type {
  BonusSpawn,
  Door,
  EnemySpawn,
  GoalSpawn,
  Input,
  LevelData,
  Rect,
  Solid,
  Switch,
} from "./types.ts";

export const FPS = 30;
export const CELL = 90;

export type PlayerMode =
  | "run"
  | "duck"
  | "slide"
  | "jump"
  | "fall"
  | "recept"
  | "slash"
  | "hurt"
  | "win"
  | "dead";

export type AnimName =
  | "wait"
  | "walk"
  | "flip"
  | "duck"
  | "slide"
  | "jump"
  | "doubleJump"
  | "fall"
  | "recept"
  | "shoot"
  | "shootJump"
  | "slideShoot"
  | "duckShoot"
  | "slash"
  | "hurt"
  | "win"
  | "aim";

export interface PlayerState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  mode: PlayerMode;
  modeFrame: number;
  anim: AnimName;
  animFrame: number;
  grounded: boolean;
  canShoot: boolean;
  hasAim: boolean;
  hasShield: boolean;
  shieldVisualTimer: number;
  usedDoubleJump: boolean;
  pfTimer: number;
  shootAnimTimer: number;
  shootAnim: AnimName | null;
  slideEndTimer: number;
  slashTarget: { kind: "enemy" | "switch" | "glass"; id: string } | null;
  jumpFirstFrame: boolean;
  doubleJumpFirstFrame: boolean;
}

export type EnemyMode =
  | "normal"
  | "beginShoot"
  | "shoot"
  | "beginSlash"
  | "slash"
  | "fall"
  | "recept"
  | "explode"
  | "destroyed";

export interface EnemyState extends EnemySpawn {
  vx: number;
  vy: number;
  mode: EnemyMode;
  modeFrame: number;
  active: boolean;
  canShoot: boolean;
  lastShootFrame: number;
  lastSwapFrame: number;
  waiting: boolean;
  fallTimer: number;
  shootFired: boolean;
  slashDone: boolean;
  anim: string;
}

export interface DiscState {
  id: string;
  kind: "player" | "enemy" | "aim";
  ownerId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  maxRebound: number;
  reboundFrames: number;
  phase: "begin" | "run" | "return" | "stopped";
  age: number;
  returnAge: number;
  createdFrame: number;
  trail: { x: number; y: number }[];
}

export interface SolidState extends Solid {
  broken: boolean;
  breakTimer: number;
}

export interface DoorState extends Door {
  state: "closed" | "camera" | "opening" | "open";
  timer: number;
}

export interface SwitchState extends Switch {
  activated: boolean;
  timer: number;
}

export interface BonusState extends BonusSpawn {
  taken: boolean;
}

export type GameEventKind =
  | "jump"
  | "doubleJump"
  | "land"
  | "throw"
  | "slash"
  | "discBounce"
  | "discReturn"
  | "discCatch"
  | "enemyDie"
  | "enemyShoot"
  | "enemySlash"
  | "switchActivate"
  | "doorCamera"
  | "doorOpening"
  | "doorOpen"
  | "glassBreak"
  | "bonusAim"
  | "bonusShield"
  | "shieldBlock"
  | "playerHurt"
  | "playerDie"
  | "goal"
  | "aimSpawn";

export interface GameEvent {
  kind: GameEventKind;
  frame: number;
  x: number;
  y: number;
  id?: string;
  /** Which disc produced a disc event, so presentation can stay quiet
   *  for the aim-preview disc. Does not affect simulation. */
  discKind?: DiscState["kind"];
}

export interface GameState {
  data: LevelData;
  internalLevel: number;
  reverse: boolean;
  frame: number;
  status: "playing" | "won" | "lost";
  player: PlayerState;
  enemies: EnemyState[];
  solids: SolidState[];
  doors: DoorState[];
  switches: SwitchState[];
  bonuses: BonusState[];
  goals: GoalSpawn[];
  discs: DiscState[];
  camera: CameraState;
  throws: number;
  perfectLimit: number;
  stars: number | null;
  meca: { doorId: string; phase: "camera" | "opening" } | null;
  mecaQueue: string[];
  prevInput: Input;
  nextDiscId: number;
}

export interface CreateOptions {
  carryAim?: boolean;
  carryShield?: boolean;
}

const NO_INPUT: Input = { left: false, right: false, up: false, down: false, attack: false };

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pointInRect(px: number, py: number, r: Rect): boolean {
  return px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function createGame(
  baseData: LevelData,
  internalLevel: number,
  options: CreateOptions = {},
): GameState {
  if (!Number.isInteger(internalLevel) || internalLevel < 1 || internalLevel > 30) {
    throw new Error(`internal level out of range: ${internalLevel}`);
  }
  const reverse = internalLevel > 15;
  const baseLevel = reverse ? internalLevel - 15 : internalLevel;
  if (baseData.level !== baseLevel) {
    throw new Error(`level data ${baseData.level} does not match internal level ${internalLevel}`);
  }
  const data = reverse ? mirrorLevel(baseData) : baseData;
  const facing: 1 | -1 = reverse ? -1 : 1;
  const player: PlayerState = {
    x: data.start.x,
    y: data.start.y,
    vx: 0,
    vy: 0,
    facing,
    mode: "run",
    modeFrame: 0,
    anim: "wait",
    animFrame: 0,
    grounded: true,
    canShoot: true,
    hasAim: options.carryAim ?? false,
    hasShield: options.carryShield ?? false,
    shieldVisualTimer: 0,
    usedDoubleJump: false,
    pfTimer: 0,
    shootAnimTimer: 0,
    shootAnim: null,
    slideEndTimer: 0,
    slashTarget: null,
    jumpFirstFrame: false,
    doubleJumpFirstFrame: false,
  };
  const state: GameState = {
    data,
    internalLevel,
    reverse,
    frame: 0,
    status: "playing",
    player,
    enemies: data.enemies.map((e) => ({
      ...e,
      vx: 0,
      vy: 0,
      mode: "normal" as const,
      modeFrame: 0,
      active: false,
      canShoot: true,
      lastShootFrame: 0,
      lastSwapFrame: 0,
      waiting: false,
      fallTimer: 0,
      shootFired: false,
      slashDone: false,
      anim: "wait",
    })),
    solids: data.solids.map((s) => ({ ...s, broken: false, breakTimer: 0 })),
    doors: data.doors.map((d) => ({ ...d, state: "closed" as const, timer: 0 })),
    switches: data.switches.map((s) => ({ ...s, activated: false, timer: 0 })),
    bonuses: data.bonuses.map((b) => ({ ...b, taken: false })),
    goals: data.goals,
    discs: [],
    camera: snapCamera(data.cameraBounds, player, facing),
    throws: 0,
    perfectLimit: perfectLimit(internalLevel),
    stars: null,
    meca: null,
    mecaQueue: [],
    prevInput: { ...NO_INPUT },
    nextDiscId: 1,
  };
  settleOnGround(state, player, 2);
  for (const enemy of state.enemies) settleOnGround(state, enemy, 19);
  state.camera = snapCamera(data.cameraBounds, player, facing);
  return state;
}

/** Fresh attempt at the same level; carried bonuses are cleared. */
export function resetGame(state: GameState, baseData: LevelData): GameState {
  return createGame(baseData, state.internalLevel);
}

function solidRects(state: GameState): Rect[] {
  const rects: Rect[] = [];
  for (const s of state.solids) if (!s.broken) rects.push(s);
  for (const d of state.doors) if (d.state !== "open") rects.push(d);
  return rects;
}

function settleOnGround(
  state: GameState,
  body: { x: number; y: number },
  footOffset: number,
): void {
  let best: number | null = null;
  for (const r of solidRects(state)) {
    if (body.x < r.x || body.x > r.x + r.w) continue;
    const top = r.y;
    if (top >= body.y - footOffset - 2 && top <= body.y - footOffset + 12) {
      if (best === null || top < best) best = top;
    }
  }
  if (best !== null) body.y = best + footOffset;
}

function groundBelow(state: GameState, x: number, y: number, footOffset: number): boolean {
  const py = y - footOffset + 1;
  for (const r of solidRects(state)) {
    if (x >= r.x && x <= r.x + r.w && py > r.y && py <= r.y + r.h) return true;
  }
  return false;
}

function pointSolid(state: GameState, px: number, py: number): boolean {
  for (const r of solidRects(state)) if (pointInRect(px, py, r)) return true;
  return false;
}

interface BodyPoints {
  head: [number, number];
  foot: [number, number];
  right: [number, number][];
  left: [number, number][];
}

const PLAYER_POINTS: BodyPoints = {
  head: [0, -74.45],
  foot: [0, -2],
  right: [[20, -10], [19.5, -37.05]],
  left: [[-15, -10], [-15.5, -37.05]],
};

const ENEMY_POINTS: BodyPoints = {
  head: [0, -92.5],
  foot: [0, -19],
  right: [[14, -33]],
  left: [[-14, -33]],
};

/**
 * Push a body out of solid rectangles through its named points, in the
 * original order: right, left, head, foot. Returns what was hit.
 *
 * Each point is resolved against the rectangles containing it at the start
 * of that point's pass, exiting through the nearest edge. Applying every
 * containing rectangle in list order instead let the push cascade: landing
 * flush against a step put a side point inside the floor, the floor pushed
 * the body sideways into the next block, and so on across the row.
 */
function resolveBody(
  state: GameState,
  body: { x: number; y: number; vx: number; vy: number },
  points: BodyPoints,
): { head: boolean; foot: boolean; right: boolean; left: boolean } {
  const hit = { head: false, foot: false, right: false, left: false };
  const rects = solidRects(state);
  for (let iter = 0; iter < 8; iter++) {
    let moved = false;
    for (const [ox, oy] of points.right) {
      const px = body.x + ox;
      const py = body.y + oy;
      let exit: number | null = null;
      for (const r of rects) {
        if (pointInRect(px, py, r)) exit = exit === null ? r.x - ox : Math.max(exit, r.x - ox);
      }
      if (exit !== null && exit !== body.x) {
        body.x = exit;
        if (body.vx > 0) body.vx = 0;
        hit.right = true;
        moved = true;
      }
    }
    for (const [ox, oy] of points.left) {
      const px = body.x + ox;
      const py = body.y + oy;
      let exit: number | null = null;
      for (const r of rects) {
        if (pointInRect(px, py, r)) {
          exit = exit === null ? r.x + r.w - ox : Math.min(exit, r.x + r.w - ox);
        }
      }
      if (exit !== null && exit !== body.x) {
        body.x = exit;
        if (body.vx < 0) body.vx = 0;
        hit.left = true;
        moved = true;
      }
    }
    {
      const [ox, oy] = points.head;
      const px = body.x + ox;
      const py = body.y + oy;
      let exit: number | null = null;
      for (const r of rects) {
        if (pointInRect(px, py, r)) {
          exit = exit === null ? r.y + r.h - oy : Math.min(exit, r.y + r.h - oy);
        }
      }
      if (exit !== null && exit !== body.y) {
        body.y = exit;
        if (body.vy < 0) body.vy = 0;
        hit.head = true;
        moved = true;
      }
    }
    {
      const [ox, oy] = points.foot;
      const px = body.x + ox;
      const py = body.y + oy;
      let exit: number | null = null;
      for (const r of rects) {
        if (pointInRect(px, py, r)) exit = exit === null ? r.y - oy : Math.max(exit, r.y - oy);
      }
      if (exit !== null && exit !== body.y) {
        body.y = exit;
        if (body.vy > 0) body.vy = 0;
        hit.foot = true;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return hit;
}

function wallTouch(state: GameState, player: PlayerState, dir: 1 | -1): boolean {
  const points = dir > 0 ? PLAYER_POINTS.right : PLAYER_POINTS.left;
  return points.some(([ox, oy]) => pointSolid(state, player.x + ox + dir, player.y + oy));
}

/** Wall directly in front at throw-probe distance; breakable if glass. */
function frontWall(
  state: GameState,
  player: PlayerState,
): { blocked: boolean; glassId: string | null } {
  for (const dist of [40, 56, 72]) {
    const px = player.x + player.facing * dist;
    const py = player.y - 32.8;
    for (const s of state.solids) {
      if (!s.broken && pointInRect(px, py, s)) {
        return { blocked: true, glassId: s.breakable ? s.id : null };
      }
    }
    for (const d of state.doors) {
      if (d.state !== "open" && pointInRect(px, py, d)) {
        return { blocked: true, glassId: null };
      }
    }
  }
  return { blocked: false, glassId: null };
}

function setMode(player: PlayerState, mode: PlayerMode): void {
  if (player.mode !== mode) {
    player.mode = mode;
    player.modeFrame = 0;
  }
}

function startJump(
  state: GameState,
  input: Input,
  events: GameEvent[],
  doubleJump: boolean,
): void {
  const p = state.player;
  p.vy = -25;
  p.jumpFirstFrame = !doubleJump;
  p.doubleJumpFirstFrame = doubleJump;
  if (doubleJump) p.usedDoubleJump = true;
  setMode(p, "jump");
  p.grounded = false;
  events.push({
    kind: doubleJump ? "doubleJump" : "jump",
    frame: state.frame,
    x: p.x,
    y: p.y,
  });
  void input;
}

function spawnDisc(
  state: GameState,
  kind: DiscState["kind"],
  ownerId: string,
  x: number,
  y: number,
  dirX: number,
  yVelocity: number,
  speed: number,
  maxRebound: number,
): DiscState {
  const len = Math.hypot(25, yVelocity);
  const disc: DiscState = {
    id: `disc-${state.nextDiscId++}`,
    kind,
    ownerId,
    x,
    y,
    vx: (dirX * 25 * speed) / len,
    vy: (yVelocity * speed) / len,
    speed,
    maxRebound,
    reboundFrames: 0,
    phase: "begin",
    age: 0,
    returnAge: 0,
    createdFrame: state.frame,
    trail: [{ x, y }],
  };
  state.discs.push(disc);
  return disc;
}

function throwDisc(state: GameState, events: GameEvent[], style: "ground" | "air" | "up"): void {
  const p = state.player;
  const yVelocity = style === "ground" ? 5 : style === "air" ? 50 : -20;
  const startX = style === "up" && p.mode === "slide" ? p.x + p.facing * 40 : p.x;
  const disc = spawnDisc(state, "player", "player", startX, p.y - 50, p.facing, yVelocity, 35, 4);
  p.canShoot = false;
  p.hasAim = false;
  state.discs = state.discs.filter((d) => d.kind !== "aim");
  state.throws += 1;
  p.shootAnim =
    style === "air" ? "shootJump" : style === "up" ? (p.mode === "slide" ? "slideShoot" : "duckShoot") : "shoot";
  p.shootAnimTimer = style === "air" ? 19 : 5;
  events.push({ kind: "throw", frame: state.frame, x: disc.x, y: disc.y, id: disc.id });
}

function slashRect(player: PlayerState): Rect {
  return { x: player.x - 71.15, y: player.y - 40.95, w: 145, h: 30 };
}

function registeredCellsOverlap(
  cell: [number, number],
  reg: [number, number, number, number],
  ci: number,
  cj: number,
): boolean {
  return (
    ci >= cell[0] + reg[0] && ci <= cell[0] + reg[1] &&
    cj >= cell[1] + reg[2] && cj <= cell[1] + reg[3]
  );
}

function slashCandidates(state: GameState): {
  enemy: EnemyState | null;
  switch_: SwitchState | null;
} {
  const p = state.player;
  const rect = slashRect(p);
  const ci = Math.floor((p.x + 1.35) / CELL);
  const cj = Math.floor((p.y - 25.95) / CELL);
  let enemy: EnemyState | null = null;
  for (const e of state.enemies) {
    if (e.mode === "explode" || e.mode === "destroyed") continue;
    if (!registeredCellsOverlap(e.cell, e.reg, ci, cj)) continue;
    const hit: Rect = { x: e.x - 16.48, y: e.y - 93.58, w: 34.97, h: 90.03 };
    if (rectsOverlap(rect, hit)) {
      enemy = e;
      break;
    }
  }
  let switch_: SwitchState | null = null;
  for (const s of state.switches) {
    if (s.activated) continue;
    if (!registeredCellsOverlap(s.cell, s.reg, ci, cj)) continue;
    if (rectsOverlap(rect, s)) {
      switch_ = s;
      break;
    }
  }
  return { enemy, switch_ };
}

function startSlash(
  state: GameState,
  events: GameEvent[],
  target: PlayerState["slashTarget"],
): void {
  const p = state.player;
  p.slashTarget = target;
  p.vx = 0;
  setMode(p, "slash");
  events.push({ kind: "slash", frame: state.frame, x: p.x, y: p.y, ...(target ? { id: target.id } : {}) });
}

/** Attack button resolution, following the original priority order. */
function attack(state: GameState, events: GameEvent[]): void {
  const p = state.player;
  const front = frontWall(state, p);
  if (p.mode === "duck" || p.mode === "slide") {
    if (!p.canShoot) return;
    if (front.blocked && front.glassId === null) return;
    throwDisc(state, events, front.blocked ? "ground" : "up");
    return;
  }
  if (!p.grounded) {
    if (!p.canShoot) return;
    if (front.blocked && front.glassId === null) return;
    throwDisc(state, events, "air");
    return;
  }
  const { enemy, switch_ } = slashCandidates(state);
  if (enemy && !p.canShoot) {
    startSlash(state, events, { kind: "enemy", id: enemy.id });
    return;
  }
  if (switch_) {
    // Rotation here is the effective (already mirrored) rotation, so the
    // condition is facing the side the switch is on in both modes.
    const r = switch_.rotation;
    const facingOk = (r < 0 && p.facing < 0) || (r > 0 && p.facing > 0);
    if (facingOk || r === 0 || r === 180 || !p.canShoot) {
      startSlash(state, events, { kind: "switch", id: switch_.id });
      return;
    }
  }
  if (front.blocked) {
    if (front.glassId !== null && !p.canShoot) {
      startSlash(state, events, { kind: "glass", id: front.glassId });
    } else if (front.glassId !== null && p.canShoot) {
      throwDisc(state, events, "ground");
      if (enemy) beatEnemy(state, enemy, events);
    }
    return;
  }
  if (p.canShoot) {
    throwDisc(state, events, "ground");
    if (enemy) beatEnemy(state, enemy, events);
  } else if (enemy) {
    startSlash(state, events, { kind: "enemy", id: enemy.id });
  } else if (switch_) {
    startSlash(state, events, { kind: "switch", id: switch_.id });
  } else {
    startSlash(state, events, null);
  }
}

function beatEnemy(state: GameState, enemy: EnemyState, events: GameEvent[]): void {
  if (enemy.mode === "explode" || enemy.mode === "destroyed") return;
  enemy.mode = "explode";
  enemy.modeFrame = 0;
  enemy.vx = 0;
  events.push({ kind: "enemyDie", frame: state.frame, x: enemy.x, y: enemy.y, id: enemy.id });
}

function activateSwitch(state: GameState, sw: SwitchState, events: GameEvent[]): void {
  if (sw.activated) return;
  sw.activated = true;
  sw.timer = 0;
  events.push({ kind: "switchActivate", frame: state.frame, x: sw.x, y: sw.y, id: sw.id });
  for (const door of state.doors) {
    if (door.meca === sw.meca && door.state === "closed") {
      state.mecaQueue.push(door.id);
    }
  }
}

function breakGlass(state: GameState, solid: SolidState, events: GameEvent[]): void {
  if (solid.broken || !solid.breakable) return;
  solid.broken = true;
  solid.breakTimer = 0;
  events.push({
    kind: "glassBreak",
    frame: state.frame,
    x: solid.x + solid.w / 2,
    y: solid.y + solid.h / 2,
    id: solid.id,
  });
}

function hurtPlayer(state: GameState, events: GameEvent[]): void {
  const p = state.player;
  if (p.mode === "hurt" || p.mode === "dead" || p.mode === "win") return;
  setMode(p, "hurt");
  p.vx = 0;
  p.vy = 0;
  events.push({ kind: "playerHurt", frame: state.frame, x: p.x, y: p.y });
}

/** Enemy disc or enemy slash reaching the player. Returns true if blocked. */
function beatPlayer(
  state: GameState,
  events: GameEvent[],
  source: "disc" | "slash",
  input: Input,
): boolean {
  const p = state.player;
  if (p.mode === "hurt" || p.mode === "dead" || p.mode === "win") return false;
  if (p.hasShield && !(source === "disc" && input.down)) {
    p.hasShield = false;
    p.shieldVisualTimer = 10;
    events.push({ kind: "shieldBlock", frame: state.frame, x: p.x, y: p.y });
    return true;
  }
  if (source === "disc" && (p.mode === "duck" || p.mode === "slide")) return false;
  hurtPlayer(state, events);
  return false;
}

function updatePlayer(state: GameState, input: Input, events: GameEvent[]): void {
  const p = state.player;
  const prev = state.prevInput;
  const upEdge = input.up && !prev.up;
  const attackEdge = input.attack && !prev.attack;
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  p.modeFrame += 1;
  if (p.shootAnimTimer > 0) p.shootAnimTimer -= 1;
  if (p.shieldVisualTimer > 0) p.shieldVisualTimer -= 1;

  if (p.mode === "hurt") {
    if (p.modeFrame >= 25) {
      setMode(p, "dead");
      state.status = "lost";
      events.push({ kind: "playerDie", frame: state.frame, x: p.x, y: p.y });
    }
    return;
  }
  if (p.mode === "dead" || p.mode === "win") return;

  if (p.mode === "slash") {
    if (p.modeFrame === 5 && p.slashTarget) {
      const target = p.slashTarget;
      if (target.kind === "enemy") {
        const enemy = state.enemies.find((e) => e.id === target.id);
        if (enemy) beatEnemy(state, enemy, events);
      } else if (target.kind === "switch") {
        const sw = state.switches.find((s) => s.id === target.id);
        if (sw) activateSwitch(state, sw, events);
      } else {
        const solid = state.solids.find((s) => s.id === target.id);
        if (solid) breakGlass(state, solid, events);
      }
    }
    if (p.modeFrame >= 12) {
      p.slashTarget = null;
      setMode(p, "run");
    }
    return;
  }

  if (p.mode === "duck") {
    p.vx = 0;
    if (dir !== 0) p.facing = dir > 0 ? 1 : -1;
    if (upEdge) {
      startJump(state, input, events, false);
    } else if (attackEdge) {
      attack(state, events);
    } else if (!input.down) {
      setMode(p, "run");
    }
    if (p.mode === "duck" && !groundBelow(state, p.x, p.y, 2)) {
      setMode(p, "fall");
      p.grounded = false;
      p.vy = 0;
    }
    return;
  }

  if (p.mode === "slide") {
    if (upEdge) {
      startJump(state, input, events, false);
      return;
    }
    if (attackEdge) attack(state, events);
    if (!input.down) {
      p.vx = 0;
      p.slideEndTimer = 7;
      setMode(p, "run");
      return;
    }
    p.vx += (-0.07 * p.vx) / 0.9;
    p.vx = clamp(p.vx, -18, 18);
    if (Math.abs(p.vx) < 3) p.vx = 0;
    p.x += p.vx;
    resolveBody(state, p, PLAYER_POINTS);
    if (!groundBelow(state, p.x, p.y, 2)) {
      setMode(p, "fall");
      p.grounded = false;
      p.vy = 0;
    } else if (p.vx === 0) {
      setMode(p, "duck");
    }
    return;
  }

  if (p.mode === "jump" || p.mode === "fall") {
    if (dir !== 0) p.facing = dir > 0 ? 1 : -1;
    if (upEdge && !p.usedDoubleJump) {
      const headroom = !pointSolid(state, p.x, p.y - 74.45 - 25);
      if (headroom) startJump(state, input, events, true);
    }
    if (attackEdge) attack(state, events);
    let curFx = 0;
    if (dir !== 0) curFx = dir * (p.vx * dir < 0 ? 2.5 : 3);
    p.vx += (curFx - 0.115 * p.vx) / 0.9;
    p.vx = clamp(p.vx, -14, 14);
    if (Math.abs(p.vx) < 3) p.vx = 0;
    p.x += p.vx;
    let curFy = 0;
    if (p.jumpFirstFrame) {
      curFy = input.up ? -2.2 : -1.1;
      p.jumpFirstFrame = false;
    } else if (p.doubleJumpFirstFrame) {
      curFy = -1.1;
      p.doubleJumpFirstFrame = false;
    } else if (p.mode === "jump" && input.up && p.vy < 0) {
      curFy = -1.1;
    }
    p.vy += (curFy - 0.115 * p.vy) / 0.9 + 1.55;
    p.vy = Math.min(p.vy, 30);
    p.y += p.vy;
    const hit = resolveBody(state, p, PLAYER_POINTS);
    if (p.mode === "jump" && p.vy > 0) setMode(p, "fall");
    if (hit.foot || (p.vy >= 0 && groundBelow(state, p.x, p.y, 2))) {
      settleOnGround(state, p, 2);
      const wasFall = p.mode === "fall";
      p.vy = 0;
      p.grounded = true;
      p.usedDoubleJump = false;
      p.pfTimer = 0;
      if (dir === 0 || p.vx * dir <= 0) p.vx = 0;
      setMode(p, wasFall ? "recept" : "run");
      events.push({ kind: "land", frame: state.frame, x: p.x, y: p.y });
    }
    return;
  }

  // run / recept on the ground
  p.grounded = true;
  if (p.mode === "recept" && p.modeFrame >= 5) setMode(p, "run");
  if (input.down && p.slideEndTimer === 0) {
    if (Math.abs(p.vx) > 15 && !wallTouch(state, p, p.facing)) {
      setMode(p, "slide");
    } else {
      p.vx = 0;
      setMode(p, "duck");
    }
    return;
  }
  if (upEdge) {
    startJump(state, input, events, false);
    // Integrate the first jump frame immediately, as the original does.
    updatePlayerAirFirstFrame(state, input, dir);
    return;
  }
  if (p.slideEndTimer > 0) {
    p.slideEndTimer -= 1;
    p.vx = 0;
  } else {
    if (dir !== 0) p.facing = dir > 0 ? 1 : -1;
    let curFx = 0;
    if (dir !== 0 && !wallTouch(state, p, dir > 0 ? 1 : -1)) {
      curFx = dir * (p.vx * dir < 0 ? 2.5 : 3);
    }
    if (dir === 0) p.vx /= 1.37;
    p.vx += (curFx - 0.09 * p.vx) / 0.9;
    p.vx = clamp(p.vx, -18, 18);
    if (Math.abs(p.vx) < 3) p.vx = 0;
    p.x += p.vx;
    resolveBody(state, p, PLAYER_POINTS);
  }
  if (attackEdge) attack(state, events);
  if (p.mode === "run" || p.mode === "recept") {
    if (groundBelow(state, p.x, p.y, 2)) {
      p.pfTimer = 0;
      settleOnGround(state, p, 2);
    } else {
      p.pfTimer += 1;
      if (p.pfTimer <= 3) {
        p.y += 2.5;
      } else {
        setMode(p, "fall");
        p.grounded = false;
        p.vy = 0;
        p.pfTimer = 0;
      }
    }
  }
}

function updatePlayerAirFirstFrame(state: GameState, input: Input, dir: number): void {
  const p = state.player;
  if (dir !== 0) p.facing = dir > 0 ? 1 : -1;
  let curFx = 0;
  if (dir !== 0) curFx = dir * (p.vx * dir < 0 ? 2.5 : 3);
  p.vx += (curFx - 0.115 * p.vx) / 0.9;
  p.vx = clamp(p.vx, -14, 14);
  if (Math.abs(p.vx) < 3) p.vx = 0;
  p.x += p.vx;
  const curFy = input.up ? -2.2 : -1.1;
  p.jumpFirstFrame = false;
  p.vy += (curFy - 0.115 * p.vy) / 0.9 + 1.55;
  p.y += p.vy;
  resolveBody(state, p, PLAYER_POINTS);
  if (p.vy > 0) setMode(p, "fall");
}

function updateAnim(state: GameState): void {
  const p = state.player;
  let anim: AnimName;
  if (p.mode === "hurt" || p.mode === "dead") anim = "hurt";
  else if (p.mode === "win") anim = "win";
  else if (p.mode === "slash") anim = "slash";
  else if (p.shootAnimTimer > 0 && p.shootAnim) anim = p.shootAnim;
  else if (p.mode === "duck") anim = state.discs.some((d) => d.kind === "aim") ? "aim" : "duck";
  else if (p.mode === "slide") anim = "slide";
  else if (p.mode === "jump") anim = p.usedDoubleJump ? "doubleJump" : "jump";
  else if (p.mode === "fall") anim = "fall";
  else if (p.mode === "recept") anim = "recept";
  else if (Math.abs(p.vx) > 0) anim = "walk";
  else anim = state.discs.some((d) => d.kind === "aim") ? "aim" : "wait";
  if (anim !== p.anim) {
    p.anim = anim;
    p.animFrame = 0;
  } else {
    p.animFrame += 1;
  }
}

function enemyGroundAhead(state: GameState, e: EnemyState): boolean {
  const aheadX = e.x + e.facing * 14 + e.facing * 3.6;
  const sideY = e.y - 33;
  if (pointSolid(state, aheadX, sideY)) return false;
  if (pointSolid(state, aheadX, e.y - 18.5)) return true;
  if (pointSolid(state, aheadX, e.y - 4.5)) return true;
  return false;
}

function lineBlocked(state: GameState, x1: number, y1: number, x2: number, y2: number): boolean {
  const steps = 24;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (pointSolid(state, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return true;
  }
  return false;
}

function updateEnemy(state: GameState, e: EnemyState, input: Input, events: GameEvent[]): void {
  const p = state.player;
  e.modeFrame += 1;
  if (e.mode === "destroyed") return;
  if (e.mode === "explode") {
    e.anim = "explode";
    if (e.modeFrame >= 25) e.mode = "destroyed";
    return;
  }
  if (!e.active) {
    const cam = state.camera;
    if (
      Math.abs(e.x - cam.cx) <= VIEW_W / 2 + 180 &&
      Math.abs(e.y - cam.cy) <= VIEW_H / 2 + 180
    ) {
      e.active = true;
    } else {
      return;
    }
  }
  // canShoot also recovers after 150 frames without the disc.
  if (!e.canShoot && state.frame - e.lastShootFrame > 150) {
    e.canShoot = true;
    e.lastShootFrame = state.frame;
  }

  if (e.mode === "beginShoot") {
    e.anim = "beginShoot";
    e.vx = 0;
    if (p.x !== e.x) e.facing = p.x > e.x ? 1 : -1;
    if (e.modeFrame > 17) {
      e.mode = "shoot";
      e.modeFrame = 0;
      e.shootFired = false;
    }
    return;
  }
  if (e.mode === "shoot") {
    e.anim = "shoot";
    e.vx = 0;
    if (e.modeFrame === 8 && !e.shootFired) {
      e.shootFired = true;
      const disc = spawnDisc(state, "enemy", e.id, e.x, e.y - 65, e.facing, 0, 25, 1);
      e.canShoot = false;
      e.lastShootFrame = state.frame;
      events.push({ kind: "enemyShoot", frame: state.frame, x: disc.x, y: disc.y, id: e.id });
    }
    if (e.modeFrame >= 13) {
      e.mode = "normal";
      e.modeFrame = 0;
    }
    return;
  }
  if (e.mode === "beginSlash") {
    e.anim = "beginSlash";
    e.vx = 0;
    if (e.modeFrame > 10) {
      e.mode = "slash";
      e.modeFrame = 0;
      e.slashDone = false;
    }
    return;
  }
  if (e.mode === "slash") {
    e.anim = "slash";
    e.vx = 0;
    if (e.modeFrame === 8 && !e.slashDone) {
      e.slashDone = true;
      const slash: Rect = { x: e.x - 50, y: e.y - 61.05, w: 100, h: 30 };
      const playerHit: Rect = { x: p.x - 18.85, y: p.y - 60.8, w: 40, h: 70 };
      if (rectsOverlap(slash, playerHit)) {
        events.push({ kind: "enemySlash", frame: state.frame, x: e.x, y: e.y, id: e.id });
        beatPlayer(state, events, "slash", input);
      }
    }
    if (e.modeFrame >= 11) {
      e.mode = "normal";
      e.modeFrame = 0;
    }
    return;
  }
  if (e.mode === "fall") {
    e.anim = "fall";
    e.vy += (-0.115 * e.vy) / 1.85 + 1.55;
    e.vy = Math.min(e.vy, 15);
    e.y += e.vy;
    const hit = resolveBody(state, e, ENEMY_POINTS);
    if (hit.foot || (e.vy >= 0 && groundBelow(state, e.x, e.y, 19))) {
      settleOnGround(state, e, 19);
      e.vy = 0;
      e.mode = "recept";
      e.modeFrame = 0;
    }
    return;
  }
  if (e.mode === "recept") {
    e.anim = "recept";
    if (e.modeFrame >= 5) {
      e.mode = "normal";
      e.modeFrame = 0;
    }
    return;
  }

  // normal: patrol, shoot, or slash
  const dx = p.x - e.x;
  const dy = p.y - e.y;
  const slash: Rect = { x: e.x - 50, y: e.y - 61.05, w: 100, h: 30 };
  const playerHit: Rect = { x: p.x - 18.85, y: p.y - 60.8, w: 40, h: 70 };
  if (
    p.mode !== "hurt" &&
    p.mode !== "dead" &&
    rectsOverlap(slash, playerHit) &&
    Math.abs(dx) <= 70
  ) {
    e.mode = "beginSlash";
    e.modeFrame = 0;
    e.vx = 0;
    if (dx !== 0) e.facing = dx > 0 ? 1 : -1;
    return;
  }
  const facingPlayer = dx === 0 || Math.sign(dx) === e.facing;
  if (
    e.canShoot &&
    facingPlayer &&
    state.frame - e.lastShootFrame >= 30 &&
    Math.abs(dx) <= 400 &&
    Math.abs(dy) <= 50 &&
    !pointSolid(state, e.x, e.y - 65) &&
    !lineBlocked(state, e.x, e.y - 65, p.x, p.y - 26)
  ) {
    e.mode = "beginShoot";
    e.modeFrame = 0;
    e.vx = 0;
    return;
  }

  if (!groundBelow(state, e.x, e.y, 19)) {
    e.fallTimer += 1;
    if (e.fallTimer > 3) {
      e.mode = "fall";
      e.modeFrame = 0;
      e.vy = 0;
      e.fallTimer = 0;
    }
    return;
  }
  e.fallTimer = 0;

  if (enemyGroundAhead(state, e)) {
    e.waiting = false;
    e.vx = e.facing * 3.6;
    e.x += e.vx;
    e.anim = "walk";
    resolveBody(state, e, ENEMY_POINTS);
  } else {
    e.vx = 0;
    e.anim = "wait";
    if (!e.waiting) {
      e.waiting = true;
      e.lastSwapFrame = state.frame;
    } else if (state.frame - e.lastSwapFrame >= 35) {
      e.facing = e.facing === 1 ? -1 : 1;
      e.waiting = false;
      e.lastSwapFrame = state.frame;
    }
  }
  // Crushed between walls.
  if (
    pointSolid(state, e.x + 14, e.y - 33) &&
    pointSolid(state, e.x - 14, e.y - 33)
  ) {
    beatEnemy(state, e, events);
  }
}

interface DiscCandidate {
  id: string;
  rect: Rect;
  cell: [number, number];
  reg: [number, number, number, number];
  bounce: boolean;
  beat: () => void;
}

function segmentIntersection(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): { t: number; x: number; y: number } | null {
  const d1x = x2 - x1;
  const d1y = y2 - y1;
  const d2x = x4 - x3;
  const d2y = y4 - y3;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((x3 - x1) * d2y - (y3 - y1) * d2x) / den;
  const u = ((x3 - x1) * d1y - (y3 - y1) * d1x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, x: x1 + d1x * t, y: y1 + d1y * t };
}

function discCandidates(
  state: GameState,
  disc: DiscState,
  input: Input,
  events: GameEvent[],
): DiscCandidate[] {
  const out: DiscCandidate[] = [];
  for (const s of state.solids) {
    if (s.broken) continue;
    out.push({
      id: s.id,
      rect: s,
      cell: s.cell,
      reg: s.reg,
      bounce: !s.breakable,
      beat: () => {
        if (disc.kind !== "aim") breakGlass(state, s, events);
      },
    });
  }
  for (const d of state.doors) {
    if (d.state === "open") continue;
    out.push({
      id: d.id,
      rect: d,
      cell: d.cell,
      reg: d.reg,
      bounce: true,
      beat: () => {},
    });
  }
  if (disc.kind === "player") {
    for (const sw of state.switches) {
      if (sw.activated) continue;
      out.push({
        id: sw.id,
        rect: sw,
        cell: sw.cell,
        reg: sw.reg,
        bounce: false,
        beat: () => activateSwitch(state, sw, events),
      });
    }
    for (const e of state.enemies) {
      if (e.mode === "explode" || e.mode === "destroyed") continue;
      out.push({
        id: e.id,
        rect: { x: e.x - 16.48, y: e.y - 93.58, w: 34.97, h: 90.03 },
        cell: e.cell,
        reg: e.reg,
        bounce: false,
        beat: () => beatEnemy(state, e, events),
      });
    }
  }
  if (disc.kind === "enemy") {
    const p = state.player;
    out.push({
      id: "player",
      rect: { x: p.x - 18.85, y: p.y - 60.8, w: 40, h: 70 },
      cell: [Math.floor(p.x / CELL), Math.floor(p.y / CELL)],
      reg: [-1, 1, -1, 1],
      bounce: false,
      beat: () => {
        const blocked = beatPlayer(state, events, "disc", input);
        if (blocked) disc.phase = "return";
      },
    });
  }
  return out;
}

function moveDisc(
  state: GameState,
  disc: DiscState,
  input: Input,
  events: GameEvent[],
): void {
  let remaining = disc.speed;
  const visited = new Set<string>();
  let bounced = false;
  let lastBounce = { x: disc.x, y: disc.y };
  while (remaining > 0.1) {
    const endX = disc.x + (disc.vx / disc.speed) * remaining;
    const endY = disc.y + (disc.vy / disc.speed) * remaining;
    const i1 = Math.floor(disc.x / CELL);
    const j1 = Math.floor(disc.y / CELL);
    const i2 = Math.floor(endX / CELL);
    const j2 = Math.floor(endY / CELL);
    // Candidate cell range, including the original left-biased quirk:
    // i runs from min(i1,i2)-1 to min(i1,i2)+1, not to max(i1,i2)+1.
    const ciMin = Math.min(i1, i2) - 1;
    const ciMax = Math.min(i1, i2) + 1;
    const cjMin = Math.min(j1, j2) - 1;
    const cjMax = Math.max(j1, j2) + 1;

    interface Hit {
      cand: DiscCandidate;
      t: number;
      x: number;
      y: number;
      axis: "x" | "y";
    }
    const hits: Hit[] = [];
    for (const cand of discCandidates(state, disc, input, events)) {
      if (visited.has(cand.id)) continue;
      if (
        cand.cell[0] + cand.reg[1] < ciMin ||
        cand.cell[0] + cand.reg[0] > ciMax ||
        cand.cell[1] + cand.reg[3] < cjMin ||
        cand.cell[1] + cand.reg[2] > cjMax
      ) {
        continue;
      }
      const r = cand.rect;
      const edges: { axis: "x" | "y"; coord: number; lo: number; hi: number }[] = [];
      if (disc.vy > 0) edges.push({ axis: "y", coord: r.y, lo: r.x, hi: r.x + r.w });
      if (disc.vy < 0) edges.push({ axis: "y", coord: r.y + r.h, lo: r.x, hi: r.x + r.w });
      if (disc.vx > 0) edges.push({ axis: "x", coord: r.x, lo: r.y, hi: r.y + r.h });
      if (disc.vx < 0) edges.push({ axis: "x", coord: r.x + r.w, lo: r.y, hi: r.y + r.h });
      let best: Hit | null = null;
      for (const edge of edges) {
        // Each edge is tried at offsets 0, -1, +1 in that order.
        for (const off of [0, -1, 1]) {
          const hit =
            edge.axis === "y"
              ? segmentIntersection(disc.x, disc.y, endX, endY, edge.lo, edge.coord + off, edge.hi, edge.coord + off)
              : segmentIntersection(disc.x, disc.y, endX, endY, edge.coord + off, edge.lo, edge.coord + off, edge.hi);
          if (hit) {
            if (best === null || hit.t < best.t) {
              best = { cand, t: hit.t, x: hit.x, y: hit.y, axis: edge.axis };
            }
            break;
          }
        }
      }
      if (best) hits.push(best);
    }

    // beat runs for every candidate before the bounce is decided, so a
    // target behind the bounce point within this frame is still hit.
    for (const hit of hits) {
      visited.add(hit.cand.id);
      hit.cand.beat();
    }
    if (disc.phase === "return") return; // shield sent it back

    const bounces = hits.filter((h) => h.cand.bounce);
    if (bounces.length === 0) {
      disc.x = endX;
      disc.y = endY;
      break;
    }
    bounces.sort((a, b) => a.t - b.t);
    const hit = bounces[0] as Hit;
    const travelled = hit.t * remaining;
    disc.x = hit.x;
    disc.y = hit.y;
    remaining -= travelled;
    bounced = true;
    lastBounce = { x: disc.x, y: disc.y };
    disc.trail.push({ x: disc.x, y: disc.y });
    events.push({
      kind: "discBounce",
      frame: state.frame,
      x: disc.x,
      y: disc.y,
      id: hit.cand.id,
      discKind: disc.kind,
    });
    if (hit.axis === "y") disc.vy = -disc.vy;
    else disc.vx = -disc.vx;
  }
  disc.trail.push({ x: disc.x, y: disc.y });
  if (bounced) {
    disc.reboundFrames += 1;
    if (disc.reboundFrames >= disc.maxRebound) {
      disc.x = lastBounce.x;
      disc.y = lastBounce.y;
      if (disc.kind === "aim") {
        disc.phase = "stopped";
      } else {
        disc.phase = "return";
        disc.returnAge = 0;
        events.push({ kind: "discReturn", frame: state.frame, x: disc.x, y: disc.y, id: disc.id, discKind: disc.kind });
      }
    }
  }
}

function ownerReturnPoint(state: GameState, disc: DiscState): { x: number; y: number } {
  if (disc.kind === "player") {
    return { x: state.player.x - 2, y: state.player.y - 57 };
  }
  const enemy = state.enemies.find((e) => e.id === disc.ownerId);
  if (enemy) return { x: enemy.x + 15, y: enemy.y - 47 };
  return { x: disc.x, y: disc.y };
}

function updateDisc(
  state: GameState,
  disc: DiscState,
  input: Input,
  events: GameEvent[],
): boolean {
  // Returns false when the disc is finished and should be removed.
  if (disc.createdFrame === state.frame) return true;
  disc.age += 1;

  if (disc.phase === "return") {
    disc.returnAge += 1;
    const target = ownerReturnPoint(state, disc);
    const dx = target.x - disc.x;
    const dy = target.y - disc.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0) {
      const step = Math.min(disc.speed, dist);
      disc.x += (dx / dist) * step;
      disc.y += (dy / dist) * step;
    }
    const after = ownerReturnPoint(state, disc);
    if (
      (Math.abs(after.x - disc.x) < 5 && Math.abs(after.y - disc.y) < 5) ||
      disc.returnAge > 60
    ) {
      if (disc.kind === "player") state.player.canShoot = true;
      if (disc.kind === "enemy") {
        const enemy = state.enemies.find((e) => e.id === disc.ownerId);
        if (enemy) {
          enemy.canShoot = true;
          enemy.lastShootFrame = state.frame;
        }
      }
      events.push({ kind: "discCatch", frame: state.frame, x: disc.x, y: disc.y, id: disc.id, discKind: disc.kind });
      return false;
    }
    return true;
  }
  if (disc.phase === "stopped") return true;

  const beginFrames = disc.kind === "player" ? 3 : disc.kind === "enemy" ? 1 : 0;
  if (disc.kind === "aim" && disc.age <= 5) return true; // start wait
  if (disc.phase === "begin" && disc.age > beginFrames) disc.phase = "run";

  if (disc.phase === "run") {
    if (disc.kind === "player") {
      const sx = disc.x - state.camera.cx + VIEW_W / 2;
      const sy = disc.y - state.camera.cy + VIEW_H / 2;
      if (sx < -200 || sx > 950 || sy < -200 || sy > 700) {
        disc.phase = "return";
        disc.returnAge = 0;
        events.push({ kind: "discReturn", frame: state.frame, x: disc.x, y: disc.y, id: disc.id, discKind: disc.kind });
        return true;
      }
    }
    if (disc.kind === "enemy") {
      const enemy = state.enemies.find((e) => e.id === disc.ownerId);
      if (enemy && Math.hypot(disc.x - enemy.x, disc.y - enemy.y) > 600) {
        disc.phase = "return";
        disc.returnAge = 0;
        events.push({ kind: "discReturn", frame: state.frame, x: disc.x, y: disc.y, id: disc.id, discKind: disc.kind });
        return true;
      }
    }
  }
  moveDisc(state, disc, input, events);
  return true;
}

function updateAim(state: GameState, events: GameEvent[]): void {
  const p = state.player;
  const idle =
    (p.mode === "run" && p.vx === 0) || p.mode === "duck";
  const hasAimDisc = state.discs.some((d) => d.kind === "aim");
  if (p.hasAim && idle && p.canShoot && !hasAimDisc) {
    const yVelocity = p.mode === "duck" ? -20 : 5;
    const disc = spawnDisc(state, "aim", "player", p.x, p.y - 50, p.facing, yVelocity, 35, 4);
    events.push({ kind: "aimSpawn", frame: state.frame, x: disc.x, y: disc.y, id: disc.id });
  } else if (hasAimDisc) {
    const aim = state.discs.find((d) => d.kind === "aim");
    const styleMismatch =
      aim !== undefined && (p.mode === "duck" ? aim.vy > 0 : aim.vy < 0);
    if (!p.hasAim || !idle || styleMismatch) {
      state.discs = state.discs.filter((d) => d.kind !== "aim");
    }
  }
}

function playerCells(state: GameState): [number, number][] {
  const p = state.player;
  const points: [number, number][] = [
    [0, -74.45], [0, -2], [20, -66], [-15, -66],
    [20, -10], [-15, -10], [19.5, -37.05], [-15.5, -37.05],
  ];
  return points.map(([ox, oy]) => [
    Math.floor((p.x + ox) / CELL),
    Math.floor((p.y + oy) / CELL),
  ]);
}

function touchesCell(
  state: GameState,
  cell: [number, number],
  reg: [number, number, number, number],
): boolean {
  return playerCells(state).some(([ci, cj]) => registeredCellsOverlap(cell, reg, ci, cj));
}

function updateContacts(state: GameState, events: GameEvent[]): void {
  const p = state.player;
  if (p.mode === "hurt" || p.mode === "dead" || p.mode === "win") return;
  for (const bonus of state.bonuses) {
    if (bonus.taken) continue;
    if (touchesCell(state, bonus.cell, bonus.reg)) {
      bonus.taken = true;
      if (bonus.kind === "aim") {
        p.hasAim = true;
        events.push({ kind: "bonusAim", frame: state.frame, x: bonus.x, y: bonus.y, id: bonus.id });
      } else {
        p.hasShield = true;
        events.push({ kind: "bonusShield", frame: state.frame, x: bonus.x, y: bonus.y, id: bonus.id });
      }
    }
  }
  for (const goal of state.goals) {
    if (touchesCell(state, goal.cell, goal.reg)) {
      setMode(p, "win");
      state.status = "won";
      state.stars = starsFor(state.throws, state.perfectLimit);
      events.push({ kind: "goal", frame: state.frame, x: goal.x, y: goal.y, id: goal.id });
      return;
    }
  }
}

function startMeca(state: GameState, events: GameEvent[]): void {
  const doorId = state.mecaQueue.shift();
  if (doorId === undefined) return;
  const door = state.doors.find((d) => d.id === doorId);
  if (!door) return;
  door.state = "camera";
  door.timer = 0;
  state.meca = { doorId, phase: "camera" };
  const p = state.player;
  p.vx = 0;
  p.vy = 0;
  events.push({
    kind: "doorCamera",
    frame: state.frame,
    x: door.x + door.w / 2,
    y: door.y + door.h / 2,
    id: door.id,
  });
}

function updateMeca(state: GameState, events: GameEvent[]): void {
  const meca = state.meca;
  if (!meca) return;
  const door = state.doors.find((d) => d.id === meca.doorId);
  if (!door) {
    state.meca = null;
    return;
  }
  door.timer += 1;
  if (meca.phase === "camera") {
    const arrived = updateMecaCamera(state.camera, state.data.cameraBounds, {
      x: door.x + door.w / 2,
      y: door.y + door.h / 2,
    });
    if (arrived) {
      meca.phase = "opening";
      door.state = "opening";
      door.timer = 0;
      events.push({
        kind: "doorOpening",
        frame: state.frame,
        x: door.x + door.w / 2,
        y: door.y + door.h / 2,
        id: door.id,
      });
    }
  } else {
    if (door.timer >= 11) {
      door.state = "open";
      state.meca = null;
      events.push({
        kind: "doorOpen",
        frame: state.frame,
        x: door.x + door.w / 2,
        y: door.y + door.h / 2,
        id: door.id,
      });
    }
  }
}

/**
 * Advance one fixed 1/30s frame. Camera first (from the previous frame's
 * player state), then player, enemies, discs, and contacts. During a door
 * cutscene everything but the camera and the door is frozen.
 */
export function stepGame(state: GameState, input: Input): GameEvent[] {
  const events: GameEvent[] = [];
  state.frame += 1;
  if (state.status !== "playing") {
    updateAnim(state);
    state.prevInput = { ...input };
    return events;
  }

  if (state.meca) {
    updateMeca(state, events);
    updateAnim(state);
    state.prevInput = { ...input };
    return events;
  }

  const p = state.player;
  updateCamera(state.camera, state.data.cameraBounds, {
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    grounded: p.grounded,
    facing: p.facing,
  });

  updatePlayer(state, input, events);
  for (const enemy of state.enemies) updateEnemy(state, enemy, input, events);
  state.discs = state.discs.filter((disc) => updateDisc(state, disc, input, events));
  updateAim(state, events);
  updateContacts(state, events);

  for (const sw of state.switches) if (sw.activated) sw.timer += 1;
  for (const s of state.solids) if (s.broken) s.breakTimer += 1;

  // Falling far below the camera bounds is fatal. The original had no
  // fall-death rule; this keeps a fall out of the layout from soft-locking.
  if (
    state.status === "playing" &&
    p.mode !== "hurt" &&
    p.y > state.data.cameraBounds.bottom + 450
  ) {
    setMode(p, "dead");
    state.status = "lost";
    events.push({ kind: "playerDie", frame: state.frame, x: p.x, y: p.y });
  }

  if (state.mecaQueue.length > 0 && state.status === "playing") {
    startMeca(state, events);
  }
  updateAnim(state);
  state.prevInput = { ...input };
  return events;
}

/** Help markers are shown in normal mode and hidden in reverse mode. */
export function visibleHelps(state: GameState) {
  return state.reverse ? [] : state.data.helps;
}
