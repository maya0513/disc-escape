import type { CameraBounds } from "./types.ts";

export const VIEW_W = 750;
export const VIEW_H = 500;

/**
 * Camera design.
 *
 * Three regimes, told apart by how the player has been moving, because one
 * set of gains cannot both ignore fine back-and-forth movement and recover
 * the forward view quickly after a full-speed reversal:
 *
 * - Wiggling: the facing flipped within the last `wiggleWindow` frames and
 *   no commitment (below) has latched. The facing lookahead is damped by
 *   the smoothed velocity (which cancels out over a back-and-forth cycle),
 *   the dead zone widens, and only part of the smoothed velocity feeds
 *   forward, so the camera stays nearly still.
 * - Cruising: the smoothed velocity is large, meaning the run is sustained.
 *   Full velocity feed-forward and the normal dead zone keep at least 400px
 *   of forward view from the start of a run and more at top speed.
 * - Committed: either the player has been braking against the facing for
 *   `brakeFrames` frames (a held reversal: facing and velocity opposed at
 *   speed, which a short tap or a wiggle never sustains) or has run fast in
 *   the facing direction for `commitFrames` frames. The latch then flips
 *   the lookahead and catches up with a higher gain and speed cap until the
 *   camera is back near its target. Turning back releases the latch.
 *
 * Standing still for a while shrinks the dead zone again so the camera
 * settles on the facing offset instead of stopping wherever it was.
 */
export const CAMERA = {
  staticLookX: 110,
  lookPerVelocity: 3.2,
  maxLookX: 220,
  lookRate: 3,
  lookRateFast: 8,
  lookRateWiggle: 1.5,
  lookRateCommit: 14,
  smoothAlpha: 0.05,
  smoothAlphaRun: 0.1,
  smoothAlphaCommit: 0.22,
  deadZoneX: 16,
  deadZoneWiggleX: 48,
  deadZoneCommitX: 4,
  deadZoneStillX: 10,
  feedWiggle: 0.4,
  wiggleWindow: 14,
  wiggleStaticMin: 0.15,
  cruiseVelocity: 7,
  brakeFrames: 4,
  brakeVelocity: 4,
  commitFrames: 11,
  commitMaxFrames: 70,
  gainCommit: 0.45,
  velocityBlendCommit: 0.65,
  maxSpeedCommitX: 32,
  gainBase: 0.08,
  gainExtra: 0.6,
  gainStart: 70,
  gainSpan: 80,
  velocityBlend: 0.5,
  maxSpeedX: 26,
  groundLookY: -80,
  fallLookPerVelocity: 6,
  minLookY: -120,
  maxLookY: 30,
  lookRateY: 4,
  smoothAlphaY: 0.08,
  deadZoneGroundY: 36,
  deadZoneAirY: 16,
  gainGroundY: 0.06,
  gainAirY: 0.12,
  velocityBlendY: 0.4,
  maxSpeedY: 22,
  mecaGain: 0.16,
  mecaVelocityBlend: 0.35,
  mecaMaxSpeed: 55,
} as const;

export interface CameraState {
  cx: number;
  cy: number;
  vx: number;
  vy: number;
  smoothVx: number;
  smoothVy: number;
  lookX: number;
  lookY: number;
  /** Facing seen last frame, and frames since it last flipped. */
  prevFacing: 1 | -1;
  flipAge: number;
  /** Consecutive frames running fast in one direction, and that direction. */
  runStreak: number;
  runDirection: 1 | -1 | 0;
  /** Consecutive frames braking against the facing at speed. */
  brakeStreak: number;
  /** Latched commitment direction, or 0 when not committed. */
  commitDirection: 1 | -1 | 0;
  commitAge: number;
  /** Consecutive frames the player has been (nearly) still. */
  stillFrames: number;
}

export interface CameraTarget {
  x: number;
  y: number;
  vx: number;
  vy: number;
  grounded: boolean;
  facing: 1 | -1;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

function deadZoned(err: number, zone: number): number {
  return Math.sign(err) * Math.max(0, Math.abs(err) - zone);
}

export function clampCenter(
  bounds: CameraBounds,
  cx: number,
  cy: number,
): { cx: number; cy: number } {
  const minCx = bounds.left + VIEW_W / 2;
  const maxCx = bounds.right - VIEW_W / 2;
  const minCy = bounds.top + VIEW_H / 2;
  const maxCy = bounds.bottom - VIEW_H / 2;
  return {
    cx: minCx <= maxCx ? clamp(cx, minCx, maxCx) : (bounds.left + bounds.right) / 2,
    cy: minCy <= maxCy ? clamp(cy, minCy, maxCy) : (bounds.top + bounds.bottom) / 2,
  };
}

export function snapCamera(
  bounds: CameraBounds,
  player: { x: number; y: number },
  facing: 1 | -1,
): CameraState {
  const lookX = facing * CAMERA.staticLookX;
  const { cx, cy } = clampCenter(bounds, player.x + lookX, player.y + CAMERA.groundLookY);
  return {
    cx,
    cy,
    vx: 0,
    vy: 0,
    smoothVx: 0,
    smoothVy: 0,
    lookX,
    lookY: CAMERA.groundLookY,
    prevFacing: facing,
    flipAge: Number.MAX_SAFE_INTEGER,
    runStreak: 0,
    runDirection: 0,
    brakeStreak: 0,
    commitDirection: 0,
    commitAge: 0,
    stillFrames: 0,
  };
}

function applyBounds(cam: CameraState, bounds: CameraBounds): void {
  const { cx, cy } = clampCenter(bounds, cam.cx, cam.cy);
  if (cx !== cam.cx) cam.vx = 0;
  if (cy !== cam.cy) cam.vy = 0;
  cam.cx = cx;
  cam.cy = cy;
}

export function updateCamera(
  cam: CameraState,
  bounds: CameraBounds,
  player: CameraTarget,
): void {
  // --- regime detection -------------------------------------------------
  if (player.facing !== cam.prevFacing) cam.flipAge = 0;
  else if (cam.flipAge < Number.MAX_SAFE_INTEGER) cam.flipAge += 1;
  cam.prevFacing = player.facing;
  cam.stillFrames = Math.abs(player.vx) < 1 ? cam.stillFrames + 1 : 0;

  const runDirection = player.vx > 6 ? 1 : player.vx < -6 ? -1 : 0;
  if (runDirection !== 0 && runDirection === cam.runDirection) cam.runStreak += 1;
  else {
    cam.runDirection = runDirection;
    cam.runStreak = runDirection === 0 ? 0 : 1;
  }
  cam.brakeStreak =
    player.facing * player.vx < -CAMERA.brakeVelocity ? cam.brakeStreak + 1 : 0;

  if (cam.commitDirection !== 0 && player.facing !== cam.commitDirection) {
    cam.commitDirection = 0;
  }
  if (
    cam.brakeStreak >= CAMERA.brakeFrames ||
    (cam.runStreak >= CAMERA.commitFrames && cam.runDirection === player.facing)
  ) {
    if (cam.commitDirection !== player.facing) cam.commitAge = 0;
    cam.commitDirection = player.facing;
  }
  let committed = cam.commitDirection !== 0;
  if (committed) {
    cam.commitAge += 1;
    if (cam.commitAge > CAMERA.commitMaxFrames) {
      cam.commitDirection = 0;
      committed = false;
    }
  }
  const wiggling = !committed && cam.flipAge < CAMERA.wiggleWindow;

  // --- lookahead ----------------------------------------------------------
  const alpha = committed
    ? CAMERA.smoothAlphaCommit
    : player.vx * cam.smoothVx > 0 && Math.abs(player.vx) > 12
      ? CAMERA.smoothAlphaRun
      : CAMERA.smoothAlpha;
  cam.smoothVx += (player.vx - cam.smoothVx) * alpha;
  cam.smoothVy += (player.vy - cam.smoothVy) * CAMERA.smoothAlphaY;

  let staticLook = player.facing * CAMERA.staticLookX;
  if (wiggling && Math.abs(player.vx) > 1) {
    // Over a back-and-forth cycle the smoothed velocity cancels, so this
    // weight collapses and the facing flips stop dragging the camera.
    staticLook *= clamp(Math.abs(cam.smoothVx) / 9, CAMERA.wiggleStaticMin, 1);
  }
  const lookTargetX = clamp(
    staticLook + cam.smoothVx * CAMERA.lookPerVelocity,
    -CAMERA.maxLookX,
    CAMERA.maxLookX,
  );
  const lookRate = committed
    ? CAMERA.lookRateCommit
    : Math.abs(cam.smoothVx) > 8 && cam.smoothVx * cam.lookX < 0
      ? CAMERA.lookRateFast
      : wiggling
        ? CAMERA.lookRateWiggle
        : CAMERA.lookRate;
  cam.lookX += clamp(lookTargetX - cam.lookX, -lookRate, lookRate);

  const lookTargetY = player.grounded
    ? CAMERA.groundLookY
    : clamp(
        CAMERA.groundLookY + cam.smoothVy * CAMERA.fallLookPerVelocity,
        CAMERA.minLookY,
        CAMERA.maxLookY,
      );
  cam.lookY += clamp(lookTargetY - cam.lookY, -CAMERA.lookRateY, CAMERA.lookRateY);

  const errX = player.x + cam.lookX - cam.cx;
  let gainX =
    CAMERA.gainBase +
    CAMERA.gainExtra * smoothstep((Math.abs(errX) - CAMERA.gainStart) / CAMERA.gainSpan);
  let deadZoneX: number = CAMERA.deadZoneX;
  let feed = 1;
  if (committed) {
    gainX = Math.max(gainX, CAMERA.gainCommit);
    deadZoneX = CAMERA.deadZoneCommitX;
  } else if (cam.stillFrames > 20) {
    deadZoneX = CAMERA.deadZoneStillX;
    feed = 0;
  } else if (Math.abs(cam.smoothVx) > CAMERA.cruiseVelocity) {
    // Sustained run: keep the normal dead zone and full feed-forward.
  } else if (wiggling) {
    deadZoneX = CAMERA.deadZoneWiggleX;
    feed = CAMERA.feedWiggle;
  }
  const maxSpeedX = committed ? CAMERA.maxSpeedCommitX : CAMERA.maxSpeedX;
  const desiredVx = clamp(
    cam.smoothVx * feed + gainX * deadZoned(errX, deadZoneX),
    -maxSpeedX,
    maxSpeedX,
  );
  cam.vx += (desiredVx - cam.vx) * (committed ? CAMERA.velocityBlendCommit : CAMERA.velocityBlend);
  cam.cx += cam.vx;
  if (
    committed &&
    cam.commitAge > 15 &&
    Math.abs(errX) < 25 &&
    Math.abs(cam.lookX - lookTargetX) < 25
  ) {
    cam.commitDirection = 0;
  }

  const errY = player.y + cam.lookY - cam.cy;
  const gainY = player.grounded ? CAMERA.gainGroundY : CAMERA.gainAirY;
  const zoneY = player.grounded ? CAMERA.deadZoneGroundY : CAMERA.deadZoneAirY;
  const desiredVy = clamp(
    cam.smoothVy + gainY * deadZoned(errY, zoneY),
    -CAMERA.maxSpeedY,
    CAMERA.maxSpeedY,
  );
  cam.vy += (desiredVy - cam.vy) * CAMERA.velocityBlendY;
  cam.cy += cam.vy;

  applyBounds(cam, bounds);
}

/** Move the camera to a door during the switch cutscene. Returns arrival. */
export function updateMecaCamera(
  cam: CameraState,
  bounds: CameraBounds,
  doorCenter: { x: number; y: number },
): boolean {
  cam.smoothVx *= 0.9;
  cam.smoothVy *= 0.9;
  cam.commitDirection = 0;
  cam.brakeStreak = 0;
  cam.runStreak = 0;
  const errX = doorCenter.x - cam.cx;
  const errY = doorCenter.y - cam.cy;
  const desiredVx = clamp(CAMERA.mecaGain * errX, -CAMERA.mecaMaxSpeed, CAMERA.mecaMaxSpeed);
  const desiredVy = clamp(CAMERA.mecaGain * errY, -CAMERA.mecaMaxSpeed, CAMERA.mecaMaxSpeed);
  cam.vx += (desiredVx - cam.vx) * CAMERA.mecaVelocityBlend;
  cam.vy += (desiredVy - cam.vy) * CAMERA.mecaVelocityBlend;
  cam.cx += cam.vx;
  cam.cy += cam.vy;
  applyBounds(cam, bounds);
  const dist = Math.hypot(doorCenter.x - cam.cx, doorCenter.y - cam.cy);
  const speed = Math.hypot(cam.vx, cam.vy);
  if (dist < 4 && speed < 2) {
    cam.vx = 0;
    cam.vy = 0;
    return true;
  }
  // A door near a camera bound can be unreachable; treat resting against the
  // bound as arrival so the cutscene cannot stall.
  if (speed < 0.5 && dist < 400) {
    cam.vx = 0;
    cam.vy = 0;
    return true;
  }
  return false;
}
