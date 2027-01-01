import { NO_INPUT, type Input } from "./types.ts";

/**
 * Keyboard state and press buffering for gameplay.
 *
 * Keys are tracked by physical `code`, so the layout (QWERTY/AZERTY/JIS)
 * does not matter and auto-repeat never creates a second press. A tap that
 * starts and ends between two simulation steps is remembered as a pulse so
 * it cannot be lost.
 *
 * On top of that, a press that cannot take effect yet (jump pressed after
 * the double jump is spent, attack pressed while the disc is still out,
 * down pressed mid-air, anything pressed during a door cutscene) is held
 * in the PressBuffer and fired on the first step where it can take effect.
 * The engine and its physics are untouched: buffering only decides which
 * step's Input carries the press.
 */

/** Steps a buffered press stays alive: 8 steps at 30fps, about 267ms. */
export const BUFFER_WINDOW_FRAMES = 8;
/**
 * Steps a fired down press stays applied: 6 steps, 200ms. Down is a held
 * action (crouch/slide), so a tap that lands must not end the slide on the
 * very next step; a deliberate tap still ends after this minimum.
 */
export const DOWN_SUSTAIN_FRAMES = 6;
/**
 * Extra steps a buffered press may survive while the world is frozen for a
 * door cutscene: 30 steps, 1s. Presses near the end of the cutscene fire
 * when play resumes; older ones expire instead of surprising the player.
 */
export const FROZEN_EXTENSION_CAP_FRAMES = 30;

export type InputKey = keyof Input;

const CODE_TO_KEY: Record<string, InputKey> = {
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  ArrowUp: "up",
  KeyW: "up",
  ArrowDown: "down",
  KeyS: "down",
  Space: "attack",
  // Canvas taps press attack through their own code so a tap ending can
  // never release a physically held Space key, or the other way round.
  PointerAttack: "attack",
};

const GAME_CODES = new Set([
  "ArrowLeft", "KeyA", "ArrowRight", "KeyD", "ArrowUp", "KeyW",
  "ArrowDown", "KeyS", "Space", "KeyR", "KeyM", "KeyP",
]);

export function inputKeyForCode(code: string): InputKey | null {
  return CODE_TO_KEY[code] ?? null;
}

export function isGameCode(code: string): boolean {
  return GAME_CODES.has(code);
}

export class InputState {
  private heldCodes = new Set<string>();
  private pulses = new Set<InputKey>();

  /** Returns the gameplay key for a fresh press, or null for repeat/other. */
  press(code: string, repeat: boolean): InputKey | null {
    const key = inputKeyForCode(code);
    if (!key) return null;
    const alreadyHeld = this.heldCodes.has(code);
    this.heldCodes.add(code);
    if (repeat || alreadyHeld) return null;
    // Edge-triggered keys and down need a pulse; directions are held state
    // and a sub-step direction tap has no useful one-step meaning.
    if (key === "up" || key === "down" || key === "attack") this.pulses.add(key);
    return key;
  }

  release(code: string): void {
    this.heldCodes.delete(code);
  }

  clear(): void {
    this.heldCodes.clear();
    this.pulses.clear();
  }

  isHeld(key: InputKey): boolean {
    for (const code of this.heldCodes) {
      if (CODE_TO_KEY[code] === key) return true;
    }
    return false;
  }

  /** Held keys plus any tap pulses, for one simulation step. */
  sample(): Input {
    const input: Input = {
      left: this.isHeld("left"),
      right: this.isHeld("right"),
      up: this.isHeld("up") || this.pulses.has("up"),
      down: this.isHeld("down") || this.pulses.has("down"),
      attack: this.isHeld("attack") || this.pulses.has("attack"),
    };
    this.pulses.clear();
    return input;
  }

  /** Drop a pending pulse (for example when a buffered press takes over). */
  clearPulse(key: InputKey): void {
    this.pulses.delete(key);
  }
}

/** The slice of player state the buffering decisions read. */
export interface PlayerActionState {
  mode: string;
  grounded: boolean;
  canShoot: boolean;
  usedDoubleJump: boolean;
  slideEndTimer: number;
  vx: number;
}

/** Whether each buffered press could take effect on the coming step. */
export interface ActionReadiness {
  jump: boolean;
  /** A press that meant "throw": only fires once the disc is back. */
  attackThrow: boolean;
  /** A press that meant "attack either way" (for example chaining slash). */
  attackAny: boolean;
  down: boolean;
  /**
   * Grounded but down should wait a step or two: landing recovery, where
   * speed is still below the slide threshold, or the slide-end lockout.
   * Firing at once would turn a landing slide into a dead-stop crouch.
   */
  downHold: boolean;
}

export function actionReadiness(
  player: PlayerActionState,
  frozen: boolean,
): ActionReadiness {
  if (frozen) {
    return {
      jump: false, attackThrow: false, attackAny: false, down: false, downHold: false,
    };
  }
  const mode = player.mode;
  const airborne = mode === "jump" || mode === "fall";
  const canAct = mode !== "slash" && mode !== "hurt" && mode !== "dead" && mode !== "win";
  // Landing recovery caps speed below the slide threshold (air speed is
  // clamped lower than ground speed), so a fast landing waits a step or
  // two for speed to cross the threshold instead of dead-stop crouching.
  // A slow landing crouches at once, as a dodge should.
  const speed = Math.abs(player.vx);
  const down =
    mode === "duck" || mode === "slide" ||
    (mode === "run" && player.slideEndTimer === 0) ||
    (mode === "recept" && player.slideEndTimer === 0 && (speed > 15 || speed <= 12));
  return {
    jump:
      mode === "run" || mode === "recept" || mode === "duck" || mode === "slide" ||
      (airborne && !player.usedDoubleJump),
    attackThrow: canAct && player.canShoot,
    attackAny:
      canAct &&
      (player.canShoot ||
        (player.grounded && mode !== "duck" && mode !== "slide")),
    down,
    downHold: !down && (mode === "run" || mode === "recept"),
  };
}

export type BufferedPress = "jump" | "throw" | "attack" | "down";

/**
 * Decide what a fresh press should be buffered as, or null when it takes
 * effect on the next step by itself. Down always buffers so that every
 * tap gets the sustain minimum, whenever it lands.
 */
export function bufferedPressFor(
  key: InputKey,
  player: PlayerActionState,
  frozen: boolean,
): BufferedPress | null {
  const mode = player.mode;
  if (mode === "hurt" || mode === "dead" || mode === "win") return null;
  const airborne = mode === "jump" || mode === "fall";
  const throwOnly =
    !player.canShoot && (!player.grounded || mode === "duck" || mode === "slide");
  switch (key) {
    case "up":
      return frozen || mode === "slash" || (airborne && player.usedDoubleJump)
        ? "jump"
        : null;
    case "attack":
      if (frozen) return throwOnly ? "throw" : "attack";
      if (mode === "slash") return "attack";
      return throwOnly ? "throw" : null;
    case "down":
      return "down";
    default:
      return null;
  }
}

interface Pending {
  pressFrame: number;
  deadline: number;
  windowFrames: number;
}

/**
 * Holds presses that arrived too early and fires each on the first step
 * where it can take effect. While a jump/attack press is buffered its held
 * state is suppressed, so the engine still sees one clean rising edge when
 * the buffer fires, and no late edge if the window expires while held.
 */
export class PressBuffer {
  private jump: Pending | null = null;
  private attack: (Pending & { intent: "throw" | "attack" }) | null = null;
  private down: Pending | null = null;
  private downSustainFrom = -Infinity;
  private downSustainUntil = -Infinity;

  press(
    kind: BufferedPress,
    frame: number,
    windowFrames = BUFFER_WINDOW_FRAMES,
  ): void {
    const pending: Pending = {
      pressFrame: frame,
      deadline: frame + windowFrames,
      windowFrames,
    };
    if (kind === "jump") this.jump = pending;
    else if (kind === "down") this.down = pending;
    else this.attack = { ...pending, intent: kind };
  }

  /** Forget a buffered press, for example when a newer press acts at once. */
  cancel(kind: BufferedPress): void {
    if (kind === "jump") this.jump = null;
    else if (kind === "down") this.down = null;
    else this.attack = null;
  }

  clear(): void {
    this.jump = null;
    this.attack = null;
    this.down = null;
    this.downSustainFrom = -Infinity;
    this.downSustainUntil = -Infinity;
  }

  private extendFrozen(pending: Pending): void {
    const cap =
      pending.pressFrame + pending.windowFrames + FROZEN_EXTENSION_CAP_FRAMES;
    pending.deadline = Math.min(pending.deadline + 1, cap);
  }

  /**
   * Adjust one step's input. `ready` says which buffered presses can take
   * effect on this step; `frozen` marks door-cutscene steps, where the
   * world does not move and deadlines stretch up to the cap.
   */
  apply(
    input: Input,
    frame: number,
    ready: ActionReadiness,
    frozen = false,
    prev: Input = NO_INPUT,
  ): Input {
    const result = { ...input };
    let jumpFired = false;

    if (this.jump) {
      if (frozen) {
        this.extendFrozen(this.jump);
        result.up = false;
      } else if (frame <= this.jump.deadline) {
        if (ready.jump) {
          result.up = true;
          jumpFired = true;
          this.jump = null;
        } else {
          result.up = false;
        }
      } else if (input.up) {
        // Expired while still held: keep suppressing until release so the
        // engine does not see a late rising edge.
        result.up = false;
      } else {
        this.jump = null;
      }
    }

    if (this.attack) {
      const canFire =
        this.attack.intent === "throw" ? ready.attackThrow : ready.attackAny;
      if (frozen) {
        this.extendFrozen(this.attack);
        result.attack = false;
      } else if (frame <= this.attack.deadline) {
        if (canFire) {
          result.attack = true;
          this.attack = null;
        } else {
          result.attack = false;
        }
      } else if (input.attack) {
        result.attack = false;
      } else {
        this.attack = null;
      }
    }

    if (this.down) {
      if (frozen) {
        this.extendFrozen(this.down);
      } else if (frame <= this.down.deadline) {
        if (ready.down) {
          this.down = null;
          this.downSustainFrom = frame;
          this.downSustainUntil = frame + DOWN_SUSTAIN_FRAMES - 1;
        } else if (input.down) {
          // Held through a fall: the press stays alive until it can land,
          // and the window only starts counting once it is released.
          this.down.pressFrame = frame;
          this.down.deadline = frame + this.down.windowFrames;
        }
        if (!ready.down && ready.downHold) {
          // Keep the held down from reaching the engine until it can
          // slide (or recovery ends); airborne down passes through, as
          // the engine reads it there for shield contact.
          result.down = false;
        }
      } else {
        // Expired: a still-held down simply passes through as held state.
        this.down = null;
      }
    }

    if (frame <= this.downSustainUntil) {
      if (frame > this.downSustainFrom && (input.up || input.attack)) {
        // A fresh jump/attack press ends the minimum crouch/slide.
        this.downSustainUntil = -Infinity;
      } else {
        result.down = true;
      }
    }

    if (!frozen && this.downSustainFrom === frame && frame <= this.downSustainUntil) {
      // Down takes effect this step, and on the ground the engine resolves
      // it before jump/attack, which would swallow a simultaneous press.
      // A fresh jump press wins outright; a fresh attack press is held one
      // step so it becomes the crouch/slide throw it was paired with.
      if (result.up && !prev.up && !jumpFired) {
        result.down = false;
        this.downSustainUntil = -Infinity;
      } else if (result.attack && !prev.attack) {
        result.attack = false;
        this.attack = {
          pressFrame: frame,
          deadline: frame + BUFFER_WINDOW_FRAMES,
          windowFrames: BUFFER_WINDOW_FRAMES,
          intent: "attack",
        };
      }
    }

    if (
      !frozen && result.up && !prev.up && result.attack && !prev.attack
    ) {
      // Jump resolves before attack on the ground, which would swallow a
      // simultaneous attack press; hold it one step so it becomes the
      // air throw it was paired with.
      result.attack = false;
      this.attack = {
        pressFrame: frame,
        deadline: frame + BUFFER_WINDOW_FRAMES,
        windowFrames: BUFFER_WINDOW_FRAMES,
        intent: "attack",
      };
    }

    if (jumpFired) {
      // The engine checks down before jump on the ground, so a landing
      // crouch/slide must not swallow a buffered jump firing this step.
      result.down = false;
      this.down = null;
      this.downSustainUntil = -Infinity;
    }

    return result;
  }
}
