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
import { starsFor } from "./rules.ts";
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

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  gravity: number;
  drag: number;
  shape: "spark" | "shard" | "dust" | "ring" | "glow";
  rotation: number;
  spin: number;
}

export class Particles {
  private items: Particle[] = [];
  shake = 0;
  flash = 0;
  flashColor = "255,255,255";

  clear(): void {
    this.items = [];
    this.shake = 0;
    this.flash = 0;
  }

  private add(p: Particle): void {
    if (this.items.length < 700) this.items.push(p);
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

  ring(x: number, y: number, color: string, size = 46): void {
    this.add({
      x, y, vx: 0, vy: 0, life: 16, maxLife: 16, size, color,
      gravity: 0, drag: 1, shape: "ring", rotation: 0, spin: 0,
    });
  }

  dust(x: number, y: number, count: number, spread = 26): void {
    for (let i = 0; i < count; i++) {
      const life = 16 + Math.random() * 20;
      this.add({
        x: x + (Math.random() - 0.5) * spread,
        y: y - Math.random() * 4,
        vx: (Math.random() - 0.5) * 2.4,
        vy: -0.4 - Math.random() * 1.1,
        life,
        maxLife: life,
        size: 3 + Math.random() * 6,
        color: "148,197,220",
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
    if (game.status !== "playing") return;
    if (p.mode === "slide" && Math.abs(p.vx) > 4) {
      this.burst(p.x - p.facing * 16, p.y - 4, 2, "125,211,252", 3.2, {
        gravity: 0.22, size: 1.8,
      });
      if (Math.random() < 0.5) this.dust(p.x - p.facing * 20, p.y - 2, 1, 12);
    }
    if (p.mode === "run" && Math.abs(p.vx) > 13 && game.frame % 4 === 0) {
      this.dust(p.x - p.facing * 12, p.y - 2, 1, 8);
    }
    for (const disc of game.discs) {
      if (disc.kind === "aim") continue;
      if (game.frame % 2 === 0) {
        const life = 9;
        this.add({
          x: disc.x, y: disc.y, vx: 0, vy: 0, life, maxLife: life,
          size: 7, color: disc.kind === "enemy" ? "251,113,133" : "103,232,249",
          gravity: 0, drag: 1, shape: "glow", rotation: 0, spin: 0,
        });
      }
    }
  }

  spawnForEvent(event: GameEvent, game: GameState): void {
    const { x, y } = event;
    switch (event.kind) {
      case "glassBreak":
        this.burst(x, y, 26, "165,243,252", 6.5, { shape: "shard", size: 4.5, gravity: 0.42 });
        this.burst(x, y, 10, "224,242,254", 3.5, { shape: "shard", size: 3 });
        this.shake = Math.max(this.shake, 3);
        break;
      case "enemyDie":
        this.burst(x, y - 46, 34, "251,146,60", 7, { gravity: 0.3 });
        this.burst(x, y - 46, 16, "254,215,170", 4, { shape: "shard", size: 4 });
        this.ring(x, y - 46, "251,146,60", 58);
        this.shake = Math.max(this.shake, 4);
        break;
      case "land":
        this.dust(x, y - 2, 7, 34);
        break;
      case "jump":
        this.dust(x, y - 2, 4, 22);
        break;
      case "doubleJump":
        this.ring(x, y - 8, "103,232,249", 34);
        this.burst(x, y - 6, 8, "103,232,249", 3, { gravity: 0.05 });
        break;
      case "switchActivate":
        this.burst(x + 15, y + 15, 18, "74,222,128", 4.5, { gravity: 0.08 });
        this.ring(x + 15, y + 15, "74,222,128", 44);
        break;
      case "bonusAim":
        this.burst(x + 45, y - 40, 22, "196,181,253", 4, { gravity: -0.04 });
        this.ring(x + 45, y - 40, "167,139,250", 52);
        break;
      case "bonusShield":
        this.burst(x + 45, y - 40, 22, "125,211,252", 4, { gravity: -0.04 });
        this.ring(x + 45, y - 40, "56,189,248", 52);
        break;
      case "shieldBlock":
        this.ring(x, y - 38, "56,189,248", 62);
        this.burst(x, y - 38, 14, "186,230,253", 4.5, { gravity: 0.05 });
        this.shake = Math.max(this.shake, 2.5);
        break;
      case "playerHurt":
        this.burst(x, y - 40, 20, "248,113,113", 5.5, { gravity: 0.25 });
        this.flash = 0.35;
        this.flashColor = "220,38,38";
        this.shake = Math.max(this.shake, 6);
        break;
      case "playerDie":
        this.burst(x, y - 40, 44, game.reverse ? "248,250,252" : "103,232,249", 7, {
          gravity: 0.12,
        });
        this.ring(x, y - 40, "248,113,113", 76);
        this.flash = 0.4;
        this.flashColor = "220,38,38";
        this.shake = Math.max(this.shake, 7);
        break;
      case "goal":
        for (let i = 0; i < 3; i++) {
          this.burst(x + 45, y + 45, 24, ["250,204,21", "74,222,128", "103,232,249"][i] ?? "250,204,21", 6, {
            gravity: 0.16,
          });
        }
        this.ring(x + 45, y + 45, "250,204,21", 84);
        this.flash = 0.3;
        this.flashColor = "250,204,21";
        break;
      case "slash":
      case "enemySlash":
        this.burst(x + game.player.facing * 34, y - 38, 6, "224,242,254", 3.4, { gravity: 0.05 });
        break;
      case "discBounce":
        this.burst(x, y, 5, "186,230,253", 2.6, { gravity: 0.1, size: 1.7 });
        break;
      case "doorOpening":
        this.dust(x, y + 42, 10, 70);
        this.shake = Math.max(this.shake, 2);
        break;
      case "doorOpen":
        this.burst(x, y, 12, "74,222,128", 3, { gravity: 0.05 });
        break;
      default:
        break;
    }
  }

  /** Advance by a fraction of a 30fps step (render-rate independent). */
  update(steps: number): void {
    const dt = clamp(steps, 0, 3);
    if (dt <= 0) return;
    for (const p of this.items) {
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
  }

  draw(ctx: CanvasRenderingContext2D, camX: number, camY: number): void {
    for (const p of this.items) {
      const t = clamp(p.life / p.maxLife, 0, 1);
      const sx = p.x - camX;
      const sy = p.y - camY;
      if (sx < -80 || sx > VIEW_W + 80 || sy < -80 || sy > VIEW_H + 80) continue;
      if (p.shape === "ring") {
        const r = p.size * (1.15 - t * 0.85);
        ctx.strokeStyle = `rgba(${p.color},${(t * 0.8).toFixed(3)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, TAU);
        ctx.stroke();
      } else if (p.shape === "dust") {
        ctx.fillStyle = `rgba(${p.color},${(t * 0.16).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, p.size * (1.6 - t * 0.6), 0, TAU);
        ctx.fill();
      } else if (p.shape === "glow") {
        ctx.fillStyle = `rgba(${p.color},${(t * 0.22).toFixed(3)})`;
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
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - p.vx * 1.7, sy - p.vy * 1.7);
        ctx.stroke();
      }
    }
  }
}

// ------------------------------------------------------------------- helpers

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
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
  if (filled) {
    ctx.fillStyle = "#facc15";
    ctx.shadowColor = "rgba(250,204,21,0.8)";
    ctx.shadowBlur = 8;
    ctx.fill();
    ctx.shadowBlur = 0;
  } else {
    ctx.fillStyle = "rgba(100,116,139,0.35)";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.7)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function glowLine(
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
  ctx.lineCap = "round";
  ctx.shadowColor = color;
  ctx.shadowBlur = 7;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.shadowBlur = 0;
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

function drawSky(ctx: CanvasRenderingContext2D, reverse: boolean, frame: number): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  if (reverse) {
    gradient.addColorStop(0, "#0b0714");
    gradient.addColorStop(0.55, "#120a24");
    gradient.addColorStop(1, "#05060f");
  } else {
    gradient.addColorStop(0, "#040816");
    gradient.addColorStop(0.55, "#071126");
    gradient.addColorStop(1, "#03050d");
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  // Distant stars / city lights, fixed to the screen with a slow twinkle.
  for (let i = 0; i < 90; i++) {
    const x = hash2(i, 7) * VIEW_W;
    const y = hash2(i, 13) * VIEW_H * 0.72;
    const twinkle = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(frame * 0.05 + i * 1.7));
    ctx.fillStyle = `rgba(186,230,253,${(twinkle * 0.5).toFixed(3)})`;
    ctx.fillRect(x, y, hash2(i, 21) > 0.85 ? 2 : 1.2, 1.2);
  }
}

/** One large background tile: towers, arches and lit windows in silhouette. */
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
  const base = layer === "bg2" ? (reverse ? "#100a20" : "#071222") : reverse ? "#160f2c" : "#0b1a2e";
  const rim = layer === "bg2" ? "rgba(56,189,248,0.10)" : "rgba(103,232,249,0.16)";
  const towers = 3 + Math.floor(seed * 3);
  for (let i = 0; i < towers; i++) {
    const t = hash2(Math.floor(seed * 997), i);
    const tw = (w / towers) * (0.55 + t * 0.5);
    const tx = sx + (i / towers) * w + t * 18;
    const th = h * (0.42 + hash2(i, Math.floor(seed * 331)) * 0.52);
    const ty = sy + h - th;
    ctx.fillStyle = base;
    ctx.fillRect(tx, ty, tw, th);
    // Stepped crown and a thin antenna with a beacon.
    ctx.fillRect(tx + tw * 0.18, ty - 14, tw * 0.64, 14);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(tx, ty + th);
    ctx.lineTo(tx, ty);
    ctx.lineTo(tx + tw, ty);
    ctx.lineTo(tx + tw, ty + th);
    ctx.stroke();
    const antennaX = tx + tw / 2;
    ctx.beginPath();
    ctx.moveTo(antennaX, ty - 14);
    ctx.lineTo(antennaX, ty - 40 - t * 26);
    ctx.stroke();
    ctx.fillStyle = "rgba(248,113,113,0.4)";
    ctx.beginPath();
    ctx.arc(antennaX, ty - 42 - t * 26, 2, 0, TAU);
    ctx.fill();
    // Lit windows.
    const cols = Math.max(2, Math.floor(tw / 26));
    const rows = Math.max(3, Math.floor(th / 34));
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        if (hash2(Math.floor(tx) + cx * 17, Math.floor(ty) + cy * 29) > 0.62) {
          ctx.fillStyle =
            layer === "bg2" ? "rgba(125,211,252,0.10)" : "rgba(186,230,253,0.17)";
          ctx.fillRect(tx + 7 + cx * ((tw - 14) / cols), ty + 12 + cy * ((th - 24) / rows), 5, 7);
        }
      }
    }
  }
  // A faint ring in some tiles, echoing the disc motif. It sits behind the
  // towers in value: a broken arc, never a full bright circle, so enemies
  // and switches always read first.
  if (seed > 0.78) {
    const cx = sx + w * (0.3 + seed * 0.4);
    const cy = sy + h * 0.34;
    const r = 34 + seed * 34;
    ctx.strokeStyle = layer === "bg2" ? "rgba(56,189,248,0.07)" : "rgba(103,232,249,0.10)";
    ctx.lineWidth = layer === "bg2" ? 3 : 4;
    ctx.beginPath();
    ctx.arc(cx, cy, r, seed * TAU, seed * TAU + TAU * 0.62);
    ctx.stroke();
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.72, seed * TAU + 0.8, seed * TAU + 0.8 + TAU * 0.4);
    ctx.stroke();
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
    // Procedural skyline fallback for levels without this layer.
    const offset = -((camX * factorX) % 180);
    for (let i = -1; i < 6; i++) {
      const seedIndex = Math.floor(camX * factorX / 180) + i;
      const h = 150 + hash2(seedIndex, layer === "bg2" ? 3 : 5) * 220;
      const x = offset + i * 180;
      ctx.fillStyle = layer === "bg2" ? "#071222" : "#0b1a2e";
      ctx.fillRect(x, VIEW_H - h, 128, h);
      ctx.strokeStyle = "rgba(56,189,248,0.11)";
      ctx.lineWidth = 1.4;
      ctx.strokeRect(x, VIEW_H - h, 128, h);
      for (let wy = 0; wy < 6; wy++) {
        for (let wx = 0; wx < 4; wx++) {
          if (hash2(seedIndex * 31 + wx, wy * 7) > 0.6) {
            ctx.fillStyle = "rgba(186,230,253,0.14)";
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

/** In-world decoration behind (depth<0) and in front of (depth>0) the action. */
function drawDecor(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  camX: number,
  camY: number,
  front: boolean,
  frame: number,
): void {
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
      // Shimmering vertical streaks, like light on a polished floor.
      ctx.save();
      ctx.globalAlpha = front ? 0.10 : 0.2;
      for (let i = 0; i < 7; i++) {
        const lx = sx + ((i + hash2(i, Math.floor(seed * 100))) / 7) * rect.w;
        const wobble = Math.sin(frame * 0.09 + i * 1.3 + seed * 9) * 3;
        const grad = ctx.createLinearGradient(0, sy, 0, sy + rect.h);
        grad.addColorStop(0, "rgba(103,232,249,0.55)");
        grad.addColorStop(1, "rgba(103,232,249,0)");
        ctx.fillStyle = grad;
        ctx.fillRect(lx + wobble, sy, 2.4, rect.h * (0.5 + hash2(i, 3) * 0.5));
      }
      ctx.restore();
      continue;
    }
    const variant = Math.floor(seed * 5);
    ctx.save();
    if (front) {
      // Foreground pieces frame the scene; keep them translucent outlines so
      // they never hide the player.
      ctx.globalAlpha = 0.10;
      ctx.strokeStyle = "rgba(56,189,248,0.6)";
      ctx.lineWidth = 3;
      if (variant % 2 === 0) {
        ctx.strokeRect(sx + 4, sy + 4, Math.min(rect.w - 8, 84), rect.h - 8);
        glowLine(ctx, sx + 4, sy + 4, sx + 4, sy + rect.h - 4, "rgba(103,232,249,0.8)", 2);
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
    ctx.globalAlpha = 0.62;
    if (variant === 0) {
      // Pillar with a lit spine.
      const w = Math.min(54, rect.w * 0.6);
      const x = sx + (rect.w - w) / 2;
      ctx.fillStyle = "#071222";
      ctx.fillRect(x, sy, w, rect.h);
      ctx.strokeStyle = "rgba(56,189,248,0.22)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, sy, w, rect.h);
      glowLine(ctx, x + w / 2, sy + 8, x + w / 2, sy + rect.h - 8, "rgba(103,232,249,0.3)", 2);
      for (let y = sy + 26; y < sy + rect.h - 12; y += 44) {
        ctx.fillStyle = "rgba(186,230,253,0.28)";
        ctx.fillRect(x + w / 2 - 5, y, 10, 3);
      }
    } else if (variant === 1) {
      // Arch / doorway silhouette.
      ctx.strokeStyle = "rgba(56,189,248,0.28)";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(sx + 12, sy + rect.h);
      ctx.lineTo(sx + 12, sy + rect.h * 0.32);
      ctx.quadraticCurveTo(sx + rect.w / 2, sy - rect.h * 0.08, sx + rect.w - 12, sy + rect.h * 0.32);
      ctx.lineTo(sx + rect.w - 12, sy + rect.h);
      ctx.stroke();
      ctx.fillStyle = "rgba(10,28,50,0.42)";
      ctx.fillRect(sx + 18, sy + rect.h * 0.3, rect.w - 36, rect.h * 0.7);
    } else if (variant === 2) {
      // Wall panel with vents and status lights.
      ctx.fillStyle = "#061120";
      roundRectPath(ctx, sx + 6, sy + 10, rect.w - 12, Math.min(rect.h - 20, 150), 8);
      ctx.fill();
      ctx.strokeStyle = "rgba(56,189,248,0.24)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = "rgba(20,44,74,0.85)";
        ctx.fillRect(sx + 20, sy + 28 + i * 18, rect.w - 40, 7);
      }
      for (let i = 0; i < 3; i++) {
        const on = Math.sin(frame * 0.07 + seed * 20 + i * 2.1) > 0;
        ctx.fillStyle = on ? "#4ade80" : "rgba(74,222,128,0.25)";
        ctx.beginPath();
        ctx.arc(sx + 24 + i * 18, sy + 22, 3.4, 0, TAU);
        ctx.fill();
      }
    } else if (variant === 3) {
      // Diagonal truss.
      ctx.strokeStyle = "rgba(56,189,248,0.2)";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(sx, sy + rect.h);
      ctx.lineTo(sx + rect.w, sy);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + rect.w, sy + rect.h);
      ctx.stroke();
      ctx.strokeStyle = "rgba(103,232,249,0.26)";
      ctx.lineWidth = 1.6;
      ctx.strokeRect(sx + 2, sy + 2, rect.w - 4, rect.h - 4);
    } else {
      // Hanging light fixture.
      const cx = sx + rect.w / 2;
      ctx.strokeStyle = "rgba(148,197,220,0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, sy);
      ctx.lineTo(cx, sy + 34);
      ctx.stroke();
      const grad = ctx.createRadialGradient(cx, sy + 48, 2, cx, sy + 48, 74);
      grad.addColorStop(0, "rgba(186,230,253,0.28)");
      grad.addColorStop(1, "rgba(186,230,253,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, sy + 48, 74, 0, TAU);
      ctx.fill();
      ctx.fillStyle = "#e0f2fe";
      ctx.beginPath();
      ctx.arc(cx, sy + 42, 6, 0, TAU);
      ctx.fill();
      glowLine(ctx, cx - 26, sy + 36, cx + 26, sy + 36, "rgba(103,232,249,0.9)", 3);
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
  frame: number,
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

  if (glass) {
    // A pane, not a block: pale translucent fill, a bright frame, broad
    // diagonal reflections, and an irregular fracture web spreading from
    // one impact point near a corner.
    const seed = hashString(s.id);
    const grad = ctx.createLinearGradient(x, y, x + s.w, y + s.h);
    grad.addColorStop(0, "rgba(207,250,254,0.34)");
    grad.addColorStop(0.45, "rgba(125,211,252,0.14)");
    grad.addColorStop(1, "rgba(56,189,248,0.26)");
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, s.w, s.h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, s.w, s.h);
    ctx.clip();
    // Two reflection bands sweeping across the pane.
    for (const [offset, width, alpha] of [[0.08, 0.3, 0.16], [0.58, 0.12, 0.22]] as const) {
      ctx.fillStyle = `rgba(255,255,255,${alpha})`;
      ctx.beginPath();
      ctx.moveTo(x + s.w * offset, y + s.h);
      ctx.lineTo(x + s.w * (offset + 0.34), y);
      ctx.lineTo(x + s.w * (offset + 0.34 + width), y);
      ctx.lineTo(x + s.w * (offset + width), y + s.h);
      ctx.closePath();
      ctx.fill();
    }
    // Fracture web: jittered radial cracks of uneven length from an
    // off-centre impact point, joined by two broken concentric arcs.
    const ix = x + s.w * (0.24 + seed * 0.2);
    const iy = y + s.h * (0.3 + hash2(Math.floor(seed * 997), 5) * 0.25);
    const spokes = 7;
    const spokeEnds: [number, number][] = [];
    ctx.strokeStyle = "rgba(240,249,255,0.66)";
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
      ctx.lineWidth = i % 3 === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(ix, iy);
      ctx.lineTo(mx, my);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      // A short branch off the middle of longer cracks.
      if (reach > Math.min(s.w, s.h) * 0.62) {
        const branch = angle + (hash2(i, 9) > 0.5 ? 0.62 : -0.62);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + Math.cos(branch) * reach * 0.3, my + Math.sin(branch) * reach * 0.3);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = "rgba(224,242,254,0.42)";
    ctx.lineWidth = 1;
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
    // Impact point: a small bright chip.
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(ix, iy, 2.4, 0, TAU);
    ctx.fill();
    ctx.restore();
    // Frame: outer bright edge plus a fainter inner line, like a set pane.
    ctx.strokeStyle = "rgba(207,250,254,0.95)";
    ctx.lineWidth = 2.4;
    ctx.strokeRect(x + 1.2, y + 1.2, s.w - 2.4, s.h - 2.4);
    ctx.strokeStyle = "rgba(165,243,252,0.4)";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 6, y + 6, s.w - 12, s.h - 12);
    if (topExposed) glowLine(ctx, x, y + 1, x + s.w, y + 1, "rgba(240,249,255,0.98)", 3);
    return;
  }

  if (isPlatform) {
    const hanging = s.kind === "platform-bottom";
    const grad = ctx.createLinearGradient(x, y, x, y + s.h);
    grad.addColorStop(0, "#2c4f76");
    grad.addColorStop(0.22, "#1e3a5c");
    grad.addColorStop(1, "#12263f");
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, s.w, s.h);
    ctx.strokeStyle = "rgba(165,243,252,0.8)";
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, s.w - 2, s.h - 2);
    // Bright walking surface on top, always: a lit slab band with a
    // white-cyan core line, readable against every background panel.
    ctx.fillStyle = "rgba(125,211,252,0.34)";
    ctx.fillRect(x, y, s.w, 9);
    glowLine(ctx, x, y + 1.8, x + s.w, y + 1.8, "#a5f3fc", 3.6);
    // Chevron direction tells top slabs from hanging slabs.
    ctx.strokeStyle = "rgba(186,230,253,0.6)";
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const cx = x + s.w * (0.25 + i * 0.25);
      const cy = y + s.h * 0.58;
      ctx.beginPath();
      if (hanging) {
        ctx.moveTo(cx - 9, cy - 6);
        ctx.lineTo(cx, cy + 5);
        ctx.lineTo(cx + 9, cy - 6);
      } else {
        ctx.moveTo(cx - 9, cy + 6);
        ctx.lineTo(cx, cy - 5);
        ctx.lineTo(cx + 9, cy + 6);
      }
      ctx.stroke();
    }
    // Support struts on the underside.
    ctx.strokeStyle = "rgba(56,110,160,0.8)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x + 10, y + s.h);
    ctx.lineTo(x + 24, y + s.h - 12);
    ctx.moveTo(x + s.w - 10, y + s.h);
    ctx.lineTo(x + s.w - 24, y + s.h - 12);
    ctx.stroke();
    return;
  }

  // Solid block.
  const grad = ctx.createLinearGradient(x, y, x, y + s.h);
  grad.addColorStop(0, topExposed ? "#31557e" : "#213c5c");
  grad.addColorStop(0.3, "#1d3554");
  grad.addColorStop(1, "#101f36");
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, s.w, s.h);
  // Panel seams.
  ctx.strokeStyle = "rgba(10,24,44,0.55)";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(x + 5.5, y + 5.5, s.w - 11, s.h - 11);
  if (topExposed) {
    ctx.fillStyle = "rgba(125,211,252,0.30)";
    ctx.fillRect(x, y, s.w, 10);
    glowLine(ctx, x, y + 1.8, x + s.w, y + 1.8, "#7dd3fc", 3.8);
    ctx.fillStyle = "rgba(240,249,255,0.9)";
    ctx.fillRect(x, y, s.w, 1.6);
    // Edge lights along the walking surface.
    for (let i = 0; i < 3; i++) {
      const lx = x + 16 + i * ((s.w - 32) / 2);
      const pulse = 0.55 + 0.45 * Math.sin(frame * 0.08 + lx * 0.02);
      ctx.fillStyle = `rgba(165,243,252,${pulse.toFixed(3)})`;
      ctx.fillRect(lx - 5, y + 6, 10, 2.6);
    }
  }
  if (bottomExposed && !topExposed) {
    ctx.strokeStyle = "rgba(125,211,252,0.65)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x, y + s.h - 1.2);
    ctx.lineTo(x + s.w, y + s.h - 1);
    ctx.stroke();
  }
  if (leftExposed) {
    ctx.strokeStyle = "rgba(165,243,252,0.72)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x + 1, y);
    ctx.lineTo(x + 1, y + s.h);
    ctx.stroke();
  }
  if (rightExposed) {
    ctx.strokeStyle = "rgba(165,243,252,0.72)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x + s.w - 1, y);
    ctx.lineTo(x + s.w - 1, y + s.h);
    ctx.stroke();
  }
  // Rivets.
  ctx.fillStyle = "rgba(186,230,253,0.65)";
  for (const [rx, ry] of [[11, 11], [s.w - 11, 11], [11, s.h - 11], [s.w - 11, s.h - 11]] as const) {
    ctx.beginPath();
    ctx.arc(x + rx, y + ry, 2, 0, TAU);
    ctx.fill();
  }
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
    // Frame: border strips only, so an open door shows a dark doorway
    // instead of a solid slab.
    ctx.fillStyle = `rgba(10,8,4,${(0.88 * (1 - progress)).toFixed(3)})`;
    ctx.fillRect(x, y, door.w, door.h);
    if (progress > 0) {
      const inner = ctx.createLinearGradient(x, y, x + door.w, y);
      inner.addColorStop(0, "rgba(245,158,11,0.05)");
      inner.addColorStop(0.5, `rgba(253,224,71,${(0.16 * progress).toFixed(3)})`);
      inner.addColorStop(1, "rgba(245,158,11,0.05)");
      ctx.fillStyle = inner;
      ctx.fillRect(x, y, door.w, door.h);
    }
    ctx.fillStyle = "#2a1e08";
    ctx.fillRect(x - 6, y - 6, door.w + 12, 7);
    ctx.fillRect(x - 6, y + door.h - 1, door.w + 12, 7);
    ctx.fillRect(x - 6, y - 6, 7, door.h + 12);
    ctx.fillRect(x + door.w - 1, y - 6, 7, door.h + 12);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.4;
    ctx.strokeRect(x - 5, y - 5, door.w + 10, door.h + 10);
    // Sliding panels.
    const panelW = (door.w / 2) * (1 - progress);
    for (const side of [0, 1] as const) {
      const px = side === 0 ? x : x + door.w - panelW;
      if (panelW < 2) continue;
      const grad = ctx.createLinearGradient(px, y, px + panelW, y);
      grad.addColorStop(0, "#4a3410");
      grad.addColorStop(0.5, "#6b4d16");
      grad.addColorStop(1, "#3a2a0c");
      ctx.fillStyle = grad;
      ctx.fillRect(px, y, panelW, door.h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, y, panelW, door.h);
      ctx.clip();
      // Hazard stripes.
      ctx.fillStyle = "rgba(245,158,11,0.55)";
      for (let i = -2; i < 7; i++) {
        ctx.beginPath();
        const sx = px + i * 18;
        ctx.moveTo(sx, y + door.h);
        ctx.lineTo(sx + 10, y + door.h);
        ctx.lineTo(sx + 10 + door.h * 0.42, y);
        ctx.lineTo(sx + door.h * 0.42, y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      ctx.strokeStyle = "rgba(251,191,36,0.85)";
      ctx.lineWidth = 1.8;
      ctx.strokeRect(px + 1, y + 1, panelW - 2, door.h - 2);
    }
    if (progress > 0 && progress < 1) {
      // Light spilling through the gap.
      const gapW = door.w * progress;
      const grad = ctx.createLinearGradient(x + door.w / 2 - gapW / 2, y, x + door.w / 2 + gapW / 2, y);
      grad.addColorStop(0, "rgba(253,224,71,0)");
      grad.addColorStop(0.5, "rgba(253,224,71,0.4)");
      grad.addColorStop(1, "rgba(253,224,71,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(x + door.w / 2 - gapW / 2, y, gapW, door.h);
    }
    // Status lamp: red closed, blinking amber during the camera move,
    // green once open.
    const lamp =
      door.state === "open"
        ? "#4ade80"
        : door.state === "camera" || door.state === "opening"
          ? Math.sin(frame * 0.55) > 0
            ? "#fbbf24"
            : "#92400e"
          : "#ef4444";
    ctx.fillStyle = lamp;
    ctx.shadowColor = lamp;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(x + door.w / 2, y - 13, 5.5, 0, TAU);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(251,191,36,0.8)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x + door.w / 2, y - 13, 9, 0, TAU);
    ctx.stroke();
    void game;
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
    const color = sw.activated ? "#4ade80" : "#f472b6";
    // Mounting plate.
    ctx.fillStyle = "#1a1024";
    roundRectPath(ctx, x, y, sw.w, sw.h, 7);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.shadowColor = color;
    ctx.shadowBlur = sw.activated ? 6 : 10 + 6 * Math.sin(frame * 0.22);
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Inner diamond button; fills and turns green once hit.
    const r = Math.min(sw.w, sw.h) * 0.32;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    if (sw.activated) {
      ctx.fillStyle = "rgba(74,222,128,0.85)";
      ctx.fill();
      ctx.strokeStyle = "#bbf7d0";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.55, cy);
      ctx.lineTo(cx - r * 0.15, cy + r * 0.45);
      ctx.lineTo(cx + r * 0.6, cy - r * 0.45);
      ctx.stroke();
    } else {
      ctx.fillStyle = "rgba(244,114,182,0.28)";
      ctx.fill();
      ctx.strokeStyle = "#fbcfe8";
      ctx.lineWidth = 2;
      ctx.stroke();
      // Pulsing target ring: "hit this".
      const pulse = 0.5 + 0.5 * Math.sin(frame * 0.22);
      ctx.strokeStyle = `rgba(244,114,182,${(0.35 + pulse * 0.5).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 7 + pulse * 5, 0, TAU);
      ctx.stroke();
    }
    // Bolts.
    ctx.fillStyle = "rgba(251,207,232,0.8)";
    for (const [bx, by] of [[x + 7, y + 7], [x + sw.w - 7, y + 7], [x + 7, y + sw.h - 7], [x + sw.w - 7, y + sw.h - 7]] as const) {
      ctx.beginPath();
      ctx.arc(bx, by, 2.2, 0, TAU);
      ctx.fill();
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
    // Light column.
    const grad = ctx.createLinearGradient(cx, y - 130, cx, y + 90);
    grad.addColorStop(0, "rgba(250,204,21,0)");
    grad.addColorStop(1, "rgba(250,204,21,0.28)");
    ctx.fillStyle = grad;
    ctx.fillRect(cx - 30, y - 130, 60, 220);
    // Portal arch.
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 5;
    ctx.shadowColor = "rgba(250,204,21,0.85)";
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(x + 8, y + 90);
    ctx.lineTo(x + 8, y + 34);
    ctx.quadraticCurveTo(cx, y - 14, x + 82, y + 34);
    ctx.lineTo(x + 82, y + 90);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(74,222,128,0.85)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x + 18, y + 90);
    ctx.lineTo(x + 18, y + 38);
    ctx.quadraticCurveTo(cx, y + 2, x + 72, y + 38);
    ctx.lineTo(x + 72, y + 90);
    ctx.stroke();
    // Rotating inner ring with orbiting sparks.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(frame * 0.045);
    ctx.strokeStyle = "rgba(253,224,71,0.9)";
    ctx.lineWidth = 3;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(0, 0, 26, (i * TAU) / 4, (i * TAU) / 4 + TAU / 6);
      ctx.stroke();
    }
    ctx.restore();
    for (let i = 0; i < 5; i++) {
      const angle = frame * 0.09 + (i * TAU) / 5;
      const px = cx + Math.cos(angle) * 34;
      const py = cy + Math.sin(angle) * 34 - 4;
      ctx.fillStyle = "#fef08a";
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, TAU);
      ctx.fill();
    }
    // Rising chevrons.
    ctx.strokeStyle = "rgba(254,240,138,0.9)";
    ctx.lineWidth = 3;
    for (let i = 0; i < 2; i++) {
      const lift = ((frame * 1.1 + i * 17) % 34) - 17;
      const cyChevron = cy + 16 - lift;
      ctx.globalAlpha = 1 - Math.abs(lift) / 22;
      ctx.beginPath();
      ctx.moveTo(cx - 13, cyChevron + 7);
      ctx.lineTo(cx, cyChevron - 6);
      ctx.lineTo(cx + 13, cyChevron + 7);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fef9c3";
    ctx.font = "700 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("GOAL", cx, y - 16);
    ctx.textAlign = "left";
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
    const color = aim ? "#a78bfa" : "#38bdf8";
    const light = aim ? "#ede9fe" : "#e0f2fe";
    // Halo and rotating dashed ring.
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 44);
    grad.addColorStop(0, aim ? "rgba(167,139,250,0.5)" : "rgba(56,189,248,0.5)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 44, 0, TAU);
    ctx.fill();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(frame * 0.05 * (aim ? 1 : -1));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([9, 7]);
    ctx.beginPath();
    ctx.arc(0, 0, 27, 0, TAU);
    ctx.stroke();
    ctx.restore();
    ctx.setLineDash([]);
    // Capsule body.
    ctx.fillStyle = aim ? "#2e1065" : "#082f49";
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(cx, cy, 19, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (aim) {
      // Crosshair icon.
      ctx.strokeStyle = light;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, cy, 9, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 14, cy);
      ctx.lineTo(cx - 5, cy);
      ctx.moveTo(cx + 5, cy);
      ctx.lineTo(cx + 14, cy);
      ctx.moveTo(cx, cy - 14);
      ctx.lineTo(cx, cy - 5);
      ctx.moveTo(cx, cy + 5);
      ctx.lineTo(cx, cy + 14);
      ctx.stroke();
      ctx.fillStyle = "#f472b6";
      ctx.beginPath();
      ctx.arc(cx, cy, 2.6, 0, TAU);
      ctx.fill();
    } else {
      // Shield icon.
      ctx.beginPath();
      ctx.moveTo(cx, cy - 13);
      ctx.quadraticCurveTo(cx + 11, cy - 9, cx + 11, cy - 2);
      ctx.quadraticCurveTo(cx + 11, cy + 8, cx, cy + 14);
      ctx.quadraticCurveTo(cx - 11, cy + 8, cx - 11, cy - 2);
      ctx.quadraticCurveTo(cx - 11, cy - 9, cx, cy - 13);
      ctx.closePath();
      ctx.fillStyle = "rgba(56,189,248,0.55)";
      ctx.fill();
      ctx.strokeStyle = light;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 9);
      ctx.lineTo(cx, cy + 10);
      ctx.stroke();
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
    // Floating hint sign.
    ctx.fillStyle = "rgba(8,47,73,0.92)";
    roundRectPath(ctx, cx - 34, cy - 24, 68, 44, 9);
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2.2;
    ctx.shadowColor = "rgba(56,189,248,0.7)";
    ctx.shadowBlur = 9;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#bae6fd";
    ctx.font = "800 24px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("?", cx - 16, cy + 9);
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.fillStyle = "#e0f2fe";
    ctx.fillText("HINT", cx + 13, cy + 4);
    ctx.textAlign = "left";
    // Stem down to the ground point.
    ctx.strokeStyle = "rgba(56,189,248,0.55)";
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(cx, cy + 20);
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
  return {
    pelvis: [0, -38],
    chest: [2, -58],
    head: [4, -72],
    elbowNear: [10, -44],
    handNear: [14, -30],
    elbowFar: [-8, -44],
    handFar: [-12, -30],
    kneeNear: [8, -20],
    footNear: [10, -1],
    kneeFar: [-7, -20],
    footFar: [-10, -1],
    discInHand: false,
    slash: null,
    alpha: 1,
    rotation: 0,
    ...overrides,
  };
}

function playerPose(p: PlayerState, phase: number): Pose {
  const t = phase;
  switch (p.anim) {
    case "wait": {
      const bob = Math.sin(t * 0.11) * 1.6;
      const sway = Math.sin(t * 0.11) * 2.4;
      return pose({
        pelvis: [0, -38 + bob],
        chest: [2, -58 + bob],
        head: [4, -72 + bob],
        elbowNear: [11, -44 + bob],
        handNear: [15 + sway, -29 + bob],
        elbowFar: [-8, -44 + bob],
        handFar: [-13 - sway, -29 + bob],
      });
    }
    case "walk": {
      const speed = Math.max(4, Math.abs(p.vx));
      const stride = t * (0.3 + speed * 0.016);
      const swing = Math.sin(stride);
      const swingFar = Math.sin(stride + Math.PI);
      const bob = -Math.abs(Math.cos(stride)) * 3.2;
      const lean = clamp(speed * 0.55, 2, 10);
      const leg = (s: number): { knee: Point; foot: Point } => ({
        foot: [s * 21, -1 - Math.max(0, -s) * 7],
        knee: [s * 13 + 6, -20 - Math.max(0, Math.cos(stride)) * 0],
      });
      const near = leg(swing);
      const far = leg(swingFar);
      // Lift the knee of the leg that is swinging forward.
      near.knee = [swing * 13 + 7, -21 - Math.max(0, Math.cos(stride)) * 6];
      far.knee = [swingFar * 13 + 7, -21 - Math.max(0, -Math.cos(stride)) * 6];
      return pose({
        pelvis: [lean * 0.4, -38 + bob],
        chest: [2 + lean, -58 + bob],
        head: [5 + lean, -72 + bob],
        elbowNear: [8 + lean - swing * 9, -45 + bob],
        handNear: [12 + lean - swing * 17, -31 + bob],
        elbowFar: [-6 + lean - swingFar * 9, -45 + bob],
        handFar: [-9 + lean - swingFar * 17, -31 + bob],
        kneeNear: near.knee,
        footNear: near.foot,
        kneeFar: far.knee,
        footFar: far.foot,
      });
    }
    case "jump": {
      const rise = clamp(-p.vy / 25, 0, 1);
      return pose({
        pelvis: [1, -40],
        chest: [5, -60],
        head: [8, -74],
        elbowNear: [16, -58 - rise * 8],
        handNear: [24, -72 - rise * 10],
        elbowFar: [-12, -52],
        handFar: [-20, -62],
        kneeNear: [16, -28],
        footNear: [8, -12],
        kneeFar: [-4, -24],
        footFar: [-16, -8],
      });
    }
    case "doubleJump":
    case "flip": {
      const progress = clamp(t / 15, 0, 1);
      return pose({
        pelvis: [0, -42],
        chest: [4, -60],
        head: [7, -73],
        elbowNear: [15, -50],
        handNear: [10, -34],
        elbowFar: [-10, -52],
        handFar: [-16, -38],
        kneeNear: [15, -30],
        footNear: [4, -16],
        kneeFar: [-2, -27],
        footFar: [-13, -14],
        rotation: -progress * TAU,
      });
    }
    case "fall": {
      const windmill = Math.sin(t * 0.55);
      const windmillFar = Math.sin(t * 0.55 + Math.PI);
      return pose({
        pelvis: [-1, -39],
        chest: [1, -59],
        head: [4, -73],
        elbowNear: [15, -62 + windmill * 9],
        handNear: [25, -76 + windmill * 13],
        elbowFar: [-14, -62 + windmillFar * 9],
        handFar: [-24, -76 + windmillFar * 13],
        kneeNear: [10, -23],
        footNear: [16, -6],
        kneeFar: [-8, -25],
        footFar: [-15, -10],
      });
    }
    case "duck": {
      const bob = Math.sin(t * 0.13) * 1.2;
      return pose({
        pelvis: [-4, -23 + bob],
        chest: [6, -40 + bob],
        head: [12, -52 + bob],
        elbowNear: [16, -30 + bob],
        handNear: [22, -16 + bob],
        elbowFar: [-8, -30 + bob],
        handFar: [-14, -15 + bob],
        kneeNear: [16, -14],
        footNear: [14, -1],
        kneeFar: [-13, -13],
        footFar: [-15, -1],
      });
    }
    case "aim": {
      const crouching = p.mode === "duck";
      const base = crouching ? 15 : 0;
      const track = Math.sin(t * 0.16) * 2;
      return pose({
        pelvis: [crouching ? -4 : 0, -38 + base],
        chest: [crouching ? 6 : 3, -58 + base],
        head: [crouching ? 12 : 6, -72 + base],
        elbowNear: [20, -56 + base + track],
        handNear: [36, -55 + base + track],
        elbowFar: [-10, -46 + base],
        handFar: [-4, -34 + base],
        kneeNear: crouching ? [16, -14] : [9, -20],
        footNear: crouching ? [14, -1] : [12, -1],
        kneeFar: crouching ? [-13, -13] : [-8, -20],
        footFar: crouching ? [-15, -1] : [-12, -1],
        discInHand: true,
      });
    }
    case "slide": {
      return pose({
        pelvis: [-8, -15],
        chest: [2, -27],
        head: [12, -35],
        elbowNear: [8, -14],
        handNear: [20, -5],
        elbowFar: [-16, -22],
        handFar: [-26, -8],
        kneeNear: [20, -10],
        footNear: [38, -3],
        kneeFar: [-2, -8],
        footFar: [-18, -2],
      });
    }
    case "recept": {
      const squash = Math.sin(clamp(t / 5, 0, 1) * Math.PI) * 7;
      return pose({
        pelvis: [0, -34 + squash],
        chest: [5, -53 + squash],
        head: [8, -67 + squash],
        elbowNear: [15, -38 + squash],
        handNear: [21, -24 + squash],
        elbowFar: [-10, -38 + squash],
        handFar: [-17, -25 + squash],
        kneeNear: [14, -17],
        footNear: [13, -1],
        kneeFar: [-11, -17],
        footFar: [-13, -1],
      });
    }
    case "shoot": {
      const recoil = Math.max(0, 5 - t) * 1.4;
      return pose({
        pelvis: [-2, -38],
        chest: [1 - recoil, -58],
        head: [5 - recoil, -72],
        elbowNear: [20, -57],
        handNear: [37, -56],
        elbowFar: [-12, -48],
        handFar: [-21, -38],
        kneeNear: [9, -20],
        footNear: [13, -1],
        kneeFar: [-9, -20],
        footFar: [-14, -1],
      });
    }
    case "shootJump": {
      return pose({
        pelvis: [0, -40],
        chest: [5, -60],
        head: [8, -74],
        elbowNear: [20, -54],
        handNear: [36, -48],
        elbowFar: [-13, -54],
        handFar: [-22, -66],
        kneeNear: [15, -28],
        footNear: [7, -12],
        kneeFar: [-5, -24],
        footFar: [-17, -9],
      });
    }
    case "duckShoot": {
      return pose({
        pelvis: [-4, -23],
        chest: [6, -40],
        head: [12, -52],
        elbowNear: [18, -50],
        handNear: [30, -66],
        elbowFar: [-8, -30],
        handFar: [-15, -16],
        kneeNear: [16, -14],
        footNear: [14, -1],
        kneeFar: [-13, -13],
        footFar: [-15, -1],
      });
    }
    case "slideShoot": {
      return pose({
        pelvis: [-8, -15],
        chest: [2, -27],
        head: [12, -35],
        elbowNear: [16, -38],
        handNear: [30, -54],
        elbowFar: [-16, -20],
        handFar: [-27, -7],
        kneeNear: [20, -10],
        footNear: [38, -3],
        kneeFar: [-2, -8],
        footFar: [-18, -2],
      });
    }
    case "slash": {
      const progress = clamp(p.modeFrame / 12, 0, 1);
      const angle = -2.2 + progress * 3.1;
      const shoulder: Point = [3, -57];
      const hand: Point = [
        shoulder[0] + Math.cos(angle) * 36,
        shoulder[1] + Math.sin(angle) * 36,
      ];
      return pose({
        pelvis: [2, -37],
        chest: [7, -57],
        head: [11, -71],
        elbowNear: [(shoulder[0] + hand[0]) / 2 + 4, (shoulder[1] + hand[1]) / 2 - 3],
        handNear: hand,
        elbowFar: [-12, -47],
        handFar: [-22, -36],
        kneeNear: [12, -19],
        footNear: [16, -1],
        kneeFar: [-10, -20],
        footFar: [-15, -1],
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
        pelvis: [-5 * flinch, -36],
        chest: [-6 * flinch, -56],
        head: [-7 * flinch, -70],
        elbowNear: [8, -62],
        handNear: [18, -76],
        elbowFar: [-16, -60],
        handFar: [-27, -72],
        kneeNear: [10, -19],
        footNear: [14, -1],
        kneeFar: [-10, -20],
        footFar: [-15, -1],
      });
    }
    case "win": {
      const hop = Math.abs(Math.sin(t * 0.24)) * 9;
      return pose({
        pelvis: [0, -39 - hop],
        chest: [2, -59 - hop],
        head: [4, -74 - hop],
        elbowNear: [14, -72 - hop],
        handNear: [22, -90 - hop],
        elbowFar: [-12, -72 - hop],
        handFar: [-21, -90 - hop],
        kneeNear: [7, -21 - hop * 0.5],
        footNear: [9, -1 - hop],
        kneeFar: [-6, -21 - hop * 0.5],
        footFar: [-9, -1 - hop],
      });
    }
    default:
      return pose({});
  }
}

function enemyPose(e: EnemyState, phase: number): Pose {
  const t = phase;
  switch (e.mode) {
    case "beginShoot": {
      const wind = clamp(e.modeFrame / 17, 0, 1);
      const shake = Math.sin(t * 1.4) * wind * 1.6;
      return pose({
        pelvis: [-2, -36],
        chest: [0, -57],
        head: [4, -72],
        elbowNear: [-14 - wind * 6, -62 + shake],
        handNear: [-26 - wind * 8, -76 + shake],
        elbowFar: [13, -46],
        handFar: [20, -33],
        kneeNear: [10, -19],
        footNear: [14, -1],
        kneeFar: [-10, -20],
        footFar: [-15, -1],
        discInHand: true,
      });
    }
    case "shoot": {
      const fired = e.shootFired;
      return pose({
        pelvis: [1, -38],
        chest: [5, -58],
        head: [8, -72],
        elbowNear: [20, -58],
        handNear: [37, -57],
        elbowFar: [-12, -48],
        handFar: [-21, -37],
        kneeNear: [10, -20],
        footNear: [14, -1],
        kneeFar: [-9, -20],
        footFar: [-14, -1],
        discInHand: !fired,
      });
    }
    case "beginSlash": {
      const wind = clamp(e.modeFrame / 10, 0, 1);
      return pose({
        pelvis: [-5, -30],
        chest: [2, -48],
        head: [9, -61],
        elbowNear: [-12 - wind * 8, -56],
        handNear: [-27 - wind * 8, -68],
        elbowFar: [12, -38],
        handFar: [19, -25],
        kneeNear: [15, -15],
        footNear: [15, -1],
        kneeFar: [-13, -15],
        footFar: [-16, -1],
        discInHand: true,
      });
    }
    case "slash": {
      const progress = clamp(e.modeFrame / 11, 0, 1);
      const angle = -2.1 + progress * 3;
      const shoulder: Point = [5, -56];
      const hand: Point = [
        shoulder[0] + Math.cos(angle) * 37,
        shoulder[1] + Math.sin(angle) * 37,
      ];
      return pose({
        pelvis: [2, -36],
        chest: [8, -56],
        head: [12, -70],
        elbowNear: [(shoulder[0] + hand[0]) / 2 + 4, (shoulder[1] + hand[1]) / 2 - 3],
        handNear: hand,
        elbowFar: [-12, -46],
        handFar: [-22, -35],
        kneeNear: [12, -19],
        footNear: [16, -1],
        kneeFar: [-10, -20],
        footFar: [-15, -1],
        discInHand: true,
        slash: progress,
      });
    }
    case "fall": {
      const flail = Math.sin(t * 0.6);
      return pose({
        pelvis: [0, -39],
        chest: [2, -59],
        head: [5, -73],
        elbowNear: [15, -64 + flail * 8],
        handNear: [24, -79 + flail * 11],
        elbowFar: [-14, -64 - flail * 8],
        handFar: [-23, -79 - flail * 11],
        kneeNear: [10, -23],
        footNear: [17, -7],
        kneeFar: [-8, -25],
        footFar: [-16, -11],
      });
    }
    case "recept": {
      const squash = Math.sin(clamp(e.modeFrame / 5, 0, 1) * Math.PI) * 6;
      return pose({
        pelvis: [0, -33 + squash],
        chest: [5, -52 + squash],
        head: [8, -66 + squash],
        elbowNear: [15, -38 + squash],
        handNear: [21, -24 + squash],
        elbowFar: [-10, -38 + squash],
        handFar: [-17, -25 + squash],
        kneeNear: [14, -16],
        footNear: [13, -1],
        kneeFar: [-11, -16],
        footFar: [-13, -1],
      });
    }
    case "explode": {
      return pose({ alpha: clamp(1 - e.modeFrame / 22, 0, 1) });
    }
    default: {
      if (e.anim === "walk" && Math.abs(e.vx) > 0.1) {
        const stride = t * 0.34;
        const swing = Math.sin(stride);
        const swingFar = Math.sin(stride + Math.PI);
        const bob = -Math.abs(Math.cos(stride)) * 2.4;
        return pose({
          pelvis: [1, -38 + bob],
          chest: [4, -58 + bob],
          head: [7, -72 + bob],
          elbowNear: [9 - swing * 7, -45 + bob],
          handNear: [13 - swing * 14, -31 + bob],
          elbowFar: [-5 - swingFar * 7, -45 + bob],
          handFar: [-8 - swingFar * 14, -31 + bob],
          kneeNear: [swing * 11 + 6, -20 - Math.max(0, Math.cos(stride)) * 5],
          footNear: [swing * 18, -1 - Math.max(0, -swing) * 6],
          kneeFar: [swingFar * 11 + 6, -20 - Math.max(0, -Math.cos(stride)) * 5],
          footFar: [swingFar * 18, -1 - Math.max(0, -swingFar) * 6],
        });
      }
      // Waiting at a ledge: weight shifts, head turns, disc ready.
      const bob = Math.sin(t * 0.1) * 1.4;
      return pose({
        pelvis: [0, -38 + bob],
        chest: [2, -58 + bob],
        head: [4 + Math.sin(t * 0.07) * 3, -72 + bob],
        elbowNear: [11, -45 + bob],
        handNear: [16, -32 + bob],
        elbowFar: [-8, -45 + bob],
        handFar: [-13, -32 + bob],
      });
    }
  }
}

interface FigureStyle {
  /** Main suit fill: light enough to read as a solid body on dark ground. */
  suit: string;
  /** Far-side limbs, one step darker for depth. */
  suitFar: string;
  /** Lit planes: chest plate, thigh and upper-arm highlights. */
  suitLight: string;
  /** Dark outline that separates the silhouette from the background. */
  outline: string;
  trim: string;
  visor: string;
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
 * One limb as a filled, tapered shape: dark outline, suit fill, and a lit
 * stripe along the front edge. The upper segment is thicker than the lower
 * one, so arms and legs read as bodies rather than lines.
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
  trim: string,
): void {
  // Outline pass.
  segment(ctx, from, joint, width + 4.5, outline);
  segment(ctx, joint, to, width * 0.8 + 4.5, outline);
  // Suit fill.
  segment(ctx, from, joint, width, color);
  segment(ctx, joint, to, width * 0.8, color);
  // Lit front edge, offset toward the facing side (+x in local space).
  const lit = (a: Point, b: Point, w: number) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    // Perpendicular pointing to the front of the limb.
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
  lit(joint, to, width * 0.8);
  // Joint cap with a trim ring, so the bend stays visible in silhouette.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(joint[0], joint[1], width * 0.44, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = trim;
  ctx.lineWidth = 1.1;
  ctx.globalAlpha *= 0.65;
  ctx.stroke();
  ctx.globalAlpha /= 0.65;
}

function drawDiscRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  spin: number,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.4, r * 0.3);
  ctx.shadowColor = color;
  ctx.shadowBlur = 11;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.58, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 3; i++) {
    const angle = spin + (i * TAU) / 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * r * 0.58, cy + Math.sin(angle) * r * 0.58);
    ctx.lineTo(cx + Math.cos(angle) * r * 1.08, cy + Math.sin(angle) * r * 1.08);
    ctx.stroke();
  }
  ctx.fillStyle = "#f8fafc";
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1.8, r * 0.2), 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawFigure(
  ctx: CanvasRenderingContext2D,
  poseData: Pose,
  style: FigureStyle,
  options: { discOnBack: boolean; discColor: string; frame: number; hurtFlash: boolean },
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
  const shoulderNear: Point = [p.chest[0] + 3, p.chest[1] + 2];
  const shoulderFar: Point = [p.chest[0] - 4, p.chest[1] + 3];
  const hipNear: Point = [p.pelvis[0] + 3, p.pelvis[1] + 1];
  const hipFar: Point = [p.pelvis[0] - 4, p.pelvis[1] + 1];

  // Disc carried on the back, behind everything.
  if (options.discOnBack && !p.discInHand) {
    drawDiscRing(ctx, p.chest[0] - 11, p.chest[1] + 4, 13, options.discColor, options.frame * 0.08, 0.95);
  }
  // Far limbs first (darker), then torso, then near limbs.
  limb(ctx, hipFar, p.kneeFar, p.footFar, 13.5 * bulk, style.suitFar, style.suit, style.outline, style.trim);
  limb(ctx, shoulderFar, p.elbowFar, p.handFar, 11 * bulk, style.suitFar, style.suit, style.outline, style.trim);

  // Torso: a broad tapered shell, lit from the front, with a dark outline
  // so the whole silhouette separates from blocks and background alike.
  const torsoTop = p.chest[1] - 7;
  const torsoPath = () => {
    ctx.beginPath();
    ctx.moveTo(p.chest[0] - 15 * bulk, torsoTop);
    ctx.quadraticCurveTo(p.chest[0] + 2, torsoTop - 5, p.chest[0] + 15 * bulk, torsoTop + 2);
    ctx.quadraticCurveTo(p.chest[0] + 16 * bulk, p.chest[1] + 6, p.pelvis[0] + 11 * bulk, p.pelvis[1] + 5);
    ctx.lineTo(p.pelvis[0] - 11 * bulk, p.pelvis[1] + 5);
    ctx.quadraticCurveTo(p.chest[0] - 15 * bulk, p.chest[1] + 4, p.chest[0] - 15 * bulk, torsoTop);
    ctx.closePath();
  };
  torsoPath();
  const torsoGrad = ctx.createLinearGradient(p.chest[0] - 15, torsoTop, p.chest[0] + 16, p.pelvis[1] + 5);
  torsoGrad.addColorStop(0, style.suitFar);
  torsoGrad.addColorStop(0.55, style.suit);
  torsoGrad.addColorStop(1, style.suitLight);
  ctx.fillStyle = torsoGrad;
  ctx.fill();
  ctx.strokeStyle = style.outline;
  ctx.lineWidth = 3;
  ctx.stroke();
  // Chest plate: a lighter angular panel across the front.
  ctx.beginPath();
  ctx.moveTo(p.chest[0] - 10 * bulk, torsoTop + 3);
  ctx.lineTo(p.chest[0] + 13 * bulk, torsoTop + 5);
  ctx.lineTo(p.chest[0] + 10 * bulk, p.chest[1] + 9);
  ctx.lineTo(p.chest[0] - 7 * bulk, p.chest[1] + 9);
  ctx.closePath();
  ctx.fillStyle = style.suitLight;
  ctx.globalAlpha *= 0.55;
  ctx.fill();
  ctx.globalAlpha /= 0.55;
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Chest light: a small ring emblem.
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 2.6;
  ctx.shadowColor = style.trim;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.arc(p.chest[0] + 3, p.chest[1] + 2, 5.5, 0, TAU);
  ctx.stroke();
  ctx.shadowBlur = 0;
  // Belt with a trim buckle line.
  ctx.fillStyle = style.outline;
  ctx.fillRect(p.pelvis[0] - 11 * bulk, p.pelvis[1] + 1, 22 * bulk, 5);
  glowLine(ctx, p.pelvis[0] - 9 * bulk, p.pelvis[1] + 3.5, p.pelvis[0] + 9 * bulk, p.pelvis[1] + 3.5, style.trim, 2.2);
  // Shoulder pads: rounded for the hero, angular and larger for enemies.
  for (const [sx, sy] of [shoulderFar, shoulderNear] as const) {
    ctx.beginPath();
    if (style.enemy) {
      ctx.moveTo(sx - 11, sy + 5);
      ctx.lineTo(sx + 1, sy - 10);
      ctx.lineTo(sx + 14, sy + 2);
      ctx.lineTo(sx + 5, sy + 9);
    } else {
      ctx.moveTo(sx - 9, sy + 6);
      ctx.quadraticCurveTo(sx - 8, sy - 7, sx + 2, sy - 8);
      ctx.quadraticCurveTo(sx + 12, sy - 6, sx + 11, sy + 5);
      ctx.quadraticCurveTo(sx + 1, sy + 9, sx - 9, sy + 6);
    }
    ctx.closePath();
    ctx.fillStyle = style.suitLight;
    ctx.fill();
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.strokeStyle = style.trim;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx - 6, sy + 4);
    ctx.lineTo(sx + 8, sy + 3);
    ctx.stroke();
  }

  limb(ctx, hipNear, p.kneeNear, p.footNear, 14 * bulk, style.suit, style.suitLight, style.outline, style.trim);
  limb(ctx, shoulderNear, p.elbowNear, p.handNear, 11.5 * bulk, style.suit, style.suitLight, style.outline, style.trim);
  // Boots with a trim sole, and gloves.
  for (const foot of [p.footNear, p.footFar]) {
    ctx.fillStyle = style.suitFar;
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2.2;
    roundRectPath(ctx, foot[0] - 5, foot[1] - 6, 17, 8, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = style.trim;
    ctx.fillRect(foot[0] - 4, foot[1] + 0.4, 15, 1.8);
  }
  for (const hand of [p.handNear, p.handFar]) {
    ctx.fillStyle = style.suit;
    ctx.beginPath();
    ctx.arc(hand[0], hand[1], 5.2 * bulk, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = style.trim;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(hand[0], hand[1], 3.2 * bulk, -0.6, 1.5);
    ctx.stroke();
  }

  // Helmet: filled shell with a dark face plate and a bright visor, so the
  // head reads as a solid with a clear facing direction.
  const headR = 12 * bulk;
  const headGrad = ctx.createLinearGradient(p.head[0] - headR, p.head[1] - headR, p.head[0] + headR, p.head[1] + headR);
  headGrad.addColorStop(0, style.suitLight);
  headGrad.addColorStop(0.6, style.suit);
  headGrad.addColorStop(1, style.suitFar);
  ctx.beginPath();
  ctx.arc(p.head[0], p.head[1], headR, 0, TAU);
  ctx.fillStyle = headGrad;
  ctx.fill();
  ctx.strokeStyle = style.outline;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  // Face plate toward facing (+x in local space).
  ctx.beginPath();
  ctx.arc(p.head[0] + headR * 0.18, p.head[1] + 1, headR * 0.72, -1.05, 1.0);
  ctx.quadraticCurveTo(p.head[0] + headR * 0.1, p.head[1] + headR * 0.55, p.head[0] + headR * 0.18 + Math.cos(1.0) * headR * 0.72, p.head[1] + 1 + Math.sin(1.0) * headR * 0.72);
  ctx.closePath();
  ctx.fillStyle = style.outline;
  ctx.globalAlpha *= 0.82;
  ctx.fill();
  ctx.globalAlpha /= 0.82;
  // Visor band.
  ctx.beginPath();
  ctx.arc(p.head[0] + headR * 0.18, p.head[1] + 1, headR * 0.66, -0.85, 0.55);
  ctx.strokeStyle = style.visor;
  ctx.lineWidth = 5.6;
  ctx.shadowColor = style.visor;
  ctx.shadowBlur = 7;
  ctx.stroke();
  ctx.shadowBlur = 0;
  // Crest stripe over the helmet.
  ctx.beginPath();
  ctx.arc(p.head[0], p.head[1], headR * 0.95, Math.PI * 1.05, Math.PI * 1.68);
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 3;
  ctx.stroke();
  // Jaw guard.
  ctx.beginPath();
  ctx.arc(p.head[0], p.head[1], headR * 0.96, 0.35, 1.25);
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  if (style.enemy) {
    // Swept horns, filled so they hold up in silhouette.
    for (const side of [-1, 1] as const) {
      ctx.beginPath();
      ctx.moveTo(p.head[0] + side * 3, p.head[1] - headR * 0.82);
      ctx.quadraticCurveTo(
        p.head[0] + side * 16,
        p.head[1] - headR - 9,
        p.head[0] + side * 23,
        p.head[1] - headR + 2,
      );
      ctx.quadraticCurveTo(p.head[0] + side * 12, p.head[1] - headR * 0.72, p.head[0] + side * 7, p.head[1] - headR * 0.62);
      ctx.closePath();
      ctx.fillStyle = style.suitLight;
      ctx.fill();
      ctx.strokeStyle = style.outline;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  if (p.discInHand) {
    drawDiscRing(ctx, p.handNear[0], p.handNear[1], 12, options.discColor, options.frame * 0.55);
  }
  if (p.slash !== null) {
    // Crescent swoosh in front of the body.
    const sweep = p.slash;
    ctx.save();
    ctx.translate(p.chest[0] + 8, p.chest[1] + 4);
    ctx.strokeStyle = options.discColor;
    ctx.shadowColor = options.discColor;
    ctx.shadowBlur = 13;
    for (let i = 0; i < 3; i++) {
      ctx.globalAlpha = (0.75 - i * 0.22) * Math.sin(clamp(sweep, 0, 1) * Math.PI);
      ctx.lineWidth = 6 - i * 1.7;
      ctx.beginPath();
      ctx.arc(0, 0, 44 - i * 7, -2 + sweep * 2.9, -1.15 + sweep * 2.9);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (options.hurtFlash) {
    ctx.globalAlpha = 0.4;
    ctx.fillStyle = "#ef4444";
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
  ctx.fillStyle = `rgba(0,0,0,${(0.42 * scale).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(x - camX, ground - camY + 3, width * scale, 6 * scale, 0, 0, TAU);
  ctx.fill();
}

function drawWarning(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  frame: number,
  color: string,
): void {
  const bob = Math.sin(frame * 0.5) * 2.5;
  const pulse = 0.75 + 0.25 * Math.sin(frame * 0.6);
  ctx.save();
  ctx.translate(x, y + bob);
  ctx.scale(pulse, pulse);
  ctx.beginPath();
  ctx.moveTo(0, -13);
  ctx.lineTo(12, 9);
  ctx.lineTo(-12, 9);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 12;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#fff7ed";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#1c0a00";
  ctx.font = "900 15px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("!", 0, 7);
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
): void {
  const p = game.player;
  const footY = pos.y - 2;
  drawShadow(ctx, game, pos.x, footY, camX, camY, 27);
  // Shield bubble (faint while held, bright flash when it blocks).
  if (p.hasShield || p.shieldVisualTimer > 0) {
    const blocking = p.shieldVisualTimer > 0;
    const alpha = blocking ? 0.55 : 0.2 + 0.07 * Math.sin(frame * 0.16);
    ctx.strokeStyle = `rgba(56,189,248,${alpha.toFixed(3)})`;
    ctx.lineWidth = blocking ? 3.4 : 2;
    ctx.shadowColor = "rgba(56,189,248,0.8)";
    ctx.shadowBlur = blocking ? 16 : 7;
    ctx.beginPath();
    ctx.arc(pos.x - camX, pos.y - 40 - camY, 52, 0, TAU);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(56,189,248,${(alpha * 0.16).toFixed(3)})`;
    ctx.fill();
    // Hex-ish facets on the bubble.
    ctx.strokeStyle = `rgba(186,230,253,${(alpha * 0.7).toFixed(3)})`;
    ctx.lineWidth = 1.2;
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
  }
  if (p.hasAim) {
    // Small violet reticle orbiting the shoulder while the aim bonus is held.
    const angle = frame * 0.14;
    const ox = pos.x - camX + Math.cos(angle) * 30;
    const oy = pos.y - 66 - camY + Math.sin(angle) * 9;
    ctx.strokeStyle = "#c4b5fd";
    ctx.lineWidth = 2;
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
  ctx.scale(p.facing, 1);
  const style: FigureStyle = game.reverse
    ? {
        suit: "#d7e3ee",
        suitFar: "#9fb2c6",
        suitLight: "#ffffff",
        outline: "#1e3a4c",
        trim: "#0891b2",
        visor: "#164e63",
        bulk: 1,
        enemy: false,
      }
    : {
        suit: "#2b6b9c",
        suitFar: "#1a4568",
        suitLight: "#5aa7d6",
        outline: "#04121f",
        trim: "#22d3ee",
        visor: "#a5f3fc",
        bulk: 1,
        enemy: false,
      };
  drawFigure(ctx, playerPose(p, p.animFrame + (frame - game.frame)), style, {
    discOnBack: p.canShoot,
    discColor: game.reverse ? "#f8fafc" : "#22d3ee",
    frame,
    hurtFlash: p.mode === "hurt" && Math.floor(frame / 2) % 2 === 0,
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
    // Telegraph: dashed firing line, amber ring, warning sign.
    ctx.strokeStyle = "rgba(251,191,36,0.5)";
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 8]);
    ctx.beginPath();
    ctx.moveTo(sx + e.facing * 24, sy - 57);
    ctx.lineTo(sx + e.facing * 190, sy - 57);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = `rgba(251,191,36,${(0.5 + 0.4 * Math.sin(frame * 0.6)).toFixed(3)})`;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 34, 8, 0, 0, TAU);
    ctx.stroke();
    drawWarning(ctx, sx, sy - 112, frame, "#f59e0b");
  }
  if (e.mode === "beginSlash") {
    ctx.strokeStyle = `rgba(239,68,68,${(0.55 + 0.4 * Math.sin(frame * 0.7)).toFixed(3)})`;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 40, 9, 0, 0, TAU);
    ctx.stroke();
    // Red arc showing the slash reach.
    ctx.save();
    ctx.translate(sx, sy - 42);
    ctx.scale(e.facing, 1);
    ctx.strokeStyle = "rgba(239,68,68,0.45)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, 52, -1.15, 0.75);
    ctx.stroke();
    ctx.restore();
    drawWarning(ctx, sx, sy - 112, frame, "#ef4444");
  }
  if (e.mode === "explode") {
    // Flying armour shards around the fading figure.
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
      ctx.fillStyle = i % 3 === 0 ? "#fdba74" : "#7c2d12";
      ctx.strokeStyle = "#fb923c";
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
    ctx.strokeStyle = `rgba(251,146,60,${(1 - progress).toFixed(3)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(sx, sy - 42, 18 + progress * 66, 0, TAU);
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(sx, sy);
  ctx.scale(e.facing, 1);
  const telegraph = e.mode === "beginShoot" || e.mode === "beginSlash";
  const style: FigureStyle = {
    suit: telegraph ? "#b85a24" : "#9c4423",
    suitFar: "#6e2c14",
    suitLight: telegraph ? "#e08a3e" : "#c96a3a",
    outline: "#1c0a04",
    trim: telegraph ? "#fbbf24" : "#fb923c",
    visor: telegraph ? "#fde68a" : "#fdba74",
    bulk: 1.14,
    enemy: true,
  };
  drawFigure(ctx, enemyPose(e, e.modeFrame + (frame - game.frame)), style, {
    discOnBack: e.canShoot && e.mode === "normal",
    discColor: "#fb923c",
    frame,
    hurtFlash: false,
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
      // Predicted flight path as a dashed violet preview with a reticle.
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
        ctx.strokeStyle = "rgba(196,181,253,0.85)";
        ctx.lineWidth = 2.4;
        ctx.setLineDash([8, 7]);
        ctx.lineDashOffset = -frame * 1.6;
        ctx.shadowColor = "rgba(167,139,250,0.8)";
        ctx.shadowBlur = 6;
        ctx.beginPath();
        preview.forEach((point, i) => {
          if (i === 0) ctx.moveTo(point.x - camX, point.y - camY);
          else ctx.lineTo(point.x - camX, point.y - camY);
        });
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.setLineDash([]);
        const end = preview[preview.length - 1];
        if (end) {
          const ex = end.x - camX;
          const ey = end.y - camY;
          ctx.strokeStyle = "#ede9fe";
          ctx.lineWidth = 2.2;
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
        }
      }
      drawDiscRing(ctx, sx, sy, 10, "#a78bfa", frame * 0.7, 0.75);
      continue;
    }
    // Motion trail.
    if (disc.trail.length > 1) {
      const color = disc.kind === "enemy" ? "251,113,133" : "103,232,249";
      for (let i = 1; i < disc.trail.length; i++) {
        const a = disc.trail[i - 1];
        const b = disc.trail[i];
        if (!a || !b) continue;
        const t = i / disc.trail.length;
        ctx.strokeStyle = `rgba(${color},${(t * 0.5).toFixed(3)})`;
        ctx.lineWidth = 1 + t * 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(a.x - camX, a.y - camY);
        ctx.lineTo(b.x - camX, b.y - camY);
        ctx.stroke();
      }
    }
    const returning = disc.phase === "return";
    drawDiscRing(
      ctx,
      sx,
      sy,
      12,
      disc.kind === "enemy" ? "#fb7185" : game.reverse ? "#f8fafc" : "#22d3ee",
      frame * (returning ? -0.85 : 0.85),
    );
  }
}

// ----------------------------------------------------------------------- HUD

function drawHud(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  hud: HudInfo,
  frame: number,
): void {
  // Throw counter panel.
  ctx.fillStyle = "rgba(4,12,24,0.78)";
  roundRectPath(ctx, 12, 12, 196, 52, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(56,189,248,0.65)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  drawDiscRing(ctx, 38, 38, 13, game.reverse ? "#f8fafc" : "#22d3ee", frame * 0.12);
  const withinPerfect = game.throws <= game.perfectLimit;
  ctx.fillStyle = "#e0f2fe";
  ctx.font = "800 21px system-ui, sans-serif";
  ctx.fillText(`${game.throws}`, 62, 40);
  ctx.fillStyle = withinPerfect ? "#facc15" : "#f87171";
  ctx.font = "700 15px system-ui, sans-serif";
  ctx.fillText(`/ ${game.perfectLimit} PERFECT`, 62 + String(game.throws).length * 13 + 6, 40);
  const projected = starsFor(game.throws, game.perfectLimit);
  for (let i = 0; i < 3; i++) {
    drawStar(ctx, 74 + i * 24, 55, 8, i < projected);
  }
  if (withinPerfect && game.status === "playing") {
    ctx.fillStyle = "rgba(250,204,21,0.95)";
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.fillText("PERFECT圏内", 140, 59);
  }

  // Level label, top centre.
  const label = game.reverse
    ? `裏 ${game.internalLevel - 15} / 15`
    : `LEVEL ${game.internalLevel} / 15`;
  ctx.font = "800 17px system-ui, sans-serif";
  const labelW = ctx.measureText(label).width + 34;
  ctx.fillStyle = "rgba(4,12,24,0.72)";
  roundRectPath(ctx, VIEW_W / 2 - labelW / 2, 12, labelW, 34, 9);
  ctx.fill();
  ctx.strokeStyle = game.reverse ? "rgba(226,232,240,0.7)" : "rgba(56,189,248,0.55)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = game.reverse ? "#f8fafc" : "#bae6fd";
  ctx.textAlign = "center";
  ctx.fillText(label, VIEW_W / 2, 35);
  ctx.textAlign = "left";

  // Bonus possession and sound state, top right.
  ctx.fillStyle = "rgba(4,12,24,0.78)";
  roundRectPath(ctx, VIEW_W - 172, 12, 160, 52, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(56,189,248,0.55)";
  ctx.stroke();
  const p = game.player;
  // Aim icon.
  ctx.globalAlpha = p.hasAim ? 1 : 0.28;
  ctx.strokeStyle = "#c4b5fd";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(VIEW_W - 140, 38, 10, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(VIEW_W - 156, 38);
  ctx.lineTo(VIEW_W - 147, 38);
  ctx.moveTo(VIEW_W - 133, 38);
  ctx.lineTo(VIEW_W - 124, 38);
  ctx.moveTo(VIEW_W - 140, 22);
  ctx.lineTo(VIEW_W - 140, 31);
  ctx.moveTo(VIEW_W - 140, 45);
  ctx.lineTo(VIEW_W - 140, 54);
  ctx.stroke();
  ctx.globalAlpha = 1;
  // Shield icon.
  ctx.globalAlpha = p.hasShield ? 1 : 0.28;
  const shx = VIEW_W - 102;
  ctx.beginPath();
  ctx.moveTo(shx, 23);
  ctx.quadraticCurveTo(shx + 12, 27, shx + 12, 35);
  ctx.quadraticCurveTo(shx + 12, 47, shx, 54);
  ctx.quadraticCurveTo(shx - 12, 47, shx - 12, 35);
  ctx.quadraticCurveTo(shx - 12, 27, shx, 23);
  ctx.closePath();
  ctx.fillStyle = "rgba(56,189,248,0.5)";
  ctx.fill();
  ctx.strokeStyle = "#bae6fd";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.globalAlpha = 1;
  // Speaker icon and volume bar.
  const spx = VIEW_W - 66;
  ctx.fillStyle = hud.muted ? "#f87171" : "#bae6fd";
  ctx.beginPath();
  ctx.moveTo(spx, 33);
  ctx.lineTo(spx + 6, 33);
  ctx.lineTo(spx + 13, 26);
  ctx.lineTo(spx + 13, 50);
  ctx.lineTo(spx + 6, 43);
  ctx.lineTo(spx, 43);
  ctx.closePath();
  ctx.fill();
  if (hud.muted) {
    ctx.strokeStyle = "#f87171";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(spx + 17, 31);
    ctx.lineTo(spx + 27, 45);
    ctx.moveTo(spx + 27, 31);
    ctx.lineTo(spx + 17, 45);
    ctx.stroke();
  } else {
    ctx.strokeStyle = "#7dd3fc";
    ctx.lineWidth = 2;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.arc(spx + 14, 38, 6 + i * 5, -0.8, 0.8);
      ctx.stroke();
    }
  }
  ctx.fillStyle = "rgba(100,116,139,0.55)";
  roundRectPath(ctx, VIEW_W - 160, 56, 68, 5, 2.5);
  ctx.fill();
  ctx.fillStyle = hud.muted ? "#f87171" : "#38bdf8";
  if (hud.volume > 0) {
    roundRectPath(ctx, VIEW_W - 160, 56, 68 * hud.volume, 5, 2.5);
    ctx.fill();
  }

  // Small control reminder.
  ctx.fillStyle = "rgba(186,230,253,0.55)";
  ctx.font = "600 11px system-ui, sans-serif";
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

  drawSky(ctx, game.reverse, frame);
  drawParallaxLayer(ctx, game, camX, camY, "bg2");
  drawParallaxLayer(ctx, game, camX, camY, "bg1");
  // Mid-ground grid glow, aligned to world cells.
  ctx.strokeStyle = "rgba(56,189,248,0.045)";
  ctx.lineWidth = 1;
  const gridOffsetX = -(((camX % 90) + 90) % 90);
  const gridOffsetY = -(((camY % 90) + 90) % 90);
  ctx.beginPath();
  for (let x = gridOffsetX; x <= VIEW_W; x += 90) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, VIEW_H);
  }
  for (let y = gridOffsetY; y <= VIEW_H; y += 90) {
    ctx.moveTo(0, y);
    ctx.lineTo(VIEW_W, y);
  }
  ctx.stroke();

  drawDecor(ctx, game, camX, camY, false, frame);
  drawGoals(ctx, game, camX, camY, frame);
  for (const solid of game.solids) {
    if (!solid.broken) drawSolid(ctx, game, solid, camX, camY, frame);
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
  drawPlayer(ctx, game, playerPos, camX, camY, frame);
  drawDiscs(ctx, game, options.prev, alpha, camX, camY, frame);
  drawDecor(ctx, game, camX, camY, true, frame);
  options.particles.draw(ctx, camX, camY);

  // Door cutscene caption.
  if (game.meca) {
    ctx.fillStyle = "rgba(4,12,24,0.72)";
    roundRectPath(ctx, VIEW_W / 2 - 96, VIEW_H - 52, 192, 34, 9);
    ctx.fill();
    ctx.strokeStyle = "rgba(251,191,36,0.8)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#fde68a";
    ctx.font = "700 15px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("ドアが開きます", VIEW_W / 2, VIEW_H - 30);
    ctx.textAlign = "left";
  }

  // Vignette and event flash.
  const vignette = ctx.createRadialGradient(
    VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.42,
    VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.95,
  );
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,10,0.42)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  if (options.particles.flash > 0) {
    ctx.fillStyle = `rgba(${options.particles.flashColor},${(options.particles.flash * 0.55).toFixed(3)})`;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }

  drawHud(ctx, game, options.hud, frame);
}

/** Animated neon-city backdrop for title and menu screens. */
export function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  timeMs: number,
  reverse: boolean,
): void {
  const frame = timeMs / (1000 / 30);
  drawSky(ctx, reverse, frame);
  // Two drifting skyline layers.
  for (const layer of [0, 1] as const) {
    const speed = layer === 0 ? 0.012 : 0.03;
    const offset = -((timeMs * speed) % 190);
    const baseY = VIEW_H - 92;
    for (let i = -1; i < 6; i++) {
      const index = Math.floor((timeMs * speed) / 190) + i + layer * 100;
      const h = (layer === 0 ? 170 : 120) + hash2(index, 9) * (layer === 0 ? 190 : 150);
      const w = 118 + hash2(index, 11) * 52;
      const x = offset + i * 190;
      ctx.fillStyle = layer === 0 ? "#0a1730" : "#10233f";
      ctx.fillRect(x, baseY - h, w, h);
      ctx.strokeStyle = layer === 0 ? "rgba(56,189,248,0.22)" : "rgba(103,232,249,0.4)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, baseY - h, w, h);
      ctx.beginPath();
      ctx.moveTo(x + w / 2, baseY - h);
      ctx.lineTo(x + w / 2, baseY - h - 26 - hash2(index, 13) * 30);
      ctx.stroke();
      for (let wy = 0; wy < 7; wy++) {
        for (let wx = 0; wx < 4; wx++) {
          if (hash2(index * 37 + wx, wy * 11 + layer) > 0.58) {
            ctx.fillStyle = "rgba(186,230,253,0.32)";
            ctx.fillRect(x + 13 + wx * ((w - 26) / 4), baseY - h + 16 + wy * ((h - 30) / 7), 6, 8);
          }
        }
      }
    }
  }
  // Great rotating disc ring behind the title.
  const cx = VIEW_W * 0.72;
  const cy = VIEW_H * 0.34;
  const pulse = 1 + Math.sin(frame * 0.05) * 0.02;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pulse, pulse);
  ctx.strokeStyle = reverse ? "rgba(226,232,240,0.34)" : "rgba(34,211,238,0.34)";
  ctx.lineWidth = 9;
  ctx.shadowColor = reverse ? "rgba(226,232,240,0.7)" : "rgba(34,211,238,0.8)";
  ctx.shadowBlur = 13;
  ctx.beginPath();
  ctx.arc(0, 0, 104, 0, TAU);
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.rotate(frame * 0.02);
  ctx.strokeStyle = reverse ? "rgba(148,197,220,0.65)" : "rgba(103,232,249,0.75)";
  ctx.lineWidth = 3;
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.arc(0, 0, 82, (i * TAU) / 6, (i * TAU) / 6 + TAU / 9);
    ctx.stroke();
  }
  ctx.restore();
  drawDiscRing(ctx, cx, cy, 26, reverse ? "#f8fafc" : "#22d3ee", frame * 0.09);
  // Perspective grid floor.
  const horizon = VIEW_H - 92;
  ctx.fillStyle = "#050b18";
  ctx.fillRect(0, horizon, VIEW_W, VIEW_H - horizon);
  ctx.strokeStyle = "rgba(56,189,248,0.5)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  ctx.lineTo(VIEW_W, horizon);
  ctx.stroke();
  ctx.strokeStyle = "rgba(56,189,248,0.28)";
  ctx.lineWidth = 1.2;
  for (let i = -8; i <= 8; i++) {
    ctx.beginPath();
    ctx.moveTo(VIEW_W / 2 + i * 42, horizon);
    ctx.lineTo(VIEW_W / 2 + i * 150, VIEW_H);
    ctx.stroke();
  }
  const scroll = (timeMs * 0.045) % 26;
  for (let i = 0; i < 6; i++) {
    const y = horizon + Math.pow((i * 26 + scroll) / 150, 1.7) * 92;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(VIEW_W, y);
    ctx.stroke();
  }
  // Light streaks.
  for (let i = 0; i < 5; i++) {
    const y = 60 + hash2(i, 31) * 240;
    const x = ((timeMs * (0.08 + i * 0.025) + i * 260) % (VIEW_W + 320)) - 160;
    const grad = ctx.createLinearGradient(x - 90, y, x + 90, y);
    grad.addColorStop(0, "rgba(103,232,249,0)");
    grad.addColorStop(0.5, "rgba(103,232,249,0.55)");
    grad.addColorStop(1, "rgba(103,232,249,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(x - 90, y, 180, 2.4);
  }
}
