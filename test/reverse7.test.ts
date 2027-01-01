import { describe, expect, it } from "vitest";
import { createGame, stepGame, type GameState } from "../lib/engine.ts";
import { input, loadBase, place, stepN, stepUntil } from "./helpers.ts";

function brokenAt(game: GameState, cell: [number, number]): boolean {
  return game.solids.some(
    (s) => s.cell[0] === cell[0] && s.cell[1] === cell[1] && s.broken,
  );
}

function switchByMeca(game: GameState, meca: string) {
  return game.switches.find((s) => s.meca === meca);
}

function doorByMeca(game: GameState, meca: string) {
  return game.doors.find((d) => d.meca === meca);
}

/** First throw (upper + descent glass) and the free S1 slash. */
function firstThrowAndSlash(game: GameState): void {
  place(game, -412, 270, 1);
  stepGame(game, input({ attack: true }));
  expect(game.throws).toBe(1);
  stepUntil(game, input(), (g) => g.player.canShoot, 200);
  expect(game.player.canShoot).toBe(true);
  // Upper glass (normal cell 3,1) and descent glass (normal cell 8,3),
  // mirrored to (-4,1) and (-9,3).
  expect(brokenAt(game, [-4, 1])).toBe(true);
  expect(brokenAt(game, [-9, 3])).toBe(true);

  place(game, -1030, 720, -1);
  stepGame(game, input({ attack: true }));
  expect(game.throws).toBe(1);
  stepUntil(game, input(), (g) => doorByMeca(g, "Meca1")?.state === "open", 600);
  expect(switchByMeca(game, "Meca1")?.activated).toBe(true);
  expect(doorByMeca(game, "Meca1")?.state).toBe("open");
  expect(game.throws).toBe(1);
}

/** Second throw: crouch throw at S2 from the upper corridor. */
function secondThrow(game: GameState): void {
  place(game, -870, 0, -1, "duck");
  stepGame(game, input({ down: true, attack: true }));
  expect(game.throws).toBe(2);
  stepUntil(
    game,
    input({ down: true }),
    (g) => doorByMeca(g, "Meca2")?.state === "open",
    600,
  );
  expect(switchByMeca(game, "Meca2")?.activated).toBe(true);
  expect(doorByMeca(game, "Meca2")?.state).toBe("open");
  // The disc was frozen during the cutscene; wait for it to come back.
  stepUntil(game, input({ down: true }), (g) => g.player.canShoot, 300);
  expect(game.player.canShoot).toBe(true);
}

describe("reverse level 7", () => {
  it("clears in 4 throws (PERFECT)", () => {
    const game = createGame(loadBase(7), 22);
    firstThrowAndSlash(game);
    secondThrow(game);

    // Third throw: break the glass wall G from the step. Standing still,
    // the disc leaves the camera range before reaching S3.
    place(game, -1660, 180, -1);
    stepGame(game, input({ attack: true }));
    expect(game.throws).toBe(3);
    stepUntil(game, input(), (g) => g.player.canShoot, 300);
    expect(brokenAt(game, [-20, 1])).toBe(true);
    expect(switchByMeca(game, "Meca3")?.activated).toBe(false);

    // Fourth throw: crouch throw at S3 from the left corridor.
    place(game, -2490, 180, -1, "duck");
    stepGame(game, input({ down: true, attack: true }));
    expect(game.throws).toBe(4);
    stepUntil(
      game,
      input({ down: true }),
      (g) => doorByMeca(g, "Meca3")?.state === "open",
      600,
    );
    expect(switchByMeca(game, "Meca3")?.activated).toBe(true);

    place(game, -2700, 180, -1);
    stepUntil(game, input({ left: true }), (g) => g.status === "won", 300);
    expect(game.status).toBe("won");
    expect(game.throws).toBe(4);
    expect(game.stars).toBe(3);
  });

  it("hits S2 from both ends of the specified range", () => {
    for (const x of [-937, -852]) {
      const game = createGame(loadBase(7), 22);
      place(game, x, 0, -1, "duck");
      stepGame(game, input({ down: true, attack: true }));
      stepN(game, input({ down: true }), 60);
      expect(switchByMeca(game, "Meca2")?.activated, `x=${x}`).toBe(true);
    }
  });

  it("clears in 3 throws when the third is thrown while running", () => {
    const game = createGame(loadBase(7), 22);
    firstThrowAndSlash(game);
    secondThrow(game);

    // Arrive on the step at full speed with the camera already tracking,
    // throw inside x=-1686..-1653, and keep running left so the camera
    // follows the disc past the glass wall to S3.
    place(game, -1625, 180, -1);
    game.player.vx = -18;
    game.camera.cx = game.player.x - 152;
    game.camera.vx = -18;
    game.camera.smoothVx = -18;
    game.camera.lookX = -168;
    let thrown = false;
    for (let f = 0; f < 200 && doorByMeca(game, "Meca3")?.state !== "open"; f++) {
      const inWindow = game.player.x <= -1653 && game.player.x >= -1686;
      stepGame(game, input({ left: true, attack: inWindow && !thrown }));
      if (inWindow) thrown = true;
    }
    expect(thrown).toBe(true);
    expect(game.throws).toBe(3);
    expect(brokenAt(game, [-20, 1])).toBe(true);
    expect(switchByMeca(game, "Meca3")?.activated).toBe(true);
    expect(doorByMeca(game, "Meca3")?.state).toBe("open");

    place(game, -2700, 180, -1);
    stepUntil(game, input({ left: true }), (g) => g.status === "won", 300);
    expect(game.status).toBe("won");
    expect(game.throws).toBe(3);
    expect(game.stars).toBe(3);
  });

  it("does not reach S3 from a long standstill on the step", () => {
    const game = createGame(loadBase(7), 22);
    place(game, -1670, 180, -1);
    stepN(game, input(), 120);
    stepGame(game, input({ attack: true }));
    stepUntil(game, input(), (g) => g.player.canShoot, 300);
    expect(brokenAt(game, [-20, 1])).toBe(true);
    expect(switchByMeca(game, "Meca3")?.activated).toBe(false);
  });
});
