import { describe, expect, it } from "vitest";
import { loadSoundSettings, saveSoundSettings, SoundEngine } from "../lib/audio.ts";
import { createGame, type GameEventKind } from "../lib/engine.ts";
import { Particles } from "../lib/render.ts";
import { syntheticLevel } from "./helpers.ts";
import {
  actionReadiness,
  BUFFER_WINDOW_FRAMES,
  bufferedPressFor,
  DOWN_SUSTAIN_FRAMES,
  FROZEN_EXTENSION_CAP_FRAMES,
  InputState,
  PressBuffer,
  type ActionReadiness,
  type PlayerActionState,
} from "../lib/input.ts";
import { initialSave } from "../lib/rules.ts";
import { loadSave, persistSave, SAVE_KEY } from "../lib/save.ts";
import { NO_INPUT } from "../lib/types.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    map,
  };
}

describe("save persistence", () => {
  it("round-trips through storage", () => {
    const storage = memoryStorage();
    const save = initialSave();
    const first = save.entries[0];
    if (first) {
      first.state = "win";
      first.stars = 3;
      first.played = true;
    }
    persistSave(storage, save);
    expect(loadSave(storage)).toEqual(save);
  });

  it("falls back to a fresh save for corrupt data", () => {
    for (const raw of ["not json", "{}", '{"v":"0.2","l":""}', '{"v":"0.3","l":"short"}', "42"]) {
      const storage = memoryStorage({ [SAVE_KEY]: raw });
      expect(loadSave(storage)).toEqual(initialSave());
    }
    expect(loadSave(null)).toEqual(initialSave());
    expect(
      loadSave({
        getItem: () => {
          throw new Error("denied");
        },
      }),
    ).toEqual(initialSave());
  });
});

describe("sound settings", () => {
  it("round-trips and clamps volume", () => {
    const storage = memoryStorage();
    saveSoundSettings(storage, { volume: 0.35, muted: true });
    expect(loadSoundSettings(storage)).toEqual({ volume: 0.35, muted: true });
    saveSoundSettings(storage, { volume: 4, muted: false });
    expect(loadSoundSettings(storage).volume).toBe(1);
  });

  it("falls back to defaults for corrupt data", () => {
    const storage = memoryStorage({ "disc-escape-sound-v1": "{broken" });
    expect(loadSoundSettings(storage)).toEqual({ volume: 0.8, muted: false });
    expect(loadSoundSettings(null)).toEqual({ volume: 0.8, muted: false });
  });
});

describe("input state", () => {
  it("maps arrows and WASD to the same keys", () => {
    const input = new InputState();
    input.press("KeyA", false);
    input.press("ArrowRight", false);
    const sampled = input.sample();
    expect(sampled.left).toBe(true);
    expect(sampled.right).toBe(true);
    input.release("KeyA");
    expect(input.sample().left).toBe(false);
  });

  it("ignores auto-repeat and keeps quick taps as pulses", () => {
    const input = new InputState();
    expect(input.press("Space", false)).toBe("attack");
    expect(input.press("Space", true)).toBeNull();
    input.release("Space");
    // The tap ended before any step sampled it, but it is not lost.
    expect(input.sample().attack).toBe(true);
    expect(input.sample().attack).toBe(false);
    // Down taps pulse too, so a sub-step crouch/slide press registers.
    input.press("ArrowDown", false);
    input.release("ArrowDown");
    expect(input.sample().down).toBe(true);
    expect(input.sample().down).toBe(false);
  });

  it("keeps pointer attack separate from a held Space key", () => {
    const input = new InputState();
    input.press("Space", false);
    input.sample();
    expect(input.press("PointerAttack", false)).toBe("attack");
    input.release("PointerAttack");
    // Releasing the tap must not release the physically held Space.
    expect(input.sample().attack).toBe(true);
    input.release("Space");
    expect(input.sample().attack).toBe(false);
  });

  it("clears held keys on blur", () => {
    const input = new InputState();
    input.press("ArrowLeft", false);
    input.clear();
    expect(input.sample()).toEqual(NO_INPUT);
  });
});

const NOT_READY: ActionReadiness = {
  jump: false,
  attackThrow: false,
  attackAny: false,
  down: false,
  downHold: false,
};
const ready = (partial: Partial<ActionReadiness>): ActionReadiness => ({
  ...NOT_READY,
  ...partial,
});
const player = (partial: Partial<PlayerActionState>): PlayerActionState => ({
  mode: "run",
  grounded: true,
  canShoot: true,
  usedDoubleJump: false,
  slideEndTimer: 0,
  vx: 0,
  ...partial,
});

describe("press buffer", () => {
  it("fixes the buffering numbers", () => {
    // 30 simulation steps per second: 8 steps is about 267ms of grace,
    // a down tap applies for at least 6 steps (200ms), and a press during
    // a door cutscene may stretch by at most 30 steps (1s).
    expect(BUFFER_WINDOW_FRAMES).toBe(8);
    expect(DOWN_SUSTAIN_FRAMES).toBe(6);
    expect(FROZEN_EXTENSION_CAP_FRAMES).toBe(30);
  });

  it("holds a jump until landing, then fires one clean edge", () => {
    const buffer = new PressBuffer();
    buffer.press("jump", 10);
    const held = { ...NO_INPUT, up: true };
    expect(buffer.apply(held, 11, NOT_READY).up).toBe(false);
    expect(buffer.apply(held, 13, ready({ jump: true })).up).toBe(true);
    // After firing, the held key passes through without a second edge.
    expect(buffer.apply(held, 14, ready({ jump: true })).up).toBe(true);
  });

  it("fires on the last frame of the window and not after it", () => {
    const inTime = new PressBuffer();
    inTime.press("jump", 10);
    expect(inTime.apply(NO_INPUT, 18, ready({ jump: true })).up).toBe(true);
    const tooLate = new PressBuffer();
    tooLate.press("jump", 10);
    expect(tooLate.apply(NO_INPUT, 19, ready({ jump: true })).up).toBe(false);
  });

  it("does not fire late after the window expires while held", () => {
    const buffer = new PressBuffer();
    buffer.press("jump", 10, 4);
    const held = { ...NO_INPUT, up: true };
    expect(buffer.apply(held, 20, ready({ jump: true })).up).toBe(false);
    expect(buffer.apply({ ...NO_INPUT }, 21, ready({ jump: true })).up).toBe(false);
    expect(buffer.apply(held, 22, ready({ jump: true })).up).toBe(true);
  });

  it("lets a newer immediate press cancel a stale buffered one", () => {
    const buffer = new PressBuffer();
    buffer.press("jump", 10, 4);
    buffer.cancel("jump");
    const held = { ...NO_INPUT, up: true };
    expect(buffer.apply(held, 20, ready({ jump: true })).up).toBe(true);
  });

  it("fires a throw press in mid-air once the disc is back", () => {
    const buffer = new PressBuffer();
    buffer.press("throw", 5);
    const held = { ...NO_INPUT, attack: true };
    // Landing alone must not turn the intended throw into a slash:
    // attackAny readiness does not fire a throw press.
    expect(buffer.apply(held, 6, ready({ attackAny: true })).attack).toBe(false);
    expect(buffer.apply(held, 8, ready({ attackThrow: true, attackAny: true })).attack).toBe(true);
  });

  it("chains a slash press into the next slash without the disc", () => {
    const buffer = new PressBuffer();
    buffer.press("attack", 5);
    const held = { ...NO_INPUT, attack: true };
    expect(buffer.apply(held, 6, NOT_READY).attack).toBe(false);
    expect(buffer.apply(held, 8, ready({ attackAny: true })).attack).toBe(true);
  });

  it("sustains a down tap for the minimum, then releases it", () => {
    const buffer = new PressBuffer();
    buffer.press("down", 10);
    // Pressed mid-air, released before landing: fires on the landing step.
    expect(buffer.apply(NO_INPUT, 12, NOT_READY).down).toBe(false);
    for (let frame = 14; frame < 14 + DOWN_SUSTAIN_FRAMES; frame++) {
      expect(buffer.apply(NO_INPUT, frame, ready({ down: true })).down).toBe(true);
    }
    expect(buffer.apply(NO_INPUT, 14 + DOWN_SUSTAIN_FRAMES, ready({ down: true })).down).toBe(false);
  });

  it("keeps a held down press alive through a long fall", () => {
    const buffer = new PressBuffer();
    buffer.press("down", 0);
    const held = { ...NO_INPUT, down: true };
    for (let frame = 1; frame <= 40; frame++) {
      buffer.apply(held, frame, NOT_READY);
    }
    // Released right at landing, the sustain still applies.
    expect(buffer.apply(NO_INPUT, 41, ready({ down: true })).down).toBe(true);
    expect(buffer.apply(NO_INPUT, 41 + DOWN_SUSTAIN_FRAMES, ready({ down: true })).down).toBe(false);
  });

  it("ends the down sustain on a fresh jump or attack press", () => {
    const buffer = new PressBuffer();
    buffer.press("down", 0);
    expect(buffer.apply(NO_INPUT, 1, ready({ down: true })).down).toBe(true);
    const jumping = buffer.apply({ ...NO_INPUT, up: true }, 2, ready({ down: true }));
    expect(jumping.down).toBe(false);
    expect(jumping.up).toBe(true);
  });

  it("does not let a landing slide swallow a buffered jump", () => {
    const buffer = new PressBuffer();
    buffer.press("down", 10);
    buffer.press("jump", 11);
    const landing = buffer.apply(NO_INPUT, 12, ready({ jump: true, down: true }));
    expect(landing.up).toBe(true);
    expect(landing.down).toBe(false);
    expect(buffer.apply(NO_INPUT, 13, ready({ down: true })).down).toBe(false);
  });

  it("holds a simultaneous attack one step so it throws from the crouch", () => {
    const buffer = new PressBuffer();
    buffer.press("down", 10);
    const both = { ...NO_INPUT, down: true, attack: true };
    const first = buffer.apply(both, 11, ready({ down: true, attackThrow: true, attackAny: true }));
    expect(first.down).toBe(true);
    expect(first.attack).toBe(false);
    const second = buffer.apply(
      { ...NO_INPUT, down: true },
      12,
      ready({ down: true, attackThrow: true, attackAny: true }),
      false,
      first,
    );
    expect(second.down).toBe(true);
    expect(second.attack).toBe(true);
  });

  it("holds a simultaneous attack one step so it throws from the jump", () => {
    const buffer = new PressBuffer();
    const both = { ...NO_INPUT, up: true, attack: true };
    const first = buffer.apply(both, 11, ready({ jump: true, attackThrow: true, attackAny: true }));
    expect(first.up).toBe(true);
    expect(first.attack).toBe(false);
    const second = buffer.apply(NO_INPUT, 12, ready({ attackThrow: true, attackAny: true }), false, first);
    expect(second.attack).toBe(true);
  });

  it("stretches deadlines during a door cutscene, up to the cap", () => {
    const buffer = new PressBuffer();
    buffer.press("jump", 0);
    const held = { ...NO_INPUT, up: true };
    for (let frame = 1; frame <= 20; frame++) {
      expect(buffer.apply(held, frame, NOT_READY, true).up).toBe(false);
    }
    // Play resumes 20 steps later; the press is still inside its window.
    expect(buffer.apply(held, 21, ready({ jump: true })).up).toBe(true);

    const stale = new PressBuffer();
    stale.press("jump", 0);
    for (let frame = 1; frame <= 60; frame++) {
      stale.apply(held, frame, NOT_READY, true);
    }
    // Beyond window + cap the press has expired and stays suppressed
    // until the key is released.
    expect(stale.apply(held, 61, ready({ jump: true })).up).toBe(false);
    expect(stale.apply(NO_INPUT, 62, ready({ jump: true })).up).toBe(false);
    expect(stale.apply(held, 63, ready({ jump: true })).up).toBe(true);
  });
});

describe("buffering decisions", () => {
  it("buffers only presses that cannot take effect yet", () => {
    // Jump: grounded and double-jump presses act at once.
    expect(bufferedPressFor("up", player({}), false)).toBeNull();
    expect(bufferedPressFor("up", player({ mode: "fall", grounded: false }), false)).toBeNull();
    expect(
      bufferedPressFor("up", player({ mode: "fall", grounded: false, usedDoubleJump: true }), false),
    ).toBe("jump");
    expect(bufferedPressFor("up", player({ mode: "slash" }), false)).toBe("jump");
    // Attack: grounded without the disc is a slash and acts at once;
    // airborne or crouching/sliding without the disc must wait for it.
    expect(bufferedPressFor("attack", player({ canShoot: false }), false)).toBeNull();
    expect(
      bufferedPressFor("attack", player({ mode: "fall", grounded: false, canShoot: false }), false),
    ).toBe("throw");
    expect(bufferedPressFor("attack", player({ mode: "duck", canShoot: false }), false)).toBe("throw");
    expect(bufferedPressFor("attack", player({ mode: "slide", canShoot: false }), false)).toBe("throw");
    expect(bufferedPressFor("attack", player({ mode: "slash", canShoot: false }), false)).toBe("attack");
    expect(bufferedPressFor("attack", player({}), false)).toBeNull();
    // Down always buffers for the sustain minimum; directions never do.
    expect(bufferedPressFor("down", player({ mode: "fall", grounded: false }), false)).toBe("down");
    expect(bufferedPressFor("left", player({}), false)).toBeNull();
    // Nothing buffers while hurt or finished.
    expect(bufferedPressFor("up", player({ mode: "hurt" }), false)).toBeNull();
    expect(bufferedPressFor("down", player({ mode: "dead" }), false)).toBeNull();
  });

  it("buffers every action press during a door cutscene", () => {
    expect(bufferedPressFor("up", player({}), true)).toBe("jump");
    expect(bufferedPressFor("attack", player({}), true)).toBe("attack");
    expect(
      bufferedPressFor("attack", player({ mode: "fall", grounded: false, canShoot: false }), true),
    ).toBe("throw");
    expect(bufferedPressFor("down", player({}), true)).toBe("down");
  });

  it("reports readiness from the player state", () => {
    expect(actionReadiness(player({}), false)).toEqual({
      jump: true, attackThrow: true, attackAny: true, down: true, downHold: false,
    });
    // Airborne with the disc back: throw ready, down not yet.
    expect(
      actionReadiness(player({ mode: "fall", grounded: false, usedDoubleJump: true }), false),
    ).toEqual({ jump: false, attackThrow: true, attackAny: true, down: false, downHold: false });
    // Crouching without the disc: jump ready, attack must wait.
    expect(actionReadiness(player({ mode: "duck", canShoot: false }), false)).toEqual({
      jump: true, attackThrow: false, attackAny: false, down: true, downHold: false,
    });
    // Slide-end lockout delays down; slash delays everything but down.
    expect(actionReadiness(player({ slideEndTimer: 3 }), false).down).toBe(false);
    expect(actionReadiness(player({ mode: "slash" }), false)).toEqual({
      jump: false, attackThrow: false, attackAny: false, down: false, downHold: false,
    });
    expect(actionReadiness(player({}), true)).toEqual(NOT_READY);
    // Fast landing recovery holds down until slide speed; slow crouches now.
    const fast = actionReadiness(player({ mode: "recept", vx: 14 }), false);
    expect(fast.down).toBe(false);
    expect(fast.downHold).toBe(true);
    expect(actionReadiness(player({ mode: "recept", vx: 16 }), false).down).toBe(true);
    expect(actionReadiness(player({ mode: "recept", vx: 4 }), false).down).toBe(true);
  });
});

describe("action feedback", () => {
  const kinds: GameEventKind[] = [
    "jump", "doubleJump", "land", "throw", "slash", "discBounce",
    "discReturn", "discCatch", "enemyDie", "enemyShoot", "enemySlash",
    "switchActivate", "doorCamera", "doorOpening", "doorOpen",
    "glassBreak", "bonusAim", "bonusShield", "shieldBlock",
    "playerHurt", "playerDie", "goal",
  ];

  it("stays under the particle cap however busy the frame gets", () => {
    const game = createGame(syntheticLevel(), 1);
    const particles = new Particles();
    for (let round = 0; round < 12; round++) {
      for (const kind of kinds) {
        particles.spawnForEvent(
          { kind, frame: round, x: game.player.x, y: game.player.y, discKind: "player" },
          game,
        );
      }
      particles.emitForState(game);
    }
    expect(particles.count).toBeGreaterThan(0);
    expect(particles.count).toBeLessThanOrEqual(420);
  });

  it("lifts the fog after the goal and resets on clear", () => {
    const game = createGame(syntheticLevel(), 1);
    const particles = new Particles();
    expect(particles.fogClear).toBe(0);
    particles.spawnForEvent({ kind: "goal", frame: 0, x: 900, y: 210 }, game);
    for (let i = 0; i < 90; i++) particles.update(1);
    expect(particles.fogClear).toBeGreaterThan(0.9);
    particles.clear();
    expect(particles.fogClear).toBe(0);
    expect(particles.count).toBe(0);
  });

  it("squashes on landing, stretches on jumping, pulses on the catch", () => {
    const game = createGame(syntheticLevel(), 1);
    const particles = new Particles();
    particles.spawnForEvent({ kind: "land", frame: 0, x: 0, y: 300 }, game);
    expect(particles.squash).toBeGreaterThan(0);
    particles.clear();
    particles.spawnForEvent({ kind: "doubleJump", frame: 0, x: 0, y: 300 }, game);
    expect(particles.squash).toBeLessThan(0);
    particles.spawnForEvent(
      { kind: "discCatch", frame: 0, x: 0, y: 240, discKind: "player" },
      game,
    );
    expect(particles.catchPulse).toBe(1);
    for (let i = 0; i < 40; i++) particles.update(1);
    expect(particles.squash).toBe(0);
    expect(particles.catchPulse).toBe(0);
  });

  it("keeps every sound silent while muted and without a context", () => {
    const engine = new SoundEngine({ volume: 0.8, muted: true });
    for (const kind of kinds) expect(() => engine.playEvent(kind)).not.toThrow();
    for (const kind of ["slide", "slideLoop", "step"] as const) {
      expect(() => engine.playAction(kind)).not.toThrow();
    }
    engine.setMuted(false);
    engine.setVolume(0);
    expect(engine.volume).toBe(0);
    expect(() => engine.playEvent("throw")).not.toThrow();
  });
});
