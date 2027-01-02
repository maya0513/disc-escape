import { VIEW_H, VIEW_W } from "./camera.ts";
import {
  visibleHelps,
  type DiscState,
  type EnemyState,
  type GameEvent,
  type GameState,
  type PlayerState,
  type SolidState,
} from "./engine.ts";
import type { DecorCell } from "./types.ts";

/**
 * Canvas renderer. Purely visual: it reads engine state and an interpolation
 * snapshot taken before the last simulation step, and never writes back.
 * Particles and screen shake live here, on the drawing side only.
 */

export interface PositionSnapshot {
  player: { x: number; y: number };
  enemies: Map<string, { x: number; y: number }>;
  discs: Map<string, { x: number; y: number }>;
  camera: { cx: number; cy: number };
}

export function takeSnapshot(game: GameState): PositionSnapshot {
  return {
    player: { x: game.player.x, y: game.player.y },
    enemies: new Map(game.enemies.map((e) => [e.id, { x: e.x, y: e.y }])),
    discs: new Map(game.discs.map((d) => [d.id, { x: d.x, y: d.y }])),
    camera: { cx: game.camera.cx, cy: game.camera.cy },
  };
}

export interface HudInfo {
  muted: boolean;
  volume: number;
}

export interface DrawOptions {
  /** Interpolation factor between the snapshot and the current state, 0..1. */
  alpha: number;
  prev: PositionSnapshot | null;
  particles: Particles;
  hud: HudInfo;
  /** Wall-clock milliseconds, for menu/backdrop motion only. */
  timeMs: number;
}

const TAU = Math.PI * 2;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Interpolate, but snap across teleports (respawn, cutscene jumps). */
function interpPos(
  prev: { x: number; y: number } | undefined,
  curr: { x: number; y: number },
  alpha: number,
): { x: number; y: number } {
  if (!prev) return curr;
  if (Math.abs(curr.x - prev.x) > 90 || Math.abs(curr.y - prev.y) > 90) return curr;
  return { x: lerp(prev.x, curr.x, alpha), y: lerp(prev.y, curr.y, alpha) };
}

/** Small deterministic hash so decoration is stable between frames. */
function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function hash2(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// ---------------------------------------------------------------- particles
//
// Action feedback ("手応え") lives here and nowhere else: flat route-line
// streaks, disc afterimages, enamel chips and dust, a small camera shake,
// and squash/stretch on the hero. Everything is capped and short-lived so
// busy levels stay cheap, and signal colours keep their one meaning —
// ultramarine (paper on the reverse side) for the hero's actions,
// vermilion for the enemy's, green for the exit and things made safe,
// amber only where a switch or door still needs attention. No glow, no
// heartbeat, no danger telegraphs beyond the ones the game already has.

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  /** Frames to wait before appearing (staggered rings and shards). */
  delay: number;
  size: number;
  color: string;
  gravity: number;
  drag: number;
  shape: "spark" | "shard" | "dust" | "ring" | "dot" | "streak" | "arc" | "ghost";
  rotation: number;
  spin: number;
}

/** Hard cap: feedback must never cost the frame rate on heavy levels. */
const MAX_PARTICLES = 420;

export class Particles {
  private items: Particle[] = [];
  shake = 0;
  flash = 0;
  flashColor = "244,245,238";
  /** 0..1, rises after the goal: the fog lifts and the way out opens up. */
  fogClear = 0;
  private fogClearing = false;
  /** Hero squash on landing / stretch on jumping, -1..1, decays to 0. */
  squash = 0;
  /** Brief hero pulse when the disc is caught. */
  catchPulse = 0;
  private prevMode: string | null = null;
  private prevVy = 0;
  private slideFrames = 0;

  clear(): void {
    this.items = [];
    this.shake = 0;
    this.flash = 0;
    this.fogClear = 0;
    this.fogClearing = false;
    this.squash = 0;
    this.catchPulse = 0;
    this.prevMode = null;
    this.prevVy = 0;
    this.slideFrames = 0;
  }

  /** Live particle count, for tests and the frame budget. */
  get count(): number {
    return this.items.length;
  }

  private add(p: Particle): void {
    if (this.items.length < MAX_PARTICLES) this.items.push(p);
  }

  private heroColor(game: GameState): string {
    return game.reverse ? "244,245,238" : "43,63,160";
  }

  burst(
    x: number,
    y: number,
    count: number,
    color: string,
    speed: number,
    options: Partial<Particle> = {},
  ): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * TAU;
      const v = speed * (0.25 + Math.random() * 0.95);
      const life = 14 + Math.random() * 26;
      this.add({
        x,
        y,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v - speed * 0.25,
        life,
        maxLife: life,
        delay: 0,
        size: 1.6 + Math.random() * 2.8,
        color,
        gravity: 0.32,
        drag: 0.985,
        shape: "spark",
        rotation: Math.random() * TAU,
        spin: (Math.random() - 0.5) * 0.5,
        ...options,
      });
    }
  }

  /** Chips thrown mostly one way, so a hit reads as coming from somewhere. */
  burstDir(
    x: number,
    y: number,
    angle: number,
    spread: number,
    count: number,
    color: string,
    speed: number,
    options: Partial<Particle> = {},
  ): void {
    for (let i = 0; i < count; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const v = speed * (0.35 + Math.random() * 0.9);
      const life = 12 + Math.random() * 22;
      this.add({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life,
        maxLife: life,
        delay: 0,
        size: 1.6 + Math.random() * 2.6,
        color,
        gravity: 0.3,
        drag: 0.98,
        shape: "spark",
        rotation: Math.random() * TAU,
        spin: (Math.random() - 0.5) * 0.6,
        ...options,
      });
    }
  }

  ring(x: number, y: number, color: string, size = 46, delay = 0): void {
    this.add({
      x, y, vx: 0, vy: 0, life: 16, maxLife: 16, delay, size, color,
      gravity: 0, drag: 1, shape: "ring", rotation: 0, spin: 0,
    });
  }

  /** One flat speed line: the route line, briefly torn loose. */
  streak(
    x: number,
    y: number,
    angle: number,
    length: number,
    color: string,
    speed = 2,
    life = 10,
  ): void {
    this.add({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life, maxLife: life, delay: 0, size: length, color,
      gravity: 0, drag: 0.92, shape: "streak", rotation: angle, spin: 0,
    });
  }

  /** A slash arc in front of the figure, opening toward `facing`. */
  arc(x: number, y: number, facing: number, color: string, radius = 58): void {
    this.add({
      x, y, vx: facing * 1.6, vy: 0, life: 11, maxLife: 11, delay: 0,
      size: radius, color, gravity: 0, drag: 0.94, shape: "arc",
      rotation: facing, spin: 0,
    });
  }

  /** A fading outline of the disc where it just was. */
  ghost(x: number, y: number, color: string, radius = 12): void {
    const life = 10;
    this.add({
      x, y, vx: 0, vy: 0, life, maxLife: life, delay: 0, size: radius, color,
      gravity: 0, drag: 1, shape: "ghost", rotation: Math.random() * TAU, spin: 0.35,
    });
  }

  dust(x: number, y: number, count: number, spread = 26, vxBias = 0): void {
    for (let i = 0; i < count; i++) {
      const life = 16 + Math.random() * 20;
      this.add({
        x: x + (Math.random() - 0.5) * spread,
        y: y - Math.random() * 4,
        vx: vxBias + (Math.random() - 0.5) * 2.4,
        vy: -0.4 - Math.random() * 1.1,
        life,
        maxLife: life,
        delay: 0,
        size: 3 + Math.random() * 6,
        color: "120,124,114",
        gravity: -0.015,
        drag: 0.96,
        shape: "dust",
        rotation: 0,
        spin: 0,
      });
    }
  }

  /** Continuous emitters driven once per simulation step by the island. */
  emitForState(game: GameState): void {
    const p = game.player;
    if (game.status === "won") {
      // After the goal the fog keeps lifting; a few paper motes drift up
      // around the hero instead of a fanfare of particles.
      if (game.frame % 3 === 0) {
        this.streak(
          p.x + (Math.random() - 0.5) * 130,
          p.y - Math.random() * 30,
          -Math.PI / 2 + (Math.random() - 0.5) * 0.5,
          16 + Math.random() * 18,
          game.reverse ? "244,245,238" : "10,124,66",
          1.1,
          22,
        );
      }
      this.prevMode = p.mode;
      this.prevVy = p.vy;
      return;
    }
    if (game.status !== "playing") return;

    // Slide: a burst of dust and speed lines on entry, then a low spray
    // trailing behind for as long as the slide lasts.
    if (p.mode === "slide" && this.prevMode !== "slide") {
      this.slideFrames = 0;
      this.dust(p.x - p.facing * 10, p.y - 2, 8, 30, -p.facing * 2.2);
      for (let i = 0; i < 4; i++) {
        this.streak(
          p.x - p.facing * (10 + i * 11),
          p.y - 6 - i * 7,
          p.facing > 0 ? Math.PI : 0,
          46 + Math.random() * 26,
          this.heroColor(game),
          3.2,
          9,
        );
      }
    }
    if (p.mode === "slide" && Math.abs(p.vx) > 4) {
      this.slideFrames += 1;
      this.burstDir(
        p.x - p.facing * 18, p.y - 3,
        p.facing > 0 ? Math.PI - 0.35 : 0.35, 0.7,
        2, "120,124,114", 3.4, { gravity: 0.34, size: 1.8 },
      );
      if (this.slideFrames % 2 === 0) this.dust(p.x - p.facing * 22, p.y - 2, 1, 12, -p.facing * 1.6);
      if (this.slideFrames % 2 === 0) {
        this.streak(
          p.x - p.facing * 28, p.y - 10 - Math.random() * 16,
          p.facing > 0 ? Math.PI : 0, 38 + Math.random() * 24,
          this.heroColor(game), 2.6, 8,
        );
      }
    }
    if (p.mode === "run" && Math.abs(p.vx) > 13 && game.frame % 4 === 0) {
      this.dust(p.x - p.facing * 12, p.y - 2, 1, 8, -p.facing);
    }
    // Falling fast leaves two short lines above the shoulders.
    if (!p.grounded && p.vy > 17 && game.frame % 3 === 0) {
      this.streak(p.x - 16, p.y - 58, -Math.PI / 2, 22, this.heroColor(game), 1.4, 7);
      this.streak(p.x + 16, p.y - 58, -Math.PI / 2, 22, this.heroColor(game), 1.4, 7);
    }
    // A door on its way up shakes dust off its frame.
    for (const door of game.doors) {
      if (door.state === "opening" && game.frame % 2 === 0) {
        this.dust(door.x + door.w / 2, door.y + door.h - 4, 2, door.w, 0);
      }
    }
    // Disc afterimages: the ring where it was a blink ago, on top of the
    // route-line trail, so the throw reads fast without glowing.
    for (const disc of game.discs) {
      if (disc.kind === "aim") continue;
      if (game.frame % 2 === 0) {
        this.ghost(
          disc.x, disc.y,
          disc.kind === "enemy" ? "214,58,31" : this.heroColor(game),
          disc.phase === "return" ? 10 : 12,
        );
      }
      // The return leg gets chevron streaks pointing home.
      if (disc.phase === "return" && game.frame % 3 === 0) {
        const tx = disc.kind === "enemy" ? disc.x : p.x;
        const ty = disc.kind === "enemy" ? disc.y : p.y - 57;
        const angle = Math.atan2(ty - disc.y, tx - disc.x);
        this.streak(disc.x, disc.y, angle, 20, disc.kind === "enemy" ? "214,58,31" : this.heroColor(game), 2.4, 8);
      }
    }
    this.prevMode = p.mode;
    this.prevVy = p.vy;
  }

  spawnForEvent(event: GameEvent, game: GameState): void {
    const { x, y } = event;
    const hero = this.heroColor(game);
    const facing = game.player.facing;
    switch (event.kind) {
      case "throw": {
        // The disc tears off the hand: lines along the throw, one ghost
        // ring left at the release point, dust kicked if grounded.
        const disc = game.discs.find((d) => d.id === event.id);
        const angle = disc ? Math.atan2(disc.vy, disc.vx) : facing > 0 ? 0 : Math.PI;
        for (let i = 0; i < 5; i++) {
          const off = (i - 2) * 7;
          this.streak(
            x - Math.cos(angle) * 6 - Math.sin(angle) * off,
            y - Math.sin(angle) * 6 + Math.cos(angle) * off,
            angle, 34 - Math.abs(i - 2) * 6, hero, 4.2, 9,
          );
        }
        this.ghost(x, y, hero, 13);
        this.ring(x, y, hero, 26);
        if (game.player.grounded) this.dust(game.player.x, game.player.y - 2, 3, 20, -facing * 1.4);
        break;
      }
      case "enemyShoot": {
        const enemy = game.enemies.find((e) => e.id === event.id);
        const dir = enemy?.facing ?? 1;
        for (let i = 0; i < 3; i++) {
          this.streak(x, y + (i - 1) * 8, dir > 0 ? 0 : Math.PI, 26, "214,58,31", 3.6, 8);
        }
        this.ghost(x, y, "214,58,31", 12);
        break;
      }
      case "discBounce": {
        // Enamel-plate clink, drawn: a star of short flat lines and chips
        // in the thrower's colour, a small ring, the faintest shake.
        const color = event.discKind === "enemy" ? "214,58,31" : hero;
        for (let i = 0; i < 6; i++) {
          this.streak(x, y, (i / 6) * TAU + Math.random() * 0.4, 15 + Math.random() * 9, color, 2.8, 8);
        }
        this.burst(x, y, 5, "120,124,114", 2.8, { gravity: 0.24, size: 1.7 });
        this.ring(x, y, color, 24);
        this.shake = Math.max(this.shake, 0.7);
        break;
      }
      case "discReturn": {
        // The turn for home: a ring at the far point and lines already
        // pointing back at the thrower.
        const color = event.discKind === "enemy" ? "214,58,31" : hero;
        this.ring(x, y, color, 34);
        if (event.discKind !== "enemy") {
          const angle = Math.atan2(game.player.y - 57 - y, game.player.x - x);
          for (let i = 0; i < 3; i++) {
            this.streak(x, y + (i - 1) * 9, angle, 28, color, 3.4, 10);
          }
        }
        break;
      }
      case "discCatch": {
        // Caught clean: lines converge on the hand, a ring closes, and
        // the hero pulses once. Enemy catches stay quiet.
        if (event.discKind === "enemy") {
          this.ring(x, y, "214,58,31", 22);
          break;
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU;
          this.streak(x + Math.cos(a) * 26, y + Math.sin(a) * 26, a + Math.PI, 18, hero, 3, 9);
        }
        this.ring(x, y, hero, 30);
        this.catchPulse = 1;
        break;
      }
      case "slash":
        this.arc(x + facing * 16, y - 38, facing, hero, 62);
        this.burstDir(x + facing * 40, y - 38, facing > 0 ? -0.2 : Math.PI + 0.2, 0.9, 7, hero, 4.2, { gravity: 0.06 });
        break;
      case "enemySlash": {
        const enemy = game.enemies.find((e) => e.id === event.id);
        const dir = enemy?.facing ?? 1;
        this.arc(x + dir * 16, y - 57, dir, "214,58,31", 58);
        this.burstDir(x + dir * 40, y - 57, dir > 0 ? -0.2 : Math.PI + 0.2, 0.9, 6, "214,58,31", 4, { gravity: 0.06 });
        break;
      }
      case "glassBreak":
        this.burst(x, y, 24, "140,160,155", 6.5, { shape: "shard", size: 4.5, gravity: 0.42 });
        this.burst(x, y, 8, "244,245,238", 4.5, { shape: "shard", size: 3.2, gravity: 0.38, delay: 2 });
        this.burst(x, y, 8, "27,30,34", 3.5, { shape: "shard", size: 3, delay: 1 });
        for (let i = 0; i < 5; i++) {
          this.streak(x, y, Math.random() * TAU, 26 + Math.random() * 18, "140,160,155", 3.4, 9);
        }
        this.ring(x, y, "140,160,155", 40);
        this.shake = Math.max(this.shake, 2.4);
        break;
      case "enemyDie":
        this.burst(x, y - 46, 26, "214,58,31", 7, { gravity: 0.3 });
        this.burst(x, y - 46, 12, "242,179,61", 4.4, { shape: "shard", size: 4, delay: 1 });
        this.burst(x, y - 46, 10, "27,30,34", 3.4, { shape: "shard", size: 3.4, delay: 3 });
        this.ring(x, y - 46, "214,58,31", 58);
        this.ring(x, y - 46, "242,179,61", 40, 4);
        this.shake = Math.max(this.shake, 3.2);
        break;
      case "land": {
        // Heavier falls land heavier: dust thrown sideways, squash, and
        // only a truly long drop moves the camera.
        const fall = clamp(this.prevVy / 26, 0.25, 1.3);
        this.dust(x, y - 2, Math.round(5 + fall * 6), 36, 0);
        this.burstDir(x - 14, y - 3, Math.PI - 0.25, 0.5, 3, "120,124,114", 3 * fall, { gravity: 0.3, size: 1.8 });
        this.burstDir(x + 14, y - 3, 0.25, 0.5, 3, "120,124,114", 3 * fall, { gravity: 0.3, size: 1.8 });
        this.squash = Math.max(this.squash, 0.55 * fall);
        if (fall > 0.95) this.shake = Math.max(this.shake, 1.6);
        break;
      }
      case "jump":
        this.dust(x, y - 2, 5, 24, 0);
        this.squash = Math.min(this.squash, -0.45);
        break;
      case "doubleJump":
        // A second foothold drawn in the air: two rings, lines kicked down.
        this.ring(x, y - 8, hero, 36);
        this.ring(x, y - 8, hero, 24, 3);
        for (let i = 0; i < 5; i++) {
          this.streak(x + (i - 2) * 11, y - 4, Math.PI / 2 + (i - 2) * 0.22, 24, hero, 2.6, 9);
        }
        this.burst(x, y - 6, 7, hero, 3, { gravity: 0.05 });
        this.squash = Math.min(this.squash, -0.6);
        break;
      case "switchActivate":
        this.burst(x + 15, y + 15, 14, "10,124,66", 4.5, { gravity: 0.08 });
        this.ring(x + 15, y + 15, "10,124,66", 46);
        this.ring(x + 15, y + 15, "10,124,66", 30, 4);
        for (let i = 0; i < 3; i++) {
          this.streak(x + 15 + (i - 1) * 12, y + 6, -Math.PI / 2, 22, "10,124,66", 2.2, 11);
        }
        break;
      case "doorCamera":
        this.ring(x, y, "217,142,0", 44);
        break;
      case "doorOpening":
        this.dust(x, y + 42, 12, 76, 0);
        this.burstDir(x, y + 40, -Math.PI / 2, 1.6, 6, "120,124,114", 2.6, { gravity: 0.3, size: 2 });
        this.shake = Math.max(this.shake, 1.8);
        break;
      case "doorOpen":
        this.burst(x, y, 12, "10,124,66", 3.2, { gravity: 0.05 });
        this.ring(x, y, "10,124,66", 52);
        for (let i = 0; i < 3; i++) {
          this.streak(x + (i - 1) * 16, y + 30, -Math.PI / 2, 26, "10,124,66", 2.2, 12);
        }
        break;
      case "bonusAim":
        this.burst(x + 45, y - 40, 18, "43,63,160", 4, { gravity: -0.04 });
        this.ring(x + 45, y - 40, "43,63,160", 52);
        this.ring(x + 45, y - 40, "43,63,160", 34, 4);
        break;
      case "bonusShield":
        this.burst(x + 45, y - 40, 18, "10,124,66", 4, { gravity: -0.04 });
        this.ring(x + 45, y - 40, "10,124,66", 52);
        this.ring(x + 45, y - 40, "10,124,66", 34, 4);
        break;
      case "shieldBlock":
        this.ring(x, y - 38, "10,124,66", 64);
        this.ring(x, y - 38, "10,124,66", 44, 3);
        this.burst(x, y - 38, 12, "47,163,92", 4.5, { gravity: 0.05 });
        this.shake = Math.max(this.shake, 2.2);
        break;
      case "playerHurt":
        this.burst(x, y - 40, 18, "214,58,31", 5.5, { gravity: 0.25 });
        this.flash = 0.26;
        this.flashColor = "214,58,31";
        this.shake = Math.max(this.shake, 4.5);
        break;
      case "playerDie":
        this.burst(x, y - 40, 36, hero, 7, { gravity: 0.12 });
        this.burst(x, y - 40, 12, "27,30,34", 4, { shape: "shard", size: 3.6, delay: 2 });
        this.ring(x, y - 40, "214,58,31", 76);
        this.ring(x, y - 40, hero, 50, 5);
        this.flash = 0.32;
        this.flashColor = "214,58,31";
        this.shake = Math.max(this.shake, 5.5);
        break;
      case "goal": {
        // Release, not fanfare: the fog starts lifting (see fogClear),
        // green and paper lines rise through the gate, rings open slowly.
        this.fogClearing = true;
        for (let i = 0; i < 14; i++) {
          this.streak(
            x + 12 + Math.random() * 66,
            y + 62 - Math.random() * 34,
            -Math.PI / 2 + (Math.random() - 0.5) * 0.35,
            20 + Math.random() * 22,
            i % 3 === 0 ? "244,245,238" : "10,124,66",
            2.6, 26,
          );
        }
        this.burst(x + 45, y + 45, 18, "10,124,66", 5, { gravity: 0.1 });
        this.burst(x + 45, y + 45, 10, "217,142,0", 4, { gravity: 0.14, delay: 3 });
        this.ring(x + 45, y + 45, "10,124,66", 86);
        this.ring(x + 45, y + 45, "10,124,66", 58, 6);
        this.flash = 0.18;
        this.flashColor = "244,245,238";
        break;
      }
      default:
        break;
    }
  }

  /** Advance by a fraction of a 30fps step (render-rate independent). */
  update(steps: number): void {
    const dt = clamp(steps, 0, 3);
    if (dt <= 0) return;
    for (const p of this.items) {
      if (p.delay > 0) {
        p.delay -= dt;
        continue;
      }
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.vx *= Math.pow(p.drag, dt);
      p.vy *= Math.pow(p.drag, dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rotation += p.spin * dt;
    }
    this.items = this.items.filter((p) => p.life > 0);
    this.shake *= Math.pow(0.82, dt);
    if (this.shake < 0.05) this.shake = 0;
    this.flash *= Math.pow(0.86, dt);
    if (this.flash < 0.01) this.flash = 0;
    this.squash *= Math.pow(0.78, dt);
    if (Math.abs(this.squash) < 0.02) this.squash = 0;
    this.catchPulse *= Math.pow(0.82, dt);
    if (this.catchPulse < 0.02) this.catchPulse = 0;
    if (this.fogClearing && this.fogClear < 1) {
      // About a second and a half of lifting, easing out.
      this.fogClear = Math.min(1, this.fogClear + dt * 0.022 * (1.15 - this.fogClear));
    }
  }

  draw(ctx: CanvasRenderingContext2D, camX: number, camY: number): void {
    ctx.lineCap = "round";
    for (const p of this.items) {
      if (p.delay > 0) continue;
      const t = clamp(p.life / p.maxLife, 0, 1);
      const sx = p.x - camX;
      const sy = p.y - camY;
      if (sx < -90 || sx > VIEW_W + 90 || sy < -90 || sy > VIEW_H + 90) continue;
      if (p.shape === "ring") {
        const r = p.size * (1.15 - t * 0.85);
        ctx.strokeStyle = `rgba(${p.color},${(t * 0.8).toFixed(3)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, TAU);
        ctx.stroke();
      } else if (p.shape === "ghost") {
        // Disc afterimage: the ring and one tick, fading where it was.
        ctx.strokeStyle = `rgba(${p.color},${(t * 0.5).toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(sx, sy, p.size * (0.8 + t * 0.2), 0, TAU);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx + Math.cos(p.rotation) * p.size * 0.35, sy + Math.sin(p.rotation) * p.size * 0.35);
        ctx.lineTo(sx + Math.cos(p.rotation) * p.size * 0.9, sy + Math.sin(p.rotation) * p.size * 0.9);
        ctx.stroke();
      } else if (p.shape === "streak") {
        const len = p.size * (0.35 + t * 0.65);
        ctx.strokeStyle = `rgba(${p.color},${(t * 0.75).toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - Math.cos(p.rotation) * len, sy - Math.sin(p.rotation) * len);
        ctx.stroke();
      } else if (p.shape === "arc") {
        // Two flat arcs sweeping open: the cut itself, then its echo.
        const open = 1 - t;
        for (const [scale, alpha, width] of [[1, 0.85, 7], [0.78, 0.4, 4]] as const) {
          ctx.strokeStyle = `rgba(${p.color},${(t * alpha).toFixed(3)})`;
          ctx.lineWidth = width;
          ctx.beginPath();
          const r = p.size * scale * (0.72 + open * 0.38);
          if (p.rotation > 0) ctx.arc(sx, sy, r, -1.25 + open * 0.5, 0.85 - open * 0.2);
          else ctx.arc(sx, sy, r, Math.PI - 0.85 + open * 0.2, Math.PI + 1.25 - open * 0.5);
          ctx.stroke();
        }
      } else if (p.shape === "dust") {
        ctx.fillStyle = `rgba(${p.color},${(t * 0.24).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, p.size * (1.6 - t * 0.6), 0, TAU);
        ctx.fill();
      } else if (p.shape === "dot") {
        ctx.fillStyle = `rgba(${p.color},${(t * 0.55).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, p.size * t, 0, TAU);
        ctx.fill();
      } else if (p.shape === "shard") {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(p.rotation);
        ctx.fillStyle = `rgba(${p.color},${(0.25 + t * 0.65).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(-p.size, p.size * 0.6);
        ctx.lineTo(p.size, p.size * 0.35);
        ctx.lineTo(0, -p.size);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        ctx.strokeStyle = `rgba(${p.color},${t.toFixed(3)})`;
        ctx.lineWidth = Math.max(1, p.size * 0.55);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - p.vx * 1.7, sy - p.vy * 1.7);
        ctx.stroke();
      }
    }
  }
}

// ------------------------------------------------------------------- helpers

/**
 * Palette: an evacuation-route diagram printed on enamel plates.
 * Signal colours keep one meaning each — green is the exit and everything
 * already made safe, vermilion is the enemy and danger, amber is a switch
 * or door that still needs attention, ultramarine is the hero and the
 * hero's disc. See docs/art-direction.md.
 */
const ENAMEL = "#e3e5da";
const ENAMEL_DIM = "#d4d7cb";
const ENAMEL_MID = "#bfc4b4";
const PAPER = "#f4f5ee";
const INK = "#1b1e22";
const INK_DARK = "#141619";
const INK_SOFT = "#3b4048";
const EXIT_GREEN = "#0a7c42";
const EXIT_GREEN_LIGHT = "#2fa35c";
const VERMILION = "#d63a1f";
const VERMILION_DARK = "#9e2a16";
const VERMILION_LIGHT = "#e86a4a";
const AMBER = "#d98e00";
const AMBER_LIGHT = "#f2b33d";
const ULTRAMARINE = "#2b3fa0";
const ULTRAMARINE_DARK = "#1d2c73";
const ULTRAMARINE_LIGHT = "#5b6fc4";

const FONT_JP =
  '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif';
const FONT_DISPLAY = `Archivo, ${FONT_JP}`;

/** A flat enamel plate: square corners, one fill, one ink edge. */
function plate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  edge: string = INK,
  edgeWidth = 2.5,
): void {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = edge;
  ctx.lineWidth = edgeWidth;
  ctx.strokeRect(x + edgeWidth / 2, y + edgeWidth / 2, w - edgeWidth, h - edgeWidth);
}

export function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  filled: boolean,
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const radius = i % 2 === 0 ? r : r * 0.45;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = filled ? AMBER : ENAMEL;
  ctx.fill();
  ctx.strokeStyle = filled ? INK : "rgba(27,30,34,0.45)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/** One flat line. Nothing in this renderer glows. */
function flatLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width = 2,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "square";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function decorRect(d: DecorCell): { x: number; y: number; w: number; h: number } {
  return {
    x: (d.cell[0] + d.reg[0]) * 90,
    y: (d.cell[1] + d.reg[2]) * 90,
    w: (d.reg[1] - d.reg[0] + 1) * 90,
    h: (d.reg[3] - d.reg[2] + 1) * 90,
  };
}

// ---------------------------------------------------------------- background

function drawSky(ctx: CanvasRenderingContext2D, reverse: boolean): void {
  ctx.fillStyle = reverse ? INK_DARK : ENAMEL;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
}

/** One background tile: flat city silhouettes, one step darker than the sky. */
function drawBgTile(
  ctx: CanvasRenderingContext2D,
  d: DecorCell,
  sx: number,
  sy: number,
  w: number,
  h: number,
  layer: "bg1" | "bg2",
  reverse: boolean,
): void {
  const seed = hashString(d.assetId);
  const base = reverse
    ? layer === "bg2"
      ? "#1e2126"
      : "#262a31"
    : layer === "bg2"
      ? ENAMEL_DIM
      : ENAMEL_MID;
  const windowColor = reverse ? "rgba(244,245,238,0.16)" : "rgba(244,245,238,0.45)";
  const towers = 3 + Math.floor(seed * 3);
  for (let i = 0; i < towers; i++) {
    const t = hash2(Math.floor(seed * 997), i);
    const tw = (w / towers) * (0.55 + t * 0.5);
    const tx = sx + (i / towers) * w + t * 18;
    const th = h * (0.42 + hash2(i, Math.floor(seed * 331)) * 0.52);
    const ty = sy + h - th;
    ctx.fillStyle = base;
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillRect(tx + tw * 0.18, ty - 14, tw * 0.64, 14);
    flatLine(ctx, tx + tw / 2, ty - 14, tx + tw / 2, ty - 40 - t * 26, base, 3);
    const cols = Math.max(2, Math.floor(tw / 26));
    const rows = Math.max(3, Math.floor(th / 34));
    ctx.fillStyle = windowColor;
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        if (hash2(Math.floor(tx) + cx * 17, Math.floor(ty) + cy * 29) > 0.7) {
          ctx.fillRect(tx + 7 + cx * ((tw - 14) / cols), ty + 12 + cy * ((th - 24) / rows), 4, 6);
        }
      }
    }
  }
}

function drawParallaxLayer(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  layer: "bg1" | "bg2",
): void {
  const factorX = layer === "bg2" ? 0.28 : 0.48;
  const factorY = layer === "bg2" ? 0.18 : 0.34;
  const tiles = game.data.decor.filter((d) => d.layer === layer);
  if (tiles.length === 0) {
    const offset = -((camX * factorX) % 180);
    for (let i = -1; i < 6; i++) {
      const seedIndex = Math.floor(camX * factorX / 180) + i;
      const h = 150 + hash2(seedIndex, layer === "bg2" ? 3 : 5) * 220;
      const x = offset + i * 180;
      ctx.fillStyle = game.reverse
        ? layer === "bg2"
          ? "#1e2126"
          : "#262a31"
        : layer === "bg2"
          ? ENAMEL_DIM
          : ENAMEL_MID;
      ctx.fillRect(x, VIEW_H - h, 128, h);
      ctx.fillStyle = game.reverse ? "rgba(244,245,238,0.16)" : "rgba(244,245,238,0.45)";
      for (let wy = 0; wy < 6; wy++) {
        for (let wx = 0; wx < 4; wx++) {
          if (hash2(seedIndex * 31 + wx, wy * 7) > 0.6) {
            ctx.fillRect(x + 14 + wx * 28, VIEW_H - h + 18 + wy * 34, 6, 8);
          }
        }
      }
    }
    return;
  }
  for (const d of tiles) {
    const rect = decorRect(d);
    const sx = rect.x - camX * factorX - (1 - factorX) * 120;
    const sy = rect.y - camY * factorY;
    if (sx + rect.w < -80 || sx > VIEW_W + 80 || sy + rect.h < -120 || sy > VIEW_H + 80) continue;
    drawBgTile(ctx, d, sx, sy, rect.w, rect.h, layer, game.reverse);
  }
}


/** Flat translucent fog bands. They drift slowly and never cover the
 *  playfield centre at full strength, so signals stay readable. */
function drawFog(
  ctx: CanvasRenderingContext2D,
  reverse: boolean,
  camX: number,
  frame: number,
  strength: number,
): void {
  const bands = 5;
  for (let i = 0; i < bands; i++) {
    const speed = 0.12 + i * 0.05;
    const drift = (frame * speed + i * 260 - camX * (0.1 + i * 0.04)) % 1100;
    const cx = drift - 175;
    const cy = 60 + i * 105 + Math.sin(frame * 0.008 + i * 1.7) * 10;
    const rx = 300 + (i % 3) * 90;
    const ry = 26 + (i % 2) * 14;
    ctx.save();
    ctx.globalAlpha = strength * (reverse ? 0.17 : 0.20);
    ctx.fillStyle = reverse ? "#9aa3ad" : PAPER;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    ctx.ellipse(cx + rx * 0.55, cy + 8, rx * 0.6, ry * 0.8, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
}

/** Cracks and stains on a background surface, seeded so they never move. */
function drawDecay(
  ctx: CanvasRenderingContext2D,
  seed: number,
  sx: number,
  sy: number,
  w: number,
  h: number,
  reverse: boolean,
): void {
  const line = reverse ? "rgba(244,245,238,0.14)" : "rgba(27,30,34,0.22)";
  const stain = reverse ? "rgba(0,0,0,0.25)" : "rgba(27,30,34,0.10)";
  // A branching crack from a seeded point.
  let x = sx + w * (0.2 + hash2(seed, 41) * 0.6);
  let y = sy + h * 0.08;
  ctx.strokeStyle = line;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i < 5; i++) {
    x += (hash2(seed, 50 + i) - 0.5) * 34;
    y += h * (0.1 + hash2(seed, 60 + i) * 0.12);
    ctx.lineTo(x, y);
    if (i === 2) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + (hash2(seed, 70) - 0.5) * 60, y + h * 0.14);
      ctx.moveTo(x, y);
    }
  }
  ctx.stroke();
  // Damp stains creeping from the bottom edge.
  ctx.fillStyle = stain;
  for (let i = 0; i < 3; i++) {
    const sw = w * (0.14 + hash2(seed, 80 + i) * 0.2);
    const sh = h * (0.1 + hash2(seed, 90 + i) * 0.22);
    const stx = sx + hash2(seed, 100 + i) * Math.max(1, w - sw);
    ctx.beginPath();
    ctx.ellipse(stx + sw / 2, sy + h, sw / 2, sh, 0, Math.PI, TAU);
    ctx.fill();
  }
}

/** A broken window: frame, missing panes, one jagged shard left. */
function drawBrokenWindow(
  ctx: CanvasRenderingContext2D,
  seed: number,
  sx: number,
  sy: number,
  w: number,
  h: number,
  reverse: boolean,
): void {
  const frameCol = reverse ? "#2c313a" : ENAMEL_MID;
  const pane = reverse ? "rgba(154,163,173,0.20)" : "rgba(244,245,238,0.55)";
  ctx.fillStyle = frameCol;
  ctx.fillRect(sx, sy, w, h);
  const cols = 2;
  const rows = 3;
  const pw = (w - 12) / cols;
  const ph = (h - 12) / rows;
  for (let cx = 0; cx < cols; cx++) {
    for (let cy = 0; cy < rows; cy++) {
      const px = sx + 6 + cx * pw;
      const py = sy + 6 + cy * ph;
      const roll = hash2(seed, cx * 7 + cy * 13);
      if (roll < 0.35) {
        // Missing pane: dark hole with a jagged shard.
        ctx.fillStyle = reverse ? "#0c0e10" : "#565d52";
        ctx.fillRect(px, py, pw - 3, ph - 3);
        ctx.fillStyle = pane;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + (pw - 3) * (0.3 + roll), py);
        ctx.lineTo(px, py + (ph - 3) * 0.55);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillStyle = pane;
        ctx.fillRect(px, py, pw - 3, ph - 3);
        if (roll > 0.8) {
          flatLine(ctx, px + 3, py + ph - 6, px + pw - 8, py + 4, frameCol, 1.4);
        }
      }
    }
  }
}

/** A fallen chair silhouette, kept low-contrast so it reads as scenery. */
function drawFallenChair(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  reverse: boolean,
  flip: boolean,
): void {
  const col = reverse ? "#2c313a" : ENAMEL_MID;
  ctx.save();
  ctx.translate(sx, sy);
  if (flip) ctx.scale(-1, 1);
  ctx.strokeStyle = col;
  ctx.lineWidth = 5;
  ctx.lineCap = "square";
  ctx.beginPath();
  // Seat tipped over, backrest on the floor, legs in the air.
  ctx.moveTo(-26, 0);
  ctx.lineTo(10, -4);
  ctx.lineTo(30, -26);
  ctx.moveTo(10, -4);
  ctx.lineTo(16, -34);
  ctx.moveTo(-14, -2);
  ctx.lineTo(-20, -30);
  ctx.moveTo(2, -3);
  ctx.lineTo(2, -30);
  ctx.stroke();
  ctx.restore();
}

/** A cable hanging from above with a dead lamp at the end. */
function drawHangingCable(
  ctx: CanvasRenderingContext2D,
  seed: number,
  sx: number,
  sy: number,
  reverse: boolean,
  frame: number,
): void {
  const col = reverse ? "#3a4048" : "#8b9182";
  const sway = Math.sin(frame * 0.02 + seed * 12) * 4;
  const len = 70 + hash2(seed, 7) * 60;
  ctx.strokeStyle = col;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.quadraticCurveTo(sx + sway, sy + len * 0.6, sx + sway * 1.6, sy + len);
  ctx.stroke();
  const lx = sx + sway * 1.6;
  const ly = sy + len;
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.moveTo(lx - 13, ly + 14);
  ctx.lineTo(lx - 5, ly);
  ctx.lineTo(lx + 5, ly);
  ctx.lineTo(lx + 13, ly + 14);
  ctx.closePath();
  ctx.fill();
  // The lamp is dead: a dull disc, no light.
  ctx.fillStyle = reverse ? "#565d66" : ENAMEL_DIM;
  ctx.beginPath();
  ctx.arc(lx, ly + 17, 4, 0, TAU);
  ctx.fill();
}

const midgroundCache = new Map<string, HTMLCanvasElement>();

/**
 * Midground building row, pre-rendered once per side (normal/reverse)
 * into a tile and blitted with parallax, so heavy levels stay cheap.
 */
function drawMidground(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
): void {
  const key = game.reverse ? "reverse" : "normal";
  let tile = midgroundCache.get(key);
  if (!tile) {
    tile = document.createElement("canvas");
    tile.width = 900;
    tile.height = VIEW_H;
    const tctx = tile.getContext("2d");
    if (!tctx) return;
    const base = game.reverse ? "#20242b" : "#c9cdc0";
    for (let i = 0; i < 5; i++) {
      const bw = 130 + hash2(i, 21) * 90;
      const bh = 240 + hash2(i, 22) * 240;
      const bx = i * 190 + hash2(i, 23) * 30;
      const by = VIEW_H - bh;
      tctx.fillStyle = base;
      tctx.fillRect(bx, by, bw, bh);
      // Broken roofline.
      tctx.fillRect(bx + bw * 0.15, by - 16, bw * 0.4, 16);
      if (hash2(i, 24) > 0.5) tctx.fillRect(bx + bw * 0.7, by - 30, 8, 30);
      // A few broken windows, most panes dark.
      for (let wy = 0; wy < 5; wy++) {
        for (let wx = 0; wx < 3; wx++) {
          if (hash2(i * 31 + wx, wy * 17) < 0.45) continue;
          const px = bx + 16 + wx * ((bw - 32) / 3);
          const py = by + 24 + wy * ((bh - 48) / 5);
          drawBrokenWindow(tctx, i * 100 + wx * 7 + wy, px, py, 26, 38, game.reverse);
        }
      }
      drawDecay(tctx, i * 37 + 5, bx, by, bw, bh, game.reverse);
    }
    midgroundCache.set(key, tile);
  }
  const factor = 0.62;
  const offset = -(((camX * factor) % 900) + 900) % 900;
  const yOff = clamp(-camY * 0.08, -30, 30);
  ctx.save();
  ctx.globalAlpha = game.reverse ? 0.9 : 0.55;
  for (let x = offset - 900; x < VIEW_W; x += 900) {
    ctx.drawImage(tile, x, yOff + 40);
  }
  ctx.restore();
}

/** In-world decoration behind (depth<0) and in front of (depth>0) the action. */
function drawDecor(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  front: boolean,
  frame: number,
): void {
  const dim = game.reverse ? "#22262d" : ENAMEL_DIM;
  const mid = game.reverse ? "#2c313a" : ENAMEL_MID;
  for (const d of game.data.decor) {
    if (d.layer !== "cells") continue;
    if (front ? d.depth <= 0 : d.depth > 0) continue;
    const rect = decorRect(d);
    const sx = rect.x - camX;
    const sy = rect.y - camY;
    if (sx + rect.w < -40 || sx > VIEW_W + 40 || sy + rect.h < -40 || sy > VIEW_H + 40) continue;
    const seed = hashString(d.assetId + d.id);
    const isReflection = d.assetId.includes("Reflet");
    if (isReflection) {
      ctx.save();
      ctx.globalAlpha = front ? 0.35 : 0.6;
      ctx.fillStyle = mid;
      for (let i = 0; i < 7; i++) {
        const lx = sx + ((i + hash2(i, Math.floor(seed * 100))) / 7) * rect.w;
        const wobble = Math.sin(frame * 0.09 + i * 1.3 + seed * 9) * 3;
        ctx.fillRect(lx + wobble, sy, 2.4, rect.h * (0.5 + hash2(i, 3) * 0.5));
      }
      ctx.restore();
      continue;
    }
    const variant = Math.floor(seed * 5);
    ctx.save();
    if (front) {
      ctx.globalAlpha = 0.1;
      ctx.strokeStyle = game.reverse ? PAPER : INK;
      ctx.lineWidth = 3;
      if (variant % 2 === 0) {
        ctx.strokeRect(sx + 4, sy + 4, Math.min(rect.w - 8, 84), rect.h - 8);
      } else {
        ctx.beginPath();
        ctx.moveTo(sx + 6, sy + rect.h - 6);
        ctx.lineTo(sx + 6, sy + 6);
        ctx.lineTo(sx + Math.min(rect.w - 6, 70), sy + 6);
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }
    if (variant === 0) {
      const w = Math.min(64, rect.w * 0.7);
      const x = sx + (rect.w - w) / 2;
      const h = Math.min(rect.h, 150);
      drawBrokenWindow(ctx, Math.floor(seed * 997), x, sy, w, h, game.reverse);
      drawDecay(ctx, Math.floor(seed * 613), sx, sy, rect.w, rect.h, game.reverse);
    } else if (variant === 1) {
      ctx.strokeStyle = mid;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(sx + 12, sy + rect.h);
      ctx.lineTo(sx + 12, sy + rect.h * 0.32);
      ctx.quadraticCurveTo(sx + rect.w / 2, sy - rect.h * 0.08, sx + rect.w - 12, sy + rect.h * 0.32);
      ctx.lineTo(sx + rect.w - 12, sy + rect.h);
      ctx.stroke();
      ctx.fillStyle = dim;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(sx + 18, sy + rect.h * 0.3, rect.w - 36, rect.h * 0.7);
      ctx.globalAlpha = 1;
      drawDecay(ctx, Math.floor(seed * 389), sx, sy, rect.w, rect.h, game.reverse);
      drawFallenChair(ctx, sx + rect.w / 2, sy + rect.h - 4, game.reverse, seed > 0.5);
    } else if (variant === 2) {
      ctx.fillStyle = dim;
      ctx.fillRect(sx + 6, sy + 10, rect.w - 12, Math.min(rect.h - 20, 150));
      ctx.strokeStyle = mid;
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 6, sy + 10, rect.w - 12, Math.min(rect.h - 20, 150));
      ctx.fillStyle = mid;
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(sx + 20, sy + 34 + i * 18, rect.w - 40, 7);
      }
      // Dead indicator lamps: dull, never a signal colour.
      ctx.fillStyle = game.reverse ? "#454c56" : "#a8ad9e";
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(sx + 24 + i * 18, sy + 24, 4, 0, TAU);
        ctx.fill();
      }
      drawDecay(ctx, Math.floor(seed * 271), sx, sy, rect.w, Math.min(rect.h, 170), game.reverse);
    } else if (variant === 3) {
      ctx.strokeStyle = mid;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(sx, sy + rect.h);
      ctx.lineTo(sx + rect.w, sy);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + rect.w, sy + rect.h);
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 2, sy + 2, rect.w - 4, rect.h - 4);
    } else {
      drawHangingCable(ctx, seed, sx + rect.w / 2, sy, game.reverse, frame);
      if (seed > 0.4) {
        drawFallenChair(ctx, sx + rect.w * 0.3, sy + rect.h - 4, game.reverse, seed > 0.7);
      }
    }
    ctx.restore();
  }
}

// ------------------------------------------------------------------- terrain

const solidIndexCache = new WeakMap<GameState, Map<string, SolidState>>();

function solidAt(game: GameState, cellX: number, cellY: number): SolidState | undefined {
  let index = solidIndexCache.get(game);
  if (!index) {
    index = new Map();
    for (const s of game.solids) index.set(`${s.cell[0]},${s.cell[1]}`, s);
    solidIndexCache.set(game, index);
  }
  const found = index.get(`${cellX},${cellY}`);
  return found && !found.broken ? found : undefined;
}

function drawSolid(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  s: SolidState,
  camX: number,
  camY: number,
): void {
  const x = s.x - camX;
  const y = s.y - camY;
  if (x + s.w < -20 || x > VIEW_W + 20 || y + s.h < -20 || y > VIEW_H + 20) return;
  const glass = s.breakable;
  const isPlatform = s.kind.includes("platform");
  const topExposed = !solidAt(game, s.cell[0], s.cell[1] - 1);
  const bottomExposed = !solidAt(game, s.cell[0], s.cell[1] + 1);
  const leftExposed = !solidAt(game, s.cell[0] - 1, s.cell[1]);
  const rightExposed = !solidAt(game, s.cell[0] + 1, s.cell[1]);
  const block = game.reverse ? "#454b54" : INK;
  const edge = game.reverse ? ENAMEL : PAPER;

  if (glass) {
    // A pane, not a block: pale flat fill, an ink frame, one diagonal
    // reflection band, and a fracture web from an off-centre impact point.
    const seed = hashString(s.id);
    ctx.fillStyle = game.reverse ? "rgba(90,112,106,0.55)" : "rgba(185,200,196,0.6)";
    ctx.fillRect(x, y, s.w, s.h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, s.w, s.h);
    ctx.clip();
    ctx.fillStyle = "rgba(244,245,238,0.4)";
    ctx.beginPath();
    ctx.moveTo(x + s.w * 0.08, y + s.h);
    ctx.lineTo(x + s.w * 0.42, y);
    ctx.lineTo(x + s.w * 0.62, y);
    ctx.lineTo(x + s.w * 0.28, y + s.h);
    ctx.closePath();
    ctx.fill();
    const ix = x + s.w * (0.24 + seed * 0.2);
    const iy = y + s.h * (0.3 + hash2(Math.floor(seed * 997), 5) * 0.25);
    const spokes = 7;
    const spokeEnds: [number, number][] = [];
    ctx.strokeStyle = game.reverse ? "rgba(244,245,238,0.6)" : "rgba(27,30,34,0.55)";
    for (let i = 0; i < spokes; i++) {
      const jitter = (hash2(i * 13 + 1, Math.floor(seed * 331)) - 0.5) * 0.55;
      const angle = (i / spokes) * TAU + seed * 2.1 + jitter;
      const reach = (0.34 + hash2(i * 7 + 3, Math.floor(seed * 771)) * 0.62) *
        Math.min(s.w, s.h);
      const mx = ix + Math.cos(angle + jitter * 0.7) * reach * 0.52;
      const my = iy + Math.sin(angle + jitter * 0.7) * reach * 0.52;
      const ex = ix + Math.cos(angle) * reach;
      const ey = iy + Math.sin(angle) * reach;
      spokeEnds.push([ex, ey]);
      ctx.lineWidth = i % 3 === 0 ? 1.6 : 1.1;
      ctx.beginPath();
      ctx.moveTo(ix, iy);
      ctx.lineTo(mx, my);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      if (reach > Math.min(s.w, s.h) * 0.62) {
        const branch = angle + (hash2(i, 9) > 0.5 ? 0.62 : -0.62);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + Math.cos(branch) * reach * 0.3, my + Math.sin(branch) * reach * 0.3);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = game.reverse ? "rgba(244,245,238,0.4)" : "rgba(27,30,34,0.4)";
    ctx.lineWidth = 1.1;
    for (const ringScale of [0.42, 0.72]) {
      ctx.beginPath();
      for (let i = 0; i < spokes; i++) {
        const end = spokeEnds[i] as [number, number];
        const px = ix + (end[0] - ix) * ringScale;
        const py = iy + (end[1] - iy) * ringScale;
        if (i === 0) ctx.moveTo(px, py);
        else if (hash2(i, ringScale > 0.5 ? 17 : 19) > 0.22) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      }
      ctx.stroke();
    }
    ctx.fillStyle = game.reverse ? PAPER : INK;
    ctx.beginPath();
    ctx.arc(ix, iy, 2.6, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = game.reverse ? ENAMEL : INK;
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, s.w - 3, s.h - 3);
    if (topExposed) {
      ctx.fillStyle = edge;
      ctx.fillRect(x, y, s.w, 6);
      flatLine(ctx, x, y + 6, x + s.w, y + 6, game.reverse ? ENAMEL : INK, 2);
    }
    return;
  }

  if (isPlatform) {
    const hanging = s.kind === "platform-bottom";
    ctx.fillStyle = block;
    ctx.fillRect(x, y, s.w, s.h);
    ctx.fillStyle = edge;
    ctx.fillRect(x, y, s.w, 7);
    ctx.strokeStyle = game.reverse ? "rgba(227,229,218,0.75)" : "rgba(244,245,238,0.8)";
    ctx.lineWidth = 3;
    const cx = x + s.w / 2;
    const cy = y + s.h * 0.62;
    ctx.beginPath();
    if (hanging) {
      ctx.moveTo(cx - 11, cy - 6);
      ctx.lineTo(cx, cy + 6);
      ctx.lineTo(cx + 11, cy - 6);
    } else {
      ctx.moveTo(cx - 11, cy + 6);
      ctx.lineTo(cx, cy - 6);
      ctx.lineTo(cx + 11, cy + 6);
    }
    ctx.stroke();
    ctx.strokeStyle = block;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x + 12, y + s.h + 8);
    ctx.lineTo(x + 24, y + s.h);
    ctx.moveTo(x + s.w - 12, y + s.h + 8);
    ctx.lineTo(x + s.w - 24, y + s.h);
    ctx.stroke();
    return;
  }

  // Solid block: an ink mass. Only exposed edges get a pale line, and the
  // walking surface gets the pale band.
  ctx.fillStyle = block;
  ctx.fillRect(x, y, s.w, s.h);
  ctx.strokeStyle = game.reverse ? "rgba(227,229,218,0.1)" : "rgba(244,245,238,0.08)";
  ctx.lineWidth = 1.4;
  ctx.strokeRect(x + 6, y + 6, s.w - 12, s.h - 12);
  if (topExposed) {
    ctx.fillStyle = edge;
    ctx.fillRect(x, y, s.w, 7);
  }
  const sideEdge = game.reverse ? "rgba(227,229,218,0.55)" : "rgba(244,245,238,0.5)";
  if (bottomExposed && !topExposed) {
    flatLine(ctx, x, y + s.h - 1.5, x + s.w, y + s.h - 1.5, sideEdge, 3);
  }
  if (leftExposed) flatLine(ctx, x + 1.5, y, x + 1.5, y + s.h, sideEdge, 3);
  if (rightExposed) flatLine(ctx, x + s.w - 1.5, y, x + s.w - 1.5, y + s.h, sideEdge, 3);
}

function drawDoor(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  frame: number,
): void {
  for (const door of game.doors) {
    const x = door.x - camX;
    const y = door.y - camY;
    if (x + door.w < -30 || x > VIEW_W + 30 || y + door.h < -30 || y > VIEW_H + 30) continue;
    const progress =
      door.state === "open" ? 1 : door.state === "opening" ? clamp(door.timer / 11, 0, 1) : 0;
    ctx.fillStyle = "#101214";
    ctx.fillRect(x, y, door.w, door.h);
    if (progress > 0) {
      ctx.fillStyle = `rgba(10,124,66,${(0.22 * progress).toFixed(3)})`;
      ctx.fillRect(x, y, door.w, door.h);
    }
    ctx.fillStyle = INK;
    ctx.fillRect(x - 7, y - 7, door.w + 14, 8);
    ctx.fillRect(x - 7, y + door.h - 1, door.w + 14, 8);
    ctx.fillRect(x - 7, y - 7, 8, door.h + 14);
    ctx.fillRect(x + door.w - 1, y - 7, 8, door.h + 14);
    // Sliding panels: amber with ink hazard stripes.
    const panelW = (door.w / 2) * (1 - progress);
    for (const side of [0, 1] as const) {
      const px = side === 0 ? x : x + door.w - panelW;
      if (panelW < 2) continue;
      ctx.fillStyle = AMBER;
      ctx.fillRect(px, y, panelW, door.h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, y, panelW, door.h);
      ctx.clip();
      ctx.fillStyle = INK;
      for (let i = -2; i < 7; i++) {
        ctx.beginPath();
        const sx = px + i * 22;
        ctx.moveTo(sx, y + door.h);
        ctx.lineTo(sx + 11, y + door.h);
        ctx.lineTo(sx + 11 + door.h * 0.42, y);
        ctx.lineTo(sx + door.h * 0.42, y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, y + 1, panelW - 2, door.h - 2);
    }
    // Status lamp: vermilion closed, blinking amber while it moves,
    // green once open. Flat, with an ink ring.
    const lamp =
      door.state === "open"
        ? EXIT_GREEN_LIGHT
        : door.state === "camera" || door.state === "opening"
          ? Math.sin(frame * 0.55) > 0
            ? AMBER_LIGHT
            : "#8a5a00"
          : VERMILION;
    ctx.fillStyle = lamp;
    ctx.beginPath();
    ctx.arc(x + door.w / 2, y - 16, 6, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = game.reverse ? ENAMEL : INK;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(x + door.w / 2, y - 16, 9.5, 0, TAU);
    ctx.stroke();
  }
}

function drawSwitches(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  frame: number,
): void {
  for (const sw of game.switches) {
    const x = sw.x - camX;
    const y = sw.y - camY;
    if (x + sw.w < -40 || x > VIEW_W + 40 || y + sw.h < -40 || y > VIEW_H + 40) continue;
    const cx = x + sw.w / 2;
    const cy = y + sw.h / 2;
    const color = sw.activated ? EXIT_GREEN : AMBER;
    plate(ctx, x, y, sw.w, sw.h, INK, color, 3);
    // Diamond button: amber while it waits, green with a check once hit.
    const r = Math.min(sw.w, sw.h) * 0.34;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.fillStyle = sw.activated ? EXIT_GREEN : AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    if (sw.activated) {
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.55, cy);
      ctx.lineTo(cx - r * 0.15, cy + r * 0.45);
      ctx.lineTo(cx + r * 0.6, cy - r * 0.45);
      ctx.stroke();
    } else {
      const pulse = 0.5 + 0.5 * Math.sin(frame * 0.22);
      ctx.strokeStyle = `rgba(217,142,0,${(0.45 + pulse * 0.5).toFixed(3)})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 8 + pulse * 5, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = "rgba(244,245,238,0.45)";
    for (const [bx, by] of [[x + 6, y + 6], [x + sw.w - 9.4, y + 6], [x + 6, y + sw.h - 9.4], [x + sw.w - 9.4, y + sw.h - 9.4]] as const) {
      ctx.fillRect(bx, by, 3.4, 3.4);
    }
  }
}

function drawGoals(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  frame: number,
): void {
  for (const goal of game.goals) {
    const x = goal.x - camX;
    const y = goal.y - camY;
    if (x + 90 < -60 || x > VIEW_W + 60 || y + 90 < -60 || y > VIEW_H + 60) continue;
    const cx = x + 45;
    const cy = y + 45;
    const green = game.reverse ? EXIT_GREEN_LIGHT : EXIT_GREEN;
    ctx.fillStyle = game.reverse ? "rgba(47,163,92,0.16)" : "rgba(10,124,66,0.13)";
    ctx.fillRect(x + 10, y + 12, 70, 78);
    // Rectangular gate frame, like an exit sign's doorway.
    ctx.strokeStyle = green;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(x + 8, y + 90);
    ctx.lineTo(x + 8, y + 10);
    ctx.lineTo(x + 82, y + 10);
    ctx.lineTo(x + 82, y + 90);
    ctx.stroke();
    ctx.strokeStyle = game.reverse ? "rgba(47,163,92,0.6)" : "rgba(10,124,66,0.55)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + 20, y + 90);
    ctx.lineTo(x + 20, y + 22);
    ctx.lineTo(x + 70, y + 22);
    ctx.lineTo(x + 70, y + 90);
    ctx.stroke();
    // Exit sign plate above the gate.
    plate(ctx, cx - 52, y - 40, 104, 30, green, INK, 2.5);
    ctx.fillStyle = PAPER;
    ctx.font = `700 16px ${FONT_JP}`;
    ctx.textAlign = "center";
    ctx.fillText("出口 EXIT", cx, y - 18);
    ctx.textAlign = "left";
    flatLine(ctx, cx - 30, y - 10, cx - 30, y + 6, INK, 3);
    flatLine(ctx, cx + 30, y - 10, cx + 30, y + 6, INK, 3);
    ctx.strokeStyle = green;
    ctx.lineWidth = 4;
    for (let i = 0; i < 2; i++) {
      const lift = ((frame * 1.1 + i * 17) % 34) - 17;
      const cyChevron = cy + 18 - lift;
      ctx.globalAlpha = 1 - Math.abs(lift) / 22;
      ctx.beginPath();
      ctx.moveTo(cx - 13, cyChevron + 7);
      ctx.lineTo(cx, cyChevron - 6);
      ctx.lineTo(cx + 13, cyChevron + 7);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

function drawBonuses(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  frame: number,
): void {
  for (const bonus of game.bonuses) {
    if (bonus.taken) continue;
    const cx = bonus.x + 45 - camX;
    const cy = bonus.y - 39 - camY + Math.sin(frame * 0.11 + bonus.x * 0.01) * 5;
    if (cx < -60 || cx > VIEW_W + 60 || cy < -60 || cy > VIEW_H + 60) continue;
    const aim = bonus.kind === "aim";
    const color = aim ? ULTRAMARINE : EXIT_GREEN;
    const discFill = game.reverse ? INK : ENAMEL;
    const ringEdge = game.reverse ? ENAMEL : INK;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(frame * 0.05 * (aim ? 1 : -1));
    ctx.strokeStyle = aim && game.reverse ? ULTRAMARINE_LIGHT : color;
    ctx.lineWidth = 2.6;
    ctx.setLineDash([9, 7]);
    ctx.beginPath();
    ctx.arc(0, 0, 28, 0, TAU);
    ctx.stroke();
    ctx.restore();
    ctx.setLineDash([]);
    ctx.fillStyle = discFill;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = ringEdge;
    ctx.lineWidth = 3;
    ctx.stroke();
    const icon = aim
      ? game.reverse
        ? ULTRAMARINE_LIGHT
        : ULTRAMARINE
      : game.reverse
        ? EXIT_GREEN_LIGHT
        : EXIT_GREEN;
    if (aim) {
      ctx.strokeStyle = icon;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(cx, cy, 9, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 15, cy);
      ctx.lineTo(cx - 5, cy);
      ctx.moveTo(cx + 5, cy);
      ctx.lineTo(cx + 15, cy);
      ctx.moveTo(cx, cy - 15);
      ctx.lineTo(cx, cy - 5);
      ctx.moveTo(cx, cy + 5);
      ctx.lineTo(cx, cy + 15);
      ctx.stroke();
      ctx.fillStyle = VERMILION;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.8, 0, TAU);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(cx, cy - 13);
      ctx.quadraticCurveTo(cx + 11, cy - 9, cx + 11, cy - 2);
      ctx.quadraticCurveTo(cx + 11, cy + 8, cx, cy + 14);
      ctx.quadraticCurveTo(cx - 11, cy + 8, cx - 11, cy - 2);
      ctx.quadraticCurveTo(cx - 11, cy - 9, cx, cy - 13);
      ctx.closePath();
      ctx.fillStyle = icon;
      ctx.fill();
      ctx.strokeStyle = game.reverse ? ENAMEL : INK;
      ctx.lineWidth = 2;
      ctx.stroke();
      flatLine(ctx, cx, cy - 9, cx, cy + 10, PAPER, 2.4);
    }
  }
}

function drawHelps(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  frame: number,
): void {
  for (const help of visibleHelps(game)) {
    const cx = help.x - camX;
    const cy = help.y - 96 - camY + Math.sin(frame * 0.08 + help.x * 0.02) * 3;
    if (cx < -90 || cx > VIEW_W + 90 || cy < -90 || cy > VIEW_H + 90) continue;
    // A small sign plate, green-framed like the exit signs.
    plate(ctx, cx - 38, cy - 23, 76, 42, ENAMEL, EXIT_GREEN, 3);
    ctx.fillStyle = EXIT_GREEN;
    ctx.font = `800 25px ${FONT_DISPLAY}`;
    ctx.textAlign = "center";
    ctx.fillText("?", cx - 19, cy + 10);
    ctx.font = `700 13px ${FONT_JP}`;
    ctx.fillStyle = INK;
    ctx.fillText("ヒント", cx + 13, cy + 6);
    ctx.textAlign = "left";
    ctx.strokeStyle = "rgba(10,124,66,0.65)";
    ctx.lineWidth = 2.4;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(cx, cy + 19);
    ctx.lineTo(cx, help.y - camY - 4);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ------------------------------------------------------------------- figures

type Point = [number, number];

interface Pose {
  pelvis: Point;
  chest: Point;
  head: Point;
  elbowNear: Point;
  handNear: Point;
  elbowFar: Point;
  handFar: Point;
  kneeNear: Point;
  footNear: Point;
  kneeFar: Point;
  footFar: Point;
  /** Disc held in the near hand instead of on the back. */
  discInHand: boolean;
  /** 0..1 slash sweep progress, or null. */
  slash: number | null;
  alpha: number;
  /** Whole-body rotation in radians (double-jump flip). */
  rotation: number;
}

function pose(overrides: Partial<Pose>): Pose {
  // Tall, slim proportions: long legs, a straight spine from pelvis to
  // head, and the head small against the whole figure.
  return {
    pelvis: [0, -42],
    chest: [1, -64],
    head: [2, -78],
    elbowNear: [8, -50],
    handNear: [11, -36],
    elbowFar: [-7, -50],
    handFar: [-10, -36],
    kneeNear: [5, -22],
    footNear: [7, -1],
    kneeFar: [-4, -22],
    footFar: [-8, -1],
    discInHand: false,
    slash: null,
    alpha: 1,
    rotation: 0,
    ...overrides,
  };
}

function playerPose(p: PlayerState, phase: number): Pose {
  const t = phase;
  // Every pose is rebuilt around a straight, upright spine: pelvis, chest
  // and head stay on one line (leaning as a whole when the action calls
  // for it), the chin is up, and the limbs make long clean lines.
  switch (p.anim) {
    case "wait": {
      // Standing tall with the weight on the front leg, breathing slowly.
      const bob = Math.sin(t * 0.09) * 0.9;
      const sway = Math.sin(t * 0.09) * 1.6;
      return pose({
        pelvis: [sway * 0.4, -42 + bob],
        chest: [1 + sway * 0.3, -64 + bob],
        head: [2 + sway * 0.3, -78 + bob],
        elbowNear: [8, -50 + bob],
        handNear: [12 + sway, -35 + bob],
        elbowFar: [-7, -50 + bob],
        handFar: [-11 - sway, -35 + bob],
        kneeNear: [5, -22],
        footNear: [8, -1],
        kneeFar: [-5, -21],
        footFar: [-11, -1],
      });
    }
    case "walk": {
      // Upright sprint: the whole body leans from the ankles as one line,
      // knees drive high, arms swing bent at the elbow like a runner's.
      const speed = Math.max(4, Math.abs(p.vx));
      const stride = t * (0.3 + speed * 0.016);
      const swing = Math.sin(stride);
      const swingFar = Math.sin(stride + Math.PI);
      const bob = -Math.abs(Math.cos(stride)) * 2.6;
      const lean = clamp(speed * 0.5, 3, 9);
      const leg = (s: number, lift: number): { knee: Point; foot: Point } => ({
        foot: [s * 26, -1 - lift * 11 - Math.max(0, -s - 0.55) * 7],
        knee: [s * 15 + 8, -23 - lift * 12],
      });
      const near = leg(swing, Math.max(0, Math.cos(stride)));
      const far = leg(swingFar, Math.max(0, -Math.cos(stride)));
      return pose({
        pelvis: [lean * 0.35, -42 + bob],
        chest: [1 + lean, -64 + bob],
        head: [3 + lean, -78 + bob],
        elbowNear: [lean - swing * 11, -52 + bob],
        handNear: [6 + lean - swing * 21, -43 + bob],
        elbowFar: [lean - 2 - swingFar * 11, -52 + bob],
        handFar: [4 + lean - swingFar * 21, -43 + bob],
        kneeNear: near.knee,
        footNear: near.foot,
        kneeFar: far.knee,
        footFar: far.foot,
      });
    }
    case "jump": {
      // Full extension: one arm reaches up, legs scissor in long lines.
      const rise = clamp(-p.vy / 25, 0, 1);
      return pose({
        pelvis: [0, -44],
        chest: [3, -66],
        head: [5, -80],
        elbowNear: [12, -72 - rise * 4],
        handNear: [17, -89 - rise * 4],
        elbowFar: [-11, -57],
        handFar: [-20, -45],
        kneeNear: [14, -30],
        footNear: [7, -13],
        kneeFar: [-8, -28],
        footFar: [-21, -15],
      });
    }
    case "doubleJump":
    case "flip": {
      // A layout flip: back arched, arms wide, legs split, still one line.
      const progress = clamp(t / 15, 0, 1);
      return pose({
        pelvis: [0, -44],
        chest: [2, -65],
        head: [4, -78],
        elbowNear: [16, -62],
        handNear: [28, -71],
        elbowFar: [-14, -62],
        handFar: [-26, -53],
        kneeNear: [13, -28],
        footNear: [23, -13],
        kneeFar: [-10, -30],
        footFar: [-21, -17],
        rotation: -progress * TAU,
      });
    }
    case "fall": {
      // Controlled descent, upright, arms out for balance, legs scissored
      // ready to land — no windmilling.
      const sway = Math.sin(t * 0.3);
      return pose({
        pelvis: [-1, -43],
        chest: [0, -65],
        head: [2, -79],
        elbowNear: [15, -60 + sway * 3],
        handNear: [27, -65 + sway * 5],
        elbowFar: [-14, -60 - sway * 3],
        handFar: [-26, -65 - sway * 5],
        kneeNear: [9, -25],
        footNear: [16, -8],
        kneeFar: [-7, -26],
        footFar: [-15, -12],
      });
    }
    case "duck": {
      // Athletic crouch: hips back, spine one straight diagonal, chest
      // open and head up, arms counterbalancing forward.
      const bob = Math.sin(t * 0.11) * 1;
      return pose({
        pelvis: [-9, -26 + bob],
        chest: [3, -47 + bob],
        head: [9, -60 + bob],
        elbowNear: [14, -40 + bob],
        handNear: [25, -31 + bob],
        elbowFar: [-12, -36 + bob],
        handFar: [-21, -25 + bob],
        kneeNear: [15, -15],
        footNear: [16, -1],
        kneeFar: [-12, -14],
        footFar: [-16, -1],
      });
    }
    case "aim": {
      // Archer's stance: tall, near arm extended toward the target, far
      // arm drawn back, legs in a wide stable base.
      const crouching = p.mode === "duck";
      const track = Math.sin(t * 0.16) * 1.6;
      if (crouching) {
        return pose({
          pelvis: [-8, -27],
          chest: [3, -48],
          head: [9, -61],
          elbowNear: [17, -47 + track],
          handNear: [33, -46 + track],
          elbowFar: [-11, -42],
          handFar: [-5, -34],
          kneeNear: [15, -15],
          footNear: [16, -1],
          kneeFar: [-12, -14],
          footFar: [-16, -1],
          discInHand: true,
        });
      }
      return pose({
        pelvis: [0, -42],
        chest: [2, -64],
        head: [4, -78],
        elbowNear: [18, -63 + track],
        handNear: [35, -62 + track],
        elbowFar: [-13, -58],
        handFar: [-6, -50],
        kneeNear: [8, -22],
        footNear: [13, -1],
        kneeFar: [-7, -22],
        footFar: [-13, -1],
        discInHand: true,
      });
    }
    case "slide": {
      // Low lunge slide: torso leaned back as one straight line, front
      // leg extended, trailing hand skimming behind.
      return pose({
        pelvis: [-10, -17],
        chest: [-2, -36],
        head: [4, -50],
        elbowNear: [-14, -26],
        handNear: [-27, -12],
        elbowFar: [8, -30],
        handFar: [21, -22],
        kneeNear: [16, -11],
        footNear: [39, -4],
        kneeFar: [-4, -8],
        footFar: [-20, -3],
      });
    }
    case "recept": {
      // Landing absorbed through bent knees, spine straight, arms out,
      // already rising back to full height.
      const squash = Math.sin(clamp(t / 5, 0, 1) * Math.PI) * 6;
      return pose({
        pelvis: [0, -37 + squash],
        chest: [3, -58 + squash],
        head: [5, -72 + squash],
        elbowNear: [14, -48 + squash],
        handNear: [24, -38 + squash],
        elbowFar: [-12, -48 + squash],
        handFar: [-22, -38 + squash],
        kneeNear: [13, -18],
        footNear: [14, -1],
        kneeFar: [-11, -18],
        footFar: [-14, -1],
      });
    }
    case "shoot": {
      // Discus follow-through: chest open, throwing arm long in front,
      // back leg trailing on the toe, head up watching the flight.
      const recoil = Math.max(0, 5 - t) * 1.1;
      return pose({
        pelvis: [2, -42],
        chest: [6 - recoil, -64],
        head: [8 - recoil, -78],
        elbowNear: [20, -62],
        handNear: [39, -58],
        elbowFar: [-13, -56],
        handFar: [-25, -46],
        kneeNear: [9, -22],
        footNear: [15, -1],
        kneeFar: [-8, -23],
        footFar: [-18, -3],
      });
    }
    case "shootJump": {
      // Airborne throw: body extended, arm driving down-forward, legs
      // split in a long scissor.
      return pose({
        pelvis: [0, -44],
        chest: [4, -66],
        head: [6, -80],
        elbowNear: [19, -60],
        handNear: [37, -52],
        elbowFar: [-12, -68],
        handFar: [-21, -81],
        kneeNear: [14, -29],
        footNear: [8, -13],
        kneeFar: [-9, -27],
        footFar: [-22, -15],
      });
    }
    case "duckShoot": {
      // Upward throw out of the crouch: spine extended on its diagonal,
      // arm reaching high, legs still coiled wide.
      return pose({
        pelvis: [-8, -27],
        chest: [2, -48],
        head: [8, -61],
        elbowNear: [15, -58],
        handNear: [28, -75],
        elbowFar: [-13, -38],
        handFar: [-22, -27],
        kneeNear: [15, -15],
        footNear: [16, -1],
        kneeFar: [-12, -14],
        footFar: [-16, -1],
      });
    }
    case "slideShoot": {
      return pose({
        pelvis: [-10, -17],
        chest: [-2, -36],
        head: [4, -50],
        elbowNear: [10, -48],
        handNear: [23, -65],
        elbowFar: [-15, -25],
        handFar: [-28, -11],
        kneeNear: [16, -11],
        footNear: [39, -4],
        kneeFar: [-4, -8],
        footFar: [-20, -3],
      });
    }
    case "slash": {
      // Fencing lunge: front knee bent, back leg one straight line to
      // the toe, far arm swept back for balance.
      const progress = clamp(p.modeFrame / 12, 0, 1);
      const angle = -2.2 + progress * 3.1;
      const shoulder: Point = [10, -61];
      const hand: Point = [
        shoulder[0] + Math.cos(angle) * 38,
        shoulder[1] + Math.sin(angle) * 38,
      ];
      return pose({
        pelvis: [4, -38],
        chest: [9, -60],
        head: [12, -74],
        elbowNear: [(shoulder[0] + hand[0]) / 2 + 3, (shoulder[1] + hand[1]) / 2 - 3],
        handNear: hand,
        elbowFar: [-8, -54],
        handFar: [-21, -47],
        kneeNear: [17, -20],
        footNear: [22, -1],
        kneeFar: [-9, -22],
        footFar: [-21, -1],
        discInHand: true,
        slash: progress,
      });
    }
    case "hurt": {
      if (p.mode === "dead") {
        return pose({
          pelvis: [-6, -11],
          chest: [-16, -18],
          head: [-27, -15],
          elbowNear: [2, -10],
          handNear: [16, -4],
          elbowFar: [-24, -8],
          handFar: [-36, -3],
          kneeNear: [8, -8],
          footNear: [24, -2],
          kneeFar: [-2, -6],
          footFar: [12, -2],
          alpha: clamp(1 - p.modeFrame / 90, 0.3, 1),
        });
      }
      const flinch = Math.sin(clamp(t / 10, 0, 1) * Math.PI);
      return pose({
        pelvis: [-3 * flinch, -41],
        chest: [-1 - 3 * flinch, -63],
        head: [1 - 3 * flinch, -77],
        elbowNear: [11, -56],
        handNear: [19, -68],
        elbowFar: [-12, -55],
        handFar: [-21, -65],
        kneeNear: [9, -21],
        footNear: [14, -1],
        kneeFar: [-8, -21],
        footFar: [-14, -1],
      });
    }
    case "win": {
      // Tall hop, arms in a high V, legs straight and pointed.
      const hop = Math.abs(Math.sin(t * 0.24)) * 9;
      return pose({
        pelvis: [0, -43 - hop],
        chest: [1, -65 - hop],
        head: [2, -79 - hop],
        elbowNear: [13, -74 - hop],
        handNear: [20, -92 - hop],
        elbowFar: [-11, -74 - hop],
        handFar: [-18, -92 - hop],
        kneeNear: [6, -23 - hop * 0.5],
        footNear: [8, -1 - hop],
        kneeFar: [-5, -23 - hop * 0.5],
        footFar: [-8, -1 - hop],
      });
    }
    default:
      return pose({});
  }
}

function enemyPose(e: EnemyState, phase: number): Pose {
  const t = phase;
  // Enemies share the slim build and upright spine, kept broader and
  // more angular than the hero so the two never read as the same figure.
  switch (e.mode) {
    case "beginShoot": {
      // Tall wind-up: arm drawn back overhead, chest open, weight coiled
      // on the back leg.
      const wind = clamp(e.modeFrame / 17, 0, 1);
      const shake = Math.sin(t * 1.4) * wind * 1.4;
      return pose({
        pelvis: [-2, -41],
        chest: [0, -63],
        head: [3, -77],
        elbowNear: [-13 - wind * 5, -68 + shake],
        handNear: [-25 - wind * 7, -84 + shake],
        elbowFar: [12, -52],
        handFar: [20, -40],
        kneeNear: [9, -21],
        footNear: [14, -1],
        kneeFar: [-8, -21],
        footFar: [-15, -1],
        discInHand: true,
      });
    }
    case "shoot": {
      const fired = e.shootFired;
      return pose({
        pelvis: [2, -42],
        chest: [6, -64],
        head: [8, -78],
        elbowNear: [20, -62],
        handNear: [39, -59],
        elbowFar: [-13, -56],
        handFar: [-25, -46],
        kneeNear: [9, -22],
        footNear: [15, -1],
        kneeFar: [-8, -22],
        footFar: [-16, -1],
        discInHand: !fired,
      });
    }
    case "beginSlash": {
      // Coiled low with a straight diagonal spine, arm wound back.
      const wind = clamp(e.modeFrame / 10, 0, 1);
      return pose({
        pelvis: [-8, -29],
        chest: [2, -50],
        head: [8, -63],
        elbowNear: [-12 - wind * 7, -60],
        handNear: [-26 - wind * 7, -74],
        elbowFar: [12, -43],
        handFar: [21, -33],
        kneeNear: [14, -16],
        footNear: [15, -1],
        kneeFar: [-12, -15],
        footFar: [-16, -1],
        discInHand: true,
      });
    }
    case "slash": {
      const progress = clamp(e.modeFrame / 11, 0, 1);
      const angle = -2.1 + progress * 3;
      const shoulder: Point = [9, -61];
      const hand: Point = [
        shoulder[0] + Math.cos(angle) * 39,
        shoulder[1] + Math.sin(angle) * 39,
      ];
      return pose({
        pelvis: [4, -38],
        chest: [9, -60],
        head: [12, -74],
        elbowNear: [(shoulder[0] + hand[0]) / 2 + 3, (shoulder[1] + hand[1]) / 2 - 3],
        handNear: hand,
        elbowFar: [-8, -54],
        handFar: [-21, -47],
        kneeNear: [17, -20],
        footNear: [22, -1],
        kneeFar: [-9, -22],
        footFar: [-21, -1],
        discInHand: true,
        slash: progress,
      });
    }
    case "fall": {
      const sway = Math.sin(t * 0.35);
      return pose({
        pelvis: [0, -43],
        chest: [1, -65],
        head: [3, -79],
        elbowNear: [15, -61 + sway * 4],
        handNear: [27, -67 + sway * 6],
        elbowFar: [-14, -61 - sway * 4],
        handFar: [-26, -67 - sway * 6],
        kneeNear: [9, -25],
        footNear: [16, -8],
        kneeFar: [-7, -26],
        footFar: [-15, -12],
      });
    }
    case "recept": {
      const squash = Math.sin(clamp(e.modeFrame / 5, 0, 1) * Math.PI) * 6;
      return pose({
        pelvis: [0, -37 + squash],
        chest: [3, -58 + squash],
        head: [5, -72 + squash],
        elbowNear: [14, -48 + squash],
        handNear: [24, -38 + squash],
        elbowFar: [-12, -48 + squash],
        handFar: [-22, -38 + squash],
        kneeNear: [13, -18],
        footNear: [14, -1],
        kneeFar: [-11, -18],
        footFar: [-14, -1],
      });
    }
    case "explode": {
      return pose({ alpha: clamp(1 - e.modeFrame / 22, 0, 1) });
    }
    default: {
      if (e.anim === "walk" && Math.abs(e.vx) > 0.1) {
        // Upright patrol stride, knees lifted, arms swinging bent.
        const stride = t * 0.34;
        const swing = Math.sin(stride);
        const swingFar = Math.sin(stride + Math.PI);
        const bob = -Math.abs(Math.cos(stride)) * 2.2;
        return pose({
          pelvis: [1, -42 + bob],
          chest: [3, -64 + bob],
          head: [5, -78 + bob],
          elbowNear: [4 - swing * 9, -52 + bob],
          handNear: [9 - swing * 17, -43 + bob],
          elbowFar: [2 - swingFar * 9, -52 + bob],
          handFar: [7 - swingFar * 17, -43 + bob],
          kneeNear: [swing * 13 + 7, -23 - Math.max(0, Math.cos(stride)) * 9],
          footNear: [swing * 22, -1 - Math.max(0, Math.cos(stride)) * 8],
          kneeFar: [swingFar * 13 + 7, -23 - Math.max(0, -Math.cos(stride)) * 9],
          footFar: [swingFar * 22, -1 - Math.max(0, -Math.cos(stride)) * 8],
        });
      }
      // Waiting at a ledge: standing tall, disc ready at the side.
      const bob = Math.sin(t * 0.1) * 1.1;
      return pose({
        pelvis: [0, -42 + bob],
        chest: [1, -64 + bob],
        head: [3 + Math.sin(t * 0.07) * 2.4, -78 + bob],
        elbowNear: [9, -51 + bob],
        handNear: [14, -37 + bob],
        elbowFar: [-7, -51 + bob],
        handFar: [-11, -37 + bob],
        kneeNear: [5, -22],
        footNear: [8, -1],
        kneeFar: [-5, -21],
        footFar: [-11, -1],
      });
    }
  }
}

interface FigureStyle {
  /** Main suit fill. */
  suit: string;
  /** Far-side limbs, one step darker for depth. */
  suitFar: string;
  /** Lit planes: chest plate, thigh and upper-arm highlights. */
  suitLight: string;
  /** Outline that separates the silhouette from the background. */
  outline: string;
  trim: string;
  visor: string;
  /** White industrial casing panel (chest, joint shells). */
  panel: string;
  /** Temple LED ring colour: a quiet state indicator, never an alarm. */
  led: string;
  bulk: number;
  enemy: boolean;
}


function segment(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  width: number,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.stroke();
}

/**
 * One limb as a filled, tapered shape: ink outline, flat suit fill, and a
 * lighter stripe along the front edge. The upper segment is thicker than
 * the lower one, so arms and legs read as bodies rather than lines.
 */
function limb(
  ctx: CanvasRenderingContext2D,
  from: Point,
  joint: Point,
  to: Point,
  width: number,
  color: string,
  light: string,
  outline: string,
): void {
  segment(ctx, from, joint, width + 3.4, outline);
  segment(ctx, joint, to, width * 0.78 + 3.4, outline);
  segment(ctx, from, joint, width, color);
  segment(ctx, joint, to, width * 0.78, color);
  const lit = (a: Point, b: Point, w: number) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len;
    let ny = dx / len;
    if (nx < 0) {
      nx = -nx;
      ny = -ny;
    }
    const off = w * 0.24;
    segment(ctx, [a[0] + nx * off, a[1] + ny * off], [b[0] + nx * off, b[1] + ny * off], w * 0.34, light);
  };
  lit(from, joint, width);
  lit(joint, to, width * 0.78);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(joint[0], joint[1], width * 0.44, 0, TAU);
  ctx.fill();
  // Thin joint line, like a seam between smooth shells.
  ctx.strokeStyle = outline;
  ctx.lineWidth = 1.1;
  ctx.globalAlpha *= 0.5;
  ctx.beginPath();
  ctx.arc(joint[0], joint[1], width * 0.3, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha /= 0.5;
}

/**
 * The disc itself. `detail` is the edge, inner ring and hub colour,
 * chosen so the disc reads on both the enamel and the ink ground.
 */
function drawDiscRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  spin: number,
  alpha = 1,
  detail: string = INK,
): void {
  // A near-future disc drawn flat, without glow: the outer ring is four
  // separate arc segments with gaps between them, an inner detail ring
  // counter-rotates, three tapered fins join ring to hub, and the hub is
  // a small diamond. Segment gaps and fins make the spin readable.
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(cx, cy);
  // Outer segmented ring, with a thin ink edge under each segment.
  for (const [width, stroke] of [
    [r * 0.4, detail],
    [r * 0.3, color],
  ] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2.6, width);
    ctx.lineCap = "butt";
    for (let i = 0; i < 4; i++) {
      const start = spin + (i * TAU) / 4;
      ctx.beginPath();
      ctx.arc(0, 0, r, start, start + TAU / 4 - 0.34);
      ctx.stroke();
    }
  }
  // Thin white casing line just inside the segments, like the seam of
  // a manufactured shell. On the white reverse disc it flips to ink.
  ctx.strokeStyle = color === PAPER ? INK : PAPER;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.8, 0, TAU);
  ctx.stroke();
  // Inner detail ring, turning against the outer one.
  ctx.strokeStyle = detail;
  ctx.lineWidth = 1.7;
  ctx.setLineDash([r * 0.5, r * 0.34]);
  ctx.lineDashOffset = spin * r * 1.6;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.58, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  // Three tapered fins from hub to ring, white casing edged in colour.
  ctx.fillStyle = color === PAPER ? PAPER : "#f4f5ee";
  ctx.strokeStyle = color === PAPER ? detail : color;
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 3; i++) {
    const angle = spin * 1.35 + (i * TAU) / 3;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const px = -sin;
    const py = cos;
    ctx.beginPath();
    ctx.moveTo(cos * r * 0.18 + px * r * 0.13, sin * r * 0.18 + py * r * 0.13);
    ctx.lineTo(cos * r * 0.92, sin * r * 0.92);
    ctx.lineTo(cos * r * 0.18 - px * r * 0.13, sin * r * 0.18 - py * r * 0.13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  // Diamond hub.
  const hub = Math.max(2.4, r * 0.24);
  ctx.beginPath();
  ctx.moveTo(0, -hub);
  ctx.lineTo(hub * 0.72, 0);
  ctx.lineTo(0, hub);
  ctx.lineTo(-hub * 0.72, 0);
  ctx.closePath();
  ctx.fillStyle = detail;
  ctx.fill();
  ctx.restore();
}

function drawFigure(
  ctx: CanvasRenderingContext2D,
  poseData: Pose,
  style: FigureStyle,
  options: {
    discOnBack: boolean;
    discColor: string;
    discDetail: string;
    frame: number;
    hurtFlash: boolean;
    /** Temple LED colour for the current quiet state. */
    ledColor: string;
  },
): void {
  const p = poseData;
  ctx.save();
  ctx.globalAlpha *= p.alpha;
  if (p.rotation !== 0) {
    ctx.translate(0, -40);
    ctx.rotate(p.rotation);
    ctx.translate(0, 40);
  }
  const bulk = style.bulk;
  const shoulderNear: Point = [p.chest[0] + 2, p.chest[1] + 2];
  const shoulderFar: Point = [p.chest[0] - 3, p.chest[1] + 3];
  const hipNear: Point = [p.pelvis[0] + 2, p.pelvis[1] + 1];
  const hipFar: Point = [p.pelvis[0] - 3, p.pelvis[1] + 1];

  if (options.discOnBack && !p.discInHand) {
    drawDiscRing(
      ctx, p.chest[0] - 9, p.chest[1] + 5, 12,
      options.discColor, options.frame * 0.08, 0.95, options.discDetail,
    );
  }
  limb(ctx, hipFar, p.kneeFar, p.footFar, 8.8 * bulk, style.suitFar, style.suit, style.outline);
  limb(ctx, shoulderFar, p.elbowFar, p.handFar, 6.8 * bulk, style.suitFar, style.suit, style.outline);

  // Torso: a slim tapered shell — narrow shoulders, a pinched waist —
  // with a flat fill and an ink outline.
  const torsoTop = p.chest[1] - 6;
  const torsoPath = () => {
    ctx.beginPath();
    ctx.moveTo(p.chest[0] - 9.5 * bulk, torsoTop);
    ctx.quadraticCurveTo(p.chest[0] + 1, torsoTop - 4, p.chest[0] + 9.5 * bulk, torsoTop + 2);
    ctx.quadraticCurveTo(p.chest[0] + 8 * bulk, p.chest[1] + 8, p.pelvis[0] + 6.8 * bulk, p.pelvis[1] + 5);
    ctx.lineTo(p.pelvis[0] - 6.8 * bulk, p.pelvis[1] + 5);
    ctx.quadraticCurveTo(p.chest[0] - 8 * bulk, p.chest[1] + 6, p.chest[0] - 9.5 * bulk, torsoTop);
    ctx.closePath();
  };
  torsoPath();
  ctx.fillStyle = style.suit;
  ctx.fill();
  ctx.strokeStyle = style.outline;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  // Chest plate: a lighter angular panel across the front.
  ctx.beginPath();
  ctx.moveTo(p.chest[0] - 8 * bulk, torsoTop + 3);
  ctx.lineTo(p.chest[0] + 9.5 * bulk, torsoTop + 5);
  ctx.lineTo(p.chest[0] + 7 * bulk, p.chest[1] + 11);
  ctx.lineTo(p.chest[0] - 5.5 * bulk, p.chest[1] + 11);
  ctx.closePath();
  ctx.fillStyle = style.panel;
  ctx.globalAlpha *= 0.94;
  ctx.fill();
  ctx.globalAlpha /= 0.94;
  ctx.strokeStyle = style.outline;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  // Geometric cut line across the casing, and a thin collar seam.
  flatLine(ctx, p.chest[0] - 6 * bulk, p.chest[1] + 6, p.chest[0] + 8 * bulk, p.chest[1] - 1, style.outline, 1.1);
  flatLine(ctx, p.chest[0] - 7 * bulk, torsoTop + 1, p.chest[0] + 8 * bulk, torsoTop + 3, style.trim, 1.6);
  // Chest emblem: a small ring, echoing the disc.
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.arc(p.chest[0] + 2, p.chest[1] + 2, 4.4, 0, TAU);
  ctx.stroke();
  // Belt with a trim line.
  ctx.fillStyle = style.outline;
  ctx.fillRect(p.pelvis[0] - 6.8 * bulk, p.pelvis[1] + 1, 13.6 * bulk, 4.4);
  flatLine(ctx, p.pelvis[0] - 6 * bulk, p.pelvis[1] + 3.2, p.pelvis[0] + 6 * bulk, p.pelvis[1] + 3.2, style.trim, 2);
  // Shoulder caps: small and swept back for the hero, angular for enemies.
  for (const [sx, sy] of [shoulderFar, shoulderNear] as const) {
    ctx.beginPath();
    if (style.enemy) {
      ctx.moveTo(sx - 8, sy + 4);
      ctx.lineTo(sx, sy - 8);
      ctx.lineTo(sx + 11, sy + 1);
      ctx.lineTo(sx + 4, sy + 7);
    } else {
      ctx.moveTo(sx - 7, sy + 5);
      ctx.quadraticCurveTo(sx - 6, sy - 5, sx + 1, sy - 6);
      ctx.quadraticCurveTo(sx + 9, sy - 5, sx + 8, sy + 4);
      ctx.quadraticCurveTo(sx, sy + 7, sx - 7, sy + 5);
    }
    ctx.closePath();
    ctx.fillStyle = style.suitLight;
    ctx.fill();
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2.1;
    ctx.stroke();
    flatLine(ctx, sx - 4, sy + 3, sx + 6, sy + 2, style.trim, 1.4);
  }

  limb(ctx, hipNear, p.kneeNear, p.footNear, 9.2 * bulk, style.suit, style.panel, style.outline);
  limb(ctx, shoulderNear, p.elbowNear, p.handNear, 7.2 * bulk, style.suit, style.panel, style.outline);
  for (const foot of [p.footNear, p.footFar]) {
    // Long, slim shoe with a pointed toe.
    ctx.fillStyle = style.suitFar;
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(foot[0] - 5, foot[1] - 5);
    ctx.lineTo(foot[0] + 6, foot[1] - 5);
    ctx.lineTo(foot[0] + 14, foot[1] - 1);
    ctx.lineTo(foot[0] + 13, foot[1] + 1.6);
    ctx.lineTo(foot[0] - 5, foot[1] + 1.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = style.trim;
    ctx.fillRect(foot[0] - 4, foot[1] + 0.2, 16, 1.5);
  }
  for (const hand of [p.handNear, p.handFar]) {
    ctx.fillStyle = style.suit;
    ctx.beginPath();
    ctx.arc(hand[0], hand[1], 4.3 * bulk, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = style.trim;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(hand[0], hand[1], 2.6 * bulk, -0.6, 1.5);
    ctx.stroke();
  }

  // Neck, then the helmet: a flat shell with a dark face plate and a
  // pale visor band. The head is small against the tall figure.
  segment(ctx, [p.chest[0] + 1, p.chest[1] - 4], [p.head[0], p.head[1] + 6], 6.5 * bulk, style.suitFar);
  const headR = 9.6 * bulk;
  ctx.beginPath();
  ctx.ellipse(p.head[0], p.head[1], headR * 0.92, headR * 1.08, 0, 0, TAU);
  ctx.fillStyle = style.suitLight;
  ctx.fill();
  ctx.strokeStyle = style.outline;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.head[0] + headR * 0.18, p.head[1] + 1, headR * 0.72, -1.05, 1.0);
  ctx.quadraticCurveTo(p.head[0] + headR * 0.1, p.head[1] + headR * 0.55, p.head[0] + headR * 0.18 + Math.cos(1.0) * headR * 0.72, p.head[1] + 1 + Math.sin(1.0) * headR * 0.72);
  ctx.closePath();
  ctx.fillStyle = style.outline;
  ctx.globalAlpha *= 0.88;
  ctx.fill();
  ctx.globalAlpha /= 0.88;
  ctx.beginPath();
  ctx.arc(p.head[0] + headR * 0.18, p.head[1] + 1, headR * 0.66, -0.85, 0.55);
  ctx.strokeStyle = style.visor;
  ctx.lineWidth = 4.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.head[0], p.head[1], headR * 0.95, Math.PI * 1.05, Math.PI * 1.68);
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.head[0], p.head[1], headR * 0.96, 0.35, 1.25);
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  // Temple LED: a small ring on the side of the head whose colour
  // quietly shows state (disc ready, disc away). It never pulses or
  // warns; the existing telegraphs carry danger, not this.
  const ledX = p.head[0] + headR * 0.08;
  const ledY = p.head[1] - headR * 0.48;
  ctx.beginPath();
  ctx.arc(ledX, ledY, 2.7, 0, TAU);
  ctx.fillStyle = style.panel;
  ctx.fill();
  ctx.strokeStyle = options.ledColor;
  ctx.lineWidth = 1.9;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(ledX, ledY, 1, 0, TAU);
  ctx.fillStyle = options.ledColor;
  ctx.fill();
  if (style.enemy) {
    // Slim swept horns.
    for (const side of [-1, 1] as const) {
      ctx.beginPath();
      ctx.moveTo(p.head[0] + side * 2, p.head[1] - headR * 0.85);
      ctx.quadraticCurveTo(
        p.head[0] + side * 13,
        p.head[1] - headR - 10,
        p.head[0] + side * 20,
        p.head[1] - headR + 1,
      );
      ctx.quadraticCurveTo(p.head[0] + side * 10, p.head[1] - headR * 0.7, p.head[0] + side * 6, p.head[1] - headR * 0.6);
      ctx.closePath();
      ctx.fillStyle = style.suitLight;
      ctx.fill();
      ctx.strokeStyle = style.outline;
      ctx.lineWidth = 1.9;
      ctx.stroke();
    }
  } else {
    // A single swept crest fin, echoing the disc's fins.
    ctx.beginPath();
    ctx.moveTo(p.head[0] - headR * 0.9, p.head[1] - headR * 0.35);
    ctx.quadraticCurveTo(p.head[0] - headR * 0.4, p.head[1] - headR * 1.45, p.head[0] + headR * 0.55, p.head[1] - headR * 0.92);
    ctx.quadraticCurveTo(p.head[0] - headR * 0.25, p.head[1] - headR * 0.95, p.head[0] - headR * 0.55, p.head[1] - headR * 0.2);
    ctx.closePath();
    ctx.fillStyle = style.suitLight;
    ctx.fill();
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 1.9;
    ctx.stroke();
  }

  if (p.discInHand) {
    drawDiscRing(
      ctx, p.handNear[0], p.handNear[1], 12,
      options.discColor, options.frame * 0.55, 1, options.discDetail,
    );
  }
  if (p.slash !== null) {
    const sweep = p.slash;
    ctx.save();
    ctx.translate(p.chest[0] + 8, p.chest[1] + 4);
    ctx.strokeStyle = options.discColor;
    for (let i = 0; i < 3; i++) {
      ctx.globalAlpha = (0.85 - i * 0.25) * Math.sin(clamp(sweep, 0, 1) * Math.PI);
      ctx.lineWidth = 6 - i * 1.7;
      ctx.beginPath();
      ctx.arc(0, 0, 44 - i * 7, -2 + sweep * 2.9, -1.15 + sweep * 2.9);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (options.hurtFlash) {
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = VERMILION;
    ctx.beginPath();
    ctx.arc(0, -42, 46, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function groundShadowY(game: GameState, x: number, footY: number): number | null {
  let best: number | null = null;
  for (const s of game.solids) {
    if (s.broken) continue;
    if (x < s.x || x > s.x + s.w) continue;
    if (s.y >= footY - 6 && s.y <= footY + 280) {
      if (best === null || s.y < best) best = s.y;
    }
  }
  for (const d of game.doors) {
    if (d.state === "open") continue;
    if (x < d.x || x > d.x + d.w) continue;
    if (d.y >= footY - 6 && d.y <= footY + 280) {
      if (best === null || d.y < best) best = d.y;
    }
  }
  return best;
}

function drawShadow(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  x: number,
  footY: number,
  camX: number,
  camY: number,
  width: number,
): void {
  const ground = groundShadowY(game, x, footY);
  if (ground === null) return;
  const height = clamp(ground - footY, 0, 280);
  const scale = 1 - height / 420;
  ctx.fillStyle = `rgba(20,22,25,${(0.34 * scale).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(x - camX, ground - camY + 3, width * scale, 6 * scale, 0, 0, TAU);
  ctx.fill();
}

/** The warning triangle over an enemy about to attack. */
function drawWarning(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  frame: number,
  color: string,
  textColor: string,
): void {
  const bob = Math.sin(frame * 0.5) * 2.5;
  const pulse = 0.78 + 0.22 * Math.sin(frame * 0.6);
  ctx.save();
  ctx.translate(x, y + bob);
  ctx.scale(pulse, pulse);
  ctx.beginPath();
  ctx.moveTo(0, -14);
  ctx.lineTo(13, 10);
  ctx.lineTo(-13, 10);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.fillStyle = textColor;
  ctx.font = `800 16px ${FONT_DISPLAY}`;
  ctx.textAlign = "center";
  ctx.fillText("!", 0, 8);
  ctx.textAlign = "left";
  ctx.restore();
}

function drawPlayer(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  pos: { x: number; y: number },
  camX: number,
  camY: number,
  frame: number,
  particles: Particles,
): void {
  const p = game.player;
  const footY = pos.y - 2;
  drawShadow(ctx, game, pos.x, footY, camX, camY, 27);
  // Shield ring (quiet while held, bold while it blocks).
  if (p.hasShield || p.shieldVisualTimer > 0) {
    const blocking = p.shieldVisualTimer > 0;
    const alpha = blocking ? 0.85 : 0.4 + 0.1 * Math.sin(frame * 0.16);
    const green = game.reverse ? EXIT_GREEN_LIGHT : EXIT_GREEN;
    ctx.strokeStyle = green;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = blocking ? 4 : 2.6;
    ctx.beginPath();
    ctx.arc(pos.x - camX, pos.y - 40 - camY, 52, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = alpha * 0.35;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = (i * TAU) / 6 + frame * 0.02;
      const px = pos.x - camX + Math.cos(angle) * 52;
      const py = pos.y - 40 - camY + Math.sin(angle) * 52;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (p.hasAim) {
    const angle = frame * 0.14;
    const ox = pos.x - camX + Math.cos(angle) * 30;
    const oy = pos.y - 66 - camY + Math.sin(angle) * 9;
    ctx.strokeStyle = game.reverse ? ULTRAMARINE_LIGHT : ULTRAMARINE;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(ox, oy, 7, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ox - 11, oy);
    ctx.lineTo(ox - 4, oy);
    ctx.moveTo(ox + 4, oy);
    ctx.lineTo(ox + 11, oy);
    ctx.moveTo(ox, oy - 11);
    ctx.lineTo(ox, oy - 4);
    ctx.moveTo(ox, oy + 4);
    ctx.lineTo(ox, oy + 11);
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(pos.x - camX, footY - camY);
  // Squash on landing, stretch on jumping, one pulse on the catch —
  // anchored at the feet so the figure never leaves the ground line.
  const squash = particles.squash;
  const pulse = particles.catchPulse * 0.05;
  ctx.scale(p.facing * (1 + squash * 0.16 + pulse), 1 - squash * 0.2 + pulse);
  const style: FigureStyle = game.reverse
    ? {
        // The white figure of the reverse levels, on the ink ground.
        suit: PAPER,
        suitFar: "#b9bdb2",
        suitLight: "#ffffff",
        outline: INK,
        trim: INK,
        visor: INK,
        panel: "#ffffff",
        led: ULTRAMARINE,
        bulk: 1,
        enemy: false,
      }
    : {
        suit: ULTRAMARINE,
        suitFar: ULTRAMARINE_DARK,
        suitLight: ULTRAMARINE_LIGHT,
        outline: INK,
        trim: PAPER,
        visor: PAPER,
        panel: PAPER,
        led: ULTRAMARINE_LIGHT,
        bulk: 1,
        enemy: false,
      };
  drawFigure(ctx, playerPose(p, p.animFrame + (frame - game.frame)), style, {
    discOnBack: p.canShoot,
    discColor: game.reverse ? PAPER : ULTRAMARINE,
    discDetail: INK,
    frame,
    hurtFlash: p.mode === "hurt" && Math.floor(frame / 2) % 2 === 0,
    // Quiet state only: calm colour while the disc is ready, amber
    // while it is away. No pulsing, no alarm colour.
    ledColor: p.canShoot ? style.led : AMBER,
  });
  ctx.restore();
}

function drawEnemy(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  e: EnemyState,
  pos: { x: number; y: number },
  camX: number,
  camY: number,
  frame: number,
): void {
  if (e.mode === "destroyed") return;
  const footY = pos.y - 19;
  const sx = pos.x - camX;
  const sy = footY - camY;
  if (sx < -90 || sx > VIEW_W + 90 || sy < -140 || sy > VIEW_H + 90) return;
  drawShadow(ctx, game, pos.x, footY, camX, camY, 29);

  if (e.mode === "beginShoot") {
    ctx.strokeStyle = "rgba(217,142,0,0.75)";
    ctx.lineWidth = 2.6;
    ctx.setLineDash([8, 7]);
    ctx.beginPath();
    ctx.moveTo(sx + e.facing * 24, sy - 57);
    ctx.lineTo(sx + e.facing * 190, sy - 57);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = AMBER;
    ctx.globalAlpha = 0.6 + 0.4 * Math.sin(frame * 0.6);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 34, 8, 0, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
    drawWarning(ctx, sx, sy - 112, frame, AMBER_LIGHT, INK);
  }
  if (e.mode === "beginSlash") {
    ctx.strokeStyle = VERMILION;
    ctx.globalAlpha = 0.65 + 0.35 * Math.sin(frame * 0.7);
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 40, 9, 0, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(sx, sy - 42);
    ctx.scale(e.facing, 1);
    ctx.strokeStyle = "rgba(214,58,31,0.55)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(0, 0, 52, -1.15, 0.75);
    ctx.stroke();
    ctx.restore();
    drawWarning(ctx, sx, sy - 112, frame, VERMILION, PAPER);
  }
  if (e.mode === "explode") {
    const progress = e.modeFrame / 25;
    for (let i = 0; i < 12; i++) {
      const angle = hash2(i, 41) * TAU;
      const dist = progress * (46 + hash2(i, 43) * 70);
      const px = sx + Math.cos(angle) * dist;
      const py = sy - 42 + Math.sin(angle) * dist + progress * progress * 42;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(angle + progress * 7);
      ctx.globalAlpha = 1 - progress;
      ctx.fillStyle = i % 3 === 0 ? AMBER_LIGHT : VERMILION_DARK;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-8, 5);
      ctx.lineTo(8, 3);
      ctx.lineTo(0, -9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = VERMILION;
    ctx.globalAlpha = 1 - progress;
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.arc(sx, sy - 42, 18 + progress * 66, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  ctx.save();
  ctx.translate(sx, sy);
  ctx.scale(e.facing, 1);
  const telegraph = e.mode === "beginShoot" || e.mode === "beginSlash";
  const style: FigureStyle = {
    suit: telegraph ? "#c1441f" : VERMILION,
    suitFar: VERMILION_DARK,
    suitLight: telegraph ? AMBER_LIGHT : VERMILION_LIGHT,
    outline: INK,
    trim: AMBER_LIGHT,
    visor: "#f7d08a",
    panel: "#e8e2d4",
    led: AMBER,
    bulk: 1.12,
    enemy: true,
  };
  drawFigure(ctx, enemyPose(e, e.modeFrame + (frame - game.frame)), style, {
    discOnBack: e.canShoot && e.mode === "normal",
    discColor: VERMILION,
    discDetail: PAPER,
    frame,
    hurtFlash: false,
    ledColor: style.led,
  });
  ctx.restore();
}

/**
 * The engine's aim disc respawns after each bounce cycle, so its own trail
 * is only the path so far. The renderer keeps the longest trail seen for
 * the current stance and draws that as the full preview line.
 */
const aimPreviewCache = new WeakMap<
  GameState,
  { key: string; points: { x: number; y: number }[] }
>();

function drawDiscs(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  prev: PositionSnapshot | null,
  alpha: number,
  camX: number,
  camY: number,
  frame: number,
): void {
  if (!game.player.hasAim) aimPreviewCache.delete(game);
  for (const disc of game.discs) {
    const pos = interpPos(prev?.discs.get(disc.id), disc, alpha);
    const sx = pos.x - camX;
    const sy = pos.y - camY;
    if (disc.kind === "aim") {
      // Predicted flight path as a dashed route line with a reticle.
      const player = game.player;
      const key = `${Math.round(player.x)},${Math.round(player.y)},${player.facing},${player.mode}`;
      const cached = aimPreviewCache.get(game);
      let preview = disc.trail;
      if (cached && cached.key === key && cached.points.length > disc.trail.length) {
        preview = cached.points;
      } else {
        aimPreviewCache.set(game, { key, points: [...disc.trail] });
      }
      if (preview.length > 1) {
        ctx.strokeStyle = game.reverse ? ULTRAMARINE_LIGHT : ULTRAMARINE;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 3.6;
        ctx.setLineDash([11, 8]);
        ctx.lineDashOffset = -frame * 1.6;
        ctx.beginPath();
        preview.forEach((point, i) => {
          if (i === 0) ctx.moveTo(point.x - camX, point.y - camY);
          else ctx.lineTo(point.x - camX, point.y - camY);
        });
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        const end = preview[preview.length - 1];
        if (end) {
          const ex = end.x - camX;
          const ey = end.y - camY;
          ctx.strokeStyle = game.reverse ? PAPER : INK;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(ex, ey, 11 + Math.sin(frame * 0.3) * 2, 0, TAU);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(ex - 17, ey);
          ctx.lineTo(ex - 7, ey);
          ctx.moveTo(ex + 7, ey);
          ctx.lineTo(ex + 17, ey);
          ctx.moveTo(ex, ey - 17);
          ctx.lineTo(ex, ey - 7);
          ctx.moveTo(ex, ey + 7);
          ctx.lineTo(ex, ey + 17);
          ctx.stroke();
          ctx.fillStyle = VERMILION;
          ctx.beginPath();
          ctx.arc(ex, ey, 3, 0, TAU);
          ctx.fill();
        }
      }
      drawDiscRing(
        ctx, sx, sy, 10,
        game.reverse ? ULTRAMARINE_LIGHT : ULTRAMARINE,
        frame * 0.7, 0.85, game.reverse ? INK : PAPER,
      );
      continue;
    }
    // The trail is the route line: thick, flat, in the thrower's colour,
    // with a pale core like a road marking.
    if (disc.trail.length > 1) {
      const rgb =
        disc.kind === "enemy"
          ? "214,58,31"
          : game.reverse
            ? "244,245,238"
            : "43,63,160";
      // Chunked into a few polylines instead of one stroke per segment,
      // so a long flight never costs more than ten strokes.
      const chunks = 5;
      for (const [width, alphaScale, color] of [
        [8, 0.95, rgb],
        [2.6, 0.6, game.reverse ? "27,30,34" : "244,245,238"],
      ] as const) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (let c = 0; c < chunks; c++) {
          const from = Math.floor((c / chunks) * (disc.trail.length - 1));
          const to = Math.floor(((c + 1) / chunks) * (disc.trail.length - 1));
          if (to <= from) continue;
          const t = (from + to) / 2 / disc.trail.length;
          ctx.strokeStyle = `rgba(${color},${((0.25 + 0.75 * t) * alphaScale).toFixed(3)})`;
          ctx.lineWidth = 2.5 + t * (width - 2.5);
          ctx.beginPath();
          for (let i = from; i <= to; i++) {
            const point = disc.trail[i];
            if (!point) continue;
            if (i === from) ctx.moveTo(point.x - camX, point.y - camY);
            else ctx.lineTo(point.x - camX, point.y - camY);
          }
          ctx.stroke();
        }
      }
    }
    const returning = disc.phase === "return";
    if (disc.kind === "enemy") {
      drawDiscRing(ctx, sx, sy, 12, VERMILION, frame * (returning ? -0.85 : 0.85), 1, PAPER);
    } else {
      drawDiscRing(
        ctx, sx, sy, 12,
        game.reverse ? PAPER : ULTRAMARINE,
        frame * (returning ? -0.85 : 0.85), 1, INK,
      );
    }
  }
}

// ----------------------------------------------------------------------- HUD

function drawHud(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  hud: HudInfo,
  frame: number,
): void {
  // Throw counter, top left: a small quiet plate. The count is a record,
  // not a budget, so no limit, stars or colour change ride along with it.
  plate(ctx, 12, 12, 104, 40, ENAMEL, INK, 2.5);
  drawDiscRing(
    ctx, 34, 32, 11,
    game.reverse ? INK : ULTRAMARINE,
    frame * 0.12, 1, game.reverse ? PAPER : INK,
  );
  ctx.fillStyle = INK;
  ctx.font = `700 12px ${FONT_JP}`;
  ctx.fillText("投擲", 54, 28);
  ctx.font = `600 17px ${FONT_DISPLAY}`;
  ctx.fillText(`${game.throws}`, 54, 46);

  // Level label: an ink tab at the top centre.
  const label = game.reverse
    ? `裏 ${game.internalLevel - 15} / 15`
    : `LEVEL ${game.internalLevel} / 15`;
  ctx.font = `700 16px ${FONT_DISPLAY}`;
  const labelW = ctx.measureText(label).width + 36;
  ctx.fillStyle = INK;
  ctx.fillRect(VIEW_W / 2 - labelW / 2, 12, labelW, 34);
  ctx.fillStyle = PAPER;
  ctx.textAlign = "center";
  ctx.fillText(label, VIEW_W / 2, 35);
  ctx.textAlign = "left";

  // Bonus possession and sound state, top right.
  plate(ctx, VIEW_W - 176, 12, 164, 54, ENAMEL, INK, 2.5);
  const p = game.player;
  ctx.globalAlpha = p.hasAim ? 1 : 0.25;
  ctx.strokeStyle = ULTRAMARINE;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(VIEW_W - 144, 36, 10, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(VIEW_W - 160, 36);
  ctx.lineTo(VIEW_W - 151, 36);
  ctx.moveTo(VIEW_W - 137, 36);
  ctx.lineTo(VIEW_W - 128, 36);
  ctx.moveTo(VIEW_W - 144, 20);
  ctx.lineTo(VIEW_W - 144, 29);
  ctx.moveTo(VIEW_W - 144, 43);
  ctx.lineTo(VIEW_W - 144, 52);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.globalAlpha = p.hasShield ? 1 : 0.25;
  const shx = VIEW_W - 104;
  ctx.beginPath();
  ctx.moveTo(shx, 21);
  ctx.quadraticCurveTo(shx + 12, 25, shx + 12, 33);
  ctx.quadraticCurveTo(shx + 12, 45, shx, 52);
  ctx.quadraticCurveTo(shx - 12, 45, shx - 12, 33);
  ctx.quadraticCurveTo(shx - 12, 25, shx, 21);
  ctx.closePath();
  ctx.fillStyle = EXIT_GREEN;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.globalAlpha = 1;
  // Speaker icon and volume bar.
  const spx = VIEW_W - 68;
  ctx.fillStyle = hud.muted ? VERMILION : INK;
  ctx.beginPath();
  ctx.moveTo(spx, 31);
  ctx.lineTo(spx + 6, 31);
  ctx.lineTo(spx + 13, 24);
  ctx.lineTo(spx + 13, 48);
  ctx.lineTo(spx + 6, 41);
  ctx.lineTo(spx, 41);
  ctx.closePath();
  ctx.fill();
  if (hud.muted) {
    ctx.strokeStyle = VERMILION;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(spx + 17, 29);
    ctx.lineTo(spx + 27, 43);
    ctx.moveTo(spx + 27, 29);
    ctx.lineTo(spx + 17, 43);
    ctx.stroke();
  } else {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.arc(spx + 14, 36, 6 + i * 5, -0.8, 0.8);
      ctx.stroke();
    }
  }
  ctx.fillStyle = "rgba(27,30,34,0.22)";
  ctx.fillRect(VIEW_W - 164, 56, 68, 5);
  ctx.fillStyle = hud.muted ? VERMILION : EXIT_GREEN;
  if (hud.volume > 0) {
    ctx.fillRect(VIEW_W - 164, 56, 68 * hud.volume, 5);
  }

  // Small control reminder.
  ctx.fillStyle = game.reverse ? "rgba(244,245,238,0.6)" : "rgba(27,30,34,0.62)";
  ctx.font = `600 11px ${FONT_JP}`;
  ctx.textAlign = "right";
  ctx.fillText("Esc: ポーズ   R: やり直し   M: 消音   F: 全画面", VIEW_W - 14, VIEW_H - 12);
  ctx.textAlign = "left";
}

// ------------------------------------------------------------------ main draw

export function drawGame(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  options: DrawOptions,
): void {
  const alpha = clamp(options.alpha, 0, 1);
  const frame = game.frame + alpha;
  const prevCam = options.prev?.camera;
  const camCx = prevCam && Math.abs(game.camera.cx - prevCam.cx) <= 90
    ? lerp(prevCam.cx, game.camera.cx, alpha)
    : game.camera.cx;
  const camCy = prevCam && Math.abs(game.camera.cy - prevCam.cy) <= 90
    ? lerp(prevCam.cy, game.camera.cy, alpha)
    : game.camera.cy;
  const shake = options.particles.shake;
  const shakeX = shake > 0 ? (Math.random() - 0.5) * 2 * shake : 0;
  const shakeY = shake > 0 ? (Math.random() - 0.5) * 2 * shake : 0;
  const camX = camCx - VIEW_W / 2 + shakeX;
  const camY = camCy - VIEW_H / 2 + shakeY;

  drawSky(ctx, game.reverse);
  // Reaching the exit lifts the fog: the way out literally clears.
  const fogLeft = 1 - options.particles.fogClear * 0.94;
  drawParallaxLayer(ctx, game, camX, camY, "bg2");
  drawFog(ctx, game.reverse, camX, frame, (game.reverse ? 1 : 0.7) * fogLeft);
  drawParallaxLayer(ctx, game, camX, camY, "bg1");
  drawMidground(ctx, game, camX, camY);
  drawFog(ctx, game.reverse, camX, frame + 40, (game.reverse ? 0.8 : 0.5) * fogLeft);

  drawDecor(ctx, game, camX, camY, false, frame);
  drawGoals(ctx, game, camX, camY, frame);
  for (const solid of game.solids) {
    if (!solid.broken) drawSolid(ctx, game, solid, camX, camY);
  }
  drawDoor(ctx, game, camX, camY, frame);
  drawSwitches(ctx, game, camX, camY, frame);
  drawBonuses(ctx, game, camX, camY, frame);
  drawHelps(ctx, game, camX, camY, frame);

  for (const enemy of game.enemies) {
    const pos = interpPos(options.prev?.enemies.get(enemy.id), enemy, alpha);
    drawEnemy(ctx, game, enemy, pos, camX, camY, frame);
  }
  const playerPos = interpPos(options.prev?.player, game.player, alpha);
  drawPlayer(ctx, game, playerPos, camX, camY, frame, options.particles);
  drawDiscs(ctx, game, options.prev, alpha, camX, camY, frame);
  // Low ground fog hugging the bottom edge only.
  ctx.save();
  ctx.globalAlpha = (game.reverse ? 0.14 : 0.10) * fogLeft;
  ctx.fillStyle = game.reverse ? "#9aa3ad" : PAPER;
  for (let i = 0; i < 4; i++) {
    const drift = ((frame * (0.2 + i * 0.06) + i * 300 - camX * 0.85) % 1100) - 175;
    ctx.beginPath();
    ctx.ellipse(drift, VIEW_H + 6, 260, 34, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  drawDecor(ctx, game, camX, camY, true, frame);
  options.particles.draw(ctx, camX, camY);

  // Door cutscene caption.
  if (game.meca) {
    plate(ctx, VIEW_W / 2 - 96, VIEW_H - 52, 192, 34, AMBER_LIGHT, INK, 2.5);
    ctx.fillStyle = INK;
    ctx.font = `700 15px ${FONT_JP}`;
    ctx.textAlign = "center";
    ctx.fillText("ドアが開きます", VIEW_W / 2, VIEW_H - 30);
    ctx.textAlign = "left";
  }

  // Event flash only; no vignette.
  if (options.particles.flash > 0) {
    ctx.fillStyle = `rgba(${options.particles.flashColor},${(options.particles.flash * 0.4).toFixed(3)})`;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }

  drawHud(ctx, game, options.hud, frame);
}

/**
 * Menu backdrop: a flat enamel plate, the city silhouette along the
 * bottom, and the one bold gesture — a thick route line bouncing across
 * the plate into a great disc ring. The reverse tab shows the ink side.
 */
export function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  timeMs: number,
  reverse: boolean,
): void {
  const frame = timeMs / (1000 / 30);
  drawSky(ctx, reverse);
  const horizon = VIEW_H - 92;
  for (const layer of [0, 1] as const) {
    const speed = layer === 0 ? 0.008 : 0.018;
    const offset = -((timeMs * speed) % 190);
    for (let i = -1; i < 6; i++) {
      const index = Math.floor((timeMs * speed) / 190) + i + layer * 100;
      const h = (layer === 0 ? 170 : 120) + hash2(index, 9) * (layer === 0 ? 190 : 150);
      const w = 118 + hash2(index, 11) * 52;
      const x = offset + i * 190;
      ctx.fillStyle = reverse
        ? layer === 0
          ? "#1e2126"
          : "#262a31"
        : layer === 0
          ? ENAMEL_DIM
          : ENAMEL_MID;
      ctx.fillRect(x, horizon - h, w, h);
      ctx.fillStyle = reverse ? "rgba(244,245,238,0.16)" : "rgba(244,245,238,0.45)";
      for (let wy = 0; wy < 7; wy++) {
        for (let wx = 0; wx < 4; wx++) {
          if (hash2(index * 37 + wx, wy * 11 + layer) > 0.66) {
            ctx.fillRect(x + 13 + wx * ((w - 26) / 4), horizon - h + 16 + wy * ((h - 30) / 7), 6, 8);
          }
        }
      }
    }
  }
  drawFog(ctx, reverse, 0, frame, reverse ? 0.9 : 0.6);
  ctx.fillStyle = reverse ? "#101214" : ENAMEL_DIM;
  ctx.fillRect(0, horizon, VIEW_W, VIEW_H - horizon);
  flatLine(ctx, 0, horizon, VIEW_W, horizon, reverse ? ENAMEL : INK, 3);

  // The great disc ring, cropped by the right edge.
  const cx = VIEW_W * 0.8;
  const cy = VIEW_H * 0.36;
  const ringColor = reverse ? PAPER : INK;
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 26;
  ctx.beginPath();
  ctx.arc(cx, cy, 138, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = reverse ? "rgba(244,245,238,0.45)" : "rgba(27,30,34,0.4)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, 104, 0, TAU);
  ctx.stroke();

  // The route line: thrown from the left, bouncing twice, into the ring.
  const routeColor = reverse ? PAPER : ULTRAMARINE;
  const creep = Math.sin(frame * 0.03) * 10;
  const points: [number, number][] = [
    [-20, VIEW_H * 0.78],
    [VIEW_W * 0.3, VIEW_H * 0.78],
    [VIEW_W * 0.5, VIEW_H * 0.56 + creep],
    [VIEW_W * 0.62, VIEW_H * 0.68],
    [cx - 30, cy + 16],
  ];
  ctx.strokeStyle = routeColor;
  ctx.lineWidth = 11;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  points.forEach(([px, py], i) => {
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.strokeStyle = reverse ? INK : PAPER;
  ctx.lineWidth = 3;
  ctx.beginPath();
  points.forEach(([px, py], i) => {
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  for (const [px, py] of points.slice(1, 4)) {
    ctx.fillStyle = reverse ? INK_DARK : ENAMEL;
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = routeColor;
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  drawDiscRing(ctx, cx, cy, 30, routeColor, frame * 0.06, 1, reverse ? INK : PAPER);
}
