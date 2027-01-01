import { describe, expect, it } from "vitest";
import { snapCamera, updateCamera, type CameraState } from "../lib/camera.ts";
import { createGame, stepGame } from "../lib/engine.ts";
import { input, place, stepN, syntheticLevel } from "./helpers.ts";

const BOUNDS = { left: -100000, right: 100000, top: -100000, bottom: 100000 };

function oscillate(amplitude: number, period: number): number {
  const cam: CameraState = snapCamera(BOUNDS, { x: 0, y: 0 }, 1);
  cam.cx = 0;
  cam.lookX = 0;
  let prev = 0;
  const samples: number[] = [];
  for (let f = 0; f < 600; f++) {
    const x = amplitude * Math.sin((2 * Math.PI * f) / period);
    const vx = Math.max(-18, Math.min(18, x - prev));
    prev = x;
    updateCamera(cam, BOUNDS, {
      x,
      y: 0,
      vx,
      vy: 0,
      grounded: true,
      facing: vx >= 0 ? 1 : -1,
    });
    if (f > 400) samples.push(cam.cx);
  }
  return Math.max(...samples) - Math.min(...samples);
}

describe("camera", () => {
  it("barely moves for fine back-and-forth movement", () => {
    const small = oscillate(20, 8);
    const large = oscillate(60, 16);
    console.log(`camera oscillation peak-to-peak: +-20px -> ${small.toFixed(1)}px, +-60px -> ${large.toFixed(1)}px`);
    expect(small).toBeLessThanOrEqual(8);
    expect(large).toBeLessThanOrEqual(20);
  });

  it("keeps at least 400px of forward view from the start of a run", () => {
    const game = createGame(syntheticLevel(), 1);
    place(game, -800, 300, 1);
    let minForward = Infinity;
    let steadyForward = 0;
    for (let f = 0; f < 120; f++) {
      stepGame(game, input({ right: true }));
      const forward = 375 + (game.camera.cx - game.player.x);
      minForward = Math.min(minForward, forward);
      steadyForward = forward;
    }
    console.log(`run forward view: min ${minForward.toFixed(0)}px, steady ${steadyForward.toFixed(0)}px`);
    expect(game.player.vx).toBe(18);
    expect(minForward).toBeGreaterThanOrEqual(400);
    expect(steadyForward).toBeGreaterThanOrEqual(480);
    expect(Math.abs(game.camera.vx)).toBeLessThanOrEqual(26);
  });

  it("recovers forward view after a full-speed reversal", () => {
    const game = createGame(syntheticLevel(), 1);
    place(game, -800, 300, 1);
    stepN(game, input({ right: true }), 90);
    expect(game.player.vx).toBe(18);
    let recoverFrame = -1;
    let forwardAt30 = 0;
    for (let f = 1; f <= 120; f++) {
      stepGame(game, input({ left: true }));
      const forward = 375 - (game.camera.cx - game.player.x);
      if (f === 30) forwardAt30 = forward;
      if (recoverFrame < 0 && forward >= 400) recoverFrame = f;
    }
    console.log(`reversal: forward at 30f ${forwardAt30.toFixed(0)}px, >=400px at ${recoverFrame}f`);
    expect(forwardAt30).toBeGreaterThanOrEqual(300);
    expect(recoverFrame).toBeGreaterThan(0);
    expect(recoverFrame).toBeLessThanOrEqual(45);
  });

  it("keeps the player on screen through a jump and a long fall", () => {
    const game = createGame(syntheticLevel(), 1);
    place(game, 0, 300, 1);
    stepN(game, input(), 30);
    let minScreenY = Infinity;
    let maxScreenY = -Infinity;
    for (let f = 0; f < 60; f++) {
      stepGame(game, input({ up: f < 20 }));
      const screenY = game.player.y - game.camera.cy + 250;
      minScreenY = Math.min(minScreenY, screenY);
      maxScreenY = Math.max(maxScreenY, screenY);
    }
    console.log(`jump screen y range: ${minScreenY.toFixed(0)}..${maxScreenY.toFixed(0)}`);
    expect(minScreenY).toBeGreaterThan(20);
    expect(maxScreenY).toBeLessThan(480);

    place(game, 0, 300, 1);
    game.player.y = -500;
    game.player.mode = "fall";
    game.player.grounded = false;
    game.camera = snapCamera(game.data.cameraBounds, game.player, 1);
    let minBelowView = Infinity;
    let maxFallScreenY = -Infinity;
    for (let f = 0; f < 200 && game.player.mode === "fall"; f++) {
      stepGame(game, input());
      const screenY = game.player.y - game.camera.cy + 250;
      maxFallScreenY = Math.max(maxFallScreenY, screenY);
      if (game.player.vy > 11) {
        minBelowView = Math.min(minBelowView, 500 - screenY);
      }
    }
    console.log(`fall: max screen y ${maxFallScreenY.toFixed(0)}, min below view ${minBelowView.toFixed(0)}px`);
    expect(maxFallScreenY).toBeLessThan(480);
    expect(minBelowView).toBeGreaterThanOrEqual(120);
  });

  it("converges when the player stops", () => {
    const game = createGame(syntheticLevel(), 1);
    place(game, -800, 300, 1);
    stepN(game, input({ right: true }), 60);
    stepN(game, input(), 150);
    const settledCx = game.camera.cx;
    stepN(game, input(), 30);
    console.log(
      `static settle: offset ${(game.camera.cx - game.player.x).toFixed(1)}px, ` +
        `drift in 30f ${Math.abs(game.camera.cx - settledCx).toFixed(2)}px`,
    );
    expect(Math.abs(game.camera.cx - game.player.x - 110)).toBeLessThanOrEqual(20);
    expect(Math.abs(game.camera.cx - settledCx)).toBeLessThan(1);
    expect(Math.abs(game.camera.vx)).toBeLessThan(0.5);
  });

  it("clamps the centre to the camera bounds", () => {
    const game = createGame(syntheticLevel(), 1);
    place(game, 1400, 300, 1);
    stepN(game, input({ right: true }), 60);
    expect(game.camera.cx).toBeLessThanOrEqual(1500 - 375);
    expect(game.camera.cy).toBeGreaterThanOrEqual(-750 + 250);
    expect(game.camera.cy).toBeLessThanOrEqual(750 - 250);
  });
});
