import { describe, expect, it } from "vitest";
import { loadSoundSettings, saveSoundSettings, SoundEngine } from "../lib/audio.ts";
import { createGame, type GameEventKind } from "../lib/engine.ts";
import { Particles } from "../lib/render.ts";
import { syntheticLevel } from "./helpers.ts";
import { InputState, PressBuffer } from "../lib/input.ts";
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
  });

  it("clears held keys on blur", () => {
    const input = new InputState();
    input.press("ArrowLeft", false);
    input.clear();
    expect(input.sample()).toEqual(NO_INPUT);
  });
});

describe("press buffer", () => {
  it("holds a jump until landing, then fires one clean edge", () => {
    const buffer = new PressBuffer();
    buffer.bufferUp(10);
    const held = { ...NO_INPUT, up: true };
    expect(buffer.apply(held, 11, false, false).up).toBe(false);
    expect(buffer.apply(held, 13, true, false).up).toBe(true);
    // After firing, the held key passes through without a second edge.
    expect(buffer.apply(held, 14, true, false).up).toBe(true);
  });

  it("does not fire late after the window expires while held", () => {
    const buffer = new PressBuffer();
    buffer.bufferUp(10, 4);
    const held = { ...NO_INPUT, up: true };
    expect(buffer.apply(held, 20, true, false).up).toBe(false);
    expect(buffer.apply({ ...NO_INPUT }, 21, true, false).up).toBe(false);
    expect(buffer.apply(held, 22, true, false).up).toBe(true);
  });

  it("buffers attack independently", () => {
    const buffer = new PressBuffer();
    buffer.bufferAttack(5);
    const held = { ...NO_INPUT, attack: true };
    expect(buffer.apply(held, 6, true, false).attack).toBe(false);
    expect(buffer.apply(held, 8, true, true).attack).toBe(true);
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
