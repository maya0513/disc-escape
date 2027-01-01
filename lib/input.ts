import type { Input } from "./types.ts";

/**
 * Keyboard state for gameplay. Keys are tracked by physical `code`, so the
 * layout (QWERTY/AZERTY/JIS) does not matter and auto-repeat never creates
 * a second press. A tap that starts and ends between two simulation steps
 * is remembered as a pulse so it cannot be lost.
 */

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
};

export function inputKeyForCode(code: string): InputKey | null {
  return CODE_TO_KEY[code] ?? null;
}

export function isGameCode(code: string): boolean {
  return code in CODE_TO_KEY || code === "KeyR" || code === "KeyM" || code === "KeyP";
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
    // Only edge-triggered keys need a pulse; directions are level-triggered.
    if (key === "up" || key === "attack") this.pulses.add(key);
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

  /** Held directions plus any tap pulses, for one simulation step. */
  sample(): Input {
    const input: Input = {
      left: this.isHeld("left"),
      right: this.isHeld("right"),
      up: this.isHeld("up") || this.pulses.has("up"),
      down: this.isHeld("down"),
      attack: this.isHeld("attack") || this.pulses.has("attack"),
    };
    this.pulses.clear();
    return input;
  }

  /** Drop pending pulses (for example when a buffered press takes over). */
  clearPulse(key: InputKey): void {
    this.pulses.delete(key);
  }
}

/**
 * Press buffering for landing: a jump or attack pressed slightly too early
 * (double jump already spent, disc still out, mid-slash) is held for a few
 * frames and fired on the first step where it can take effect. While a
 * press is buffered its held state is suppressed, so the engine still sees
 * a clean rising edge when the buffer fires.
 */
export class PressBuffer {
  private upUntil = -Infinity;
  private attackUntil = -Infinity;
  suppressUp = false;
  suppressAttack = false;

  bufferUp(frame: number, windowFrames = 8): void {
    this.upUntil = frame + windowFrames;
    this.suppressUp = true;
  }

  bufferAttack(frame: number, windowFrames = 8): void {
    this.attackUntil = frame + windowFrames;
    this.suppressAttack = true;
  }

  clear(): void {
    this.upUntil = -Infinity;
    this.attackUntil = -Infinity;
    this.suppressUp = false;
    this.suppressAttack = false;
  }

  /**
   * Adjust one step's input. `canJump`/`canAttack` say whether the buffered
   * press can take effect on this step.
   */
  apply(
    input: Input,
    frame: number,
    canJump: boolean,
    canAttack: boolean,
  ): Input {
    const result = { ...input };
    if (frame <= this.upUntil) {
      if (canJump) {
        result.up = true;
        this.upUntil = -Infinity;
        this.suppressUp = false;
      } else if (this.suppressUp) {
        result.up = false;
      }
    } else if (this.suppressUp) {
      // Expired while still held: keep suppressing until release so the
      // engine does not see a late rising edge.
      if (input.up) result.up = false;
      else this.suppressUp = false;
    }
    if (frame <= this.attackUntil) {
      if (canAttack) {
        result.attack = true;
        this.attackUntil = -Infinity;
        this.suppressAttack = false;
      } else if (this.suppressAttack) {
        result.attack = false;
      }
    } else if (this.suppressAttack) {
      if (input.attack) result.attack = false;
      else this.suppressAttack = false;
    }
    return result;
  }
}
