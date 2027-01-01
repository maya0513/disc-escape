import type { GameEventKind } from "./engine.ts";

/**
 * Synthesised sound for Disc Escape.
 *
 * Everything is generated with WebAudio oscillators and filtered noise; no
 * audio files are loaded. The game only reports events (`playEvent`) and the
 * current scene (`setScene`), so the recipes here can be replaced wholesale
 * later without touching gameplay or rendering code.
 */

export interface SoundSettings {
  /** Master volume, 0..1. */
  volume: number;
  muted: boolean;
}

export const DEFAULT_SOUND_SETTINGS: SoundSettings = { volume: 0.8, muted: false };

export type SoundScene = "menu" | "play" | "reverse" | "win" | "lose" | "off";
export type UiSound = "move" | "confirm" | "back" | "denied" | "pause" | "start";

const SETTINGS_KEY = "disc-escape-sound-v1";

export function loadSoundSettings(storage: Pick<Storage, "getItem"> | null): SoundSettings {
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SOUND_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<SoundSettings>;
    const volume =
      typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
        ? Math.min(1, Math.max(0, parsed.volume))
        : DEFAULT_SOUND_SETTINGS.volume;
    return { volume, muted: parsed.muted === true };
  } catch {
    return { ...DEFAULT_SOUND_SETTINGS };
  }
}

export function saveSoundSettings(
  storage: Pick<Storage, "setItem"> | null,
  settings: SoundSettings,
): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable (private mode, quota); sound still works.
  }
}

interface ToneOptions {
  type?: OscillatorType;
  from: number;
  to?: number;
  duration: number;
  gain: number;
  delay?: number;
  curve?: "exp" | "lin";
}

interface NoiseOptions {
  duration: number;
  gain: number;
  delay?: number;
  filterType?: BiquadFilterType;
  from: number;
  to?: number;
  q?: number;
}

/** Minimum gap between repeats of the same sound, in milliseconds. */
const THROTTLE_MS: Partial<Record<GameEventKind | UiSound, number>> = {
  discBounce: 70,
  land: 90,
  jump: 60,
  throw: 60,
  enemyShoot: 90,
  move: 40,
  aimSpawn: 1200,
};

const MAX_VOICES = 24;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: SoundSettings;
  private scene: SoundScene = "off";
  private ambientNodes: { stop: () => void } | null = null;
  private ambientFilter: BiquadFilterNode | null = null;
  private ambientOscillators: OscillatorNode[] = [];
  private voices = 0;
  private lastPlayed = new Map<string, number>();

  constructor(settings: SoundSettings = DEFAULT_SOUND_SETTINGS) {
    this.settings = { ...settings };
  }

  get volume(): number {
    return this.settings.volume;
  }

  get muted(): boolean {
    return this.settings.muted;
  }

  get currentSettings(): SoundSettings {
    return { ...this.settings };
  }

  /** Create/resume the context. Must be called from a user gesture first. */
  unlock(): void {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 24;
      compressor.ratio.value = 8;
      compressor.connect(this.ctx.destination);
      this.master = this.ctx.createGain();
      this.master.connect(compressor);
      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = 0.9;
      this.sfxBus.connect(this.master);
      this.ambientBus = this.ctx.createGain();
      this.ambientBus.gain.value = 0;
      this.ambientBus.connect(this.master);
      this.applyVolume();
      const length = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      let seed = 22222;
      for (let i = 0; i < length; i++) {
        // Deterministic noise so the buffer is identical on every load.
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        data[i] = seed / 0x40000000 - 1;
      }
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    if (this.scene !== "off" && !this.ambientNodes) this.startAmbient();
  }

  setVolume(volume: number): void {
    this.settings.volume = Math.min(1, Math.max(0, volume));
    if (this.settings.volume > 0) this.settings.muted = false;
    this.applyVolume();
  }

  setMuted(muted: boolean): void {
    this.settings.muted = muted;
    this.applyVolume();
  }

  toggleMuted(): boolean {
    this.setMuted(!this.settings.muted);
    return this.settings.muted;
  }

  private applyVolume(): void {
    if (!this.ctx || !this.master) return;
    const target = this.settings.muted ? 0 : this.settings.volume * this.settings.volume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  /** Ambient bed per scene: a low drone pair through a slow-breathing filter. */
  setScene(scene: SoundScene): void {
    this.scene = scene;
    if (!this.ctx || !this.ambientBus) return;
    if (scene === "off") {
      this.ambientBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
      return;
    }
    if (!this.ambientNodes) this.startAmbient();
    const root = scene === "reverse" ? 49 : scene === "lose" ? 55 : scene === "win" ? 73.42 : 65.41;
    const now = this.ctx.currentTime;
    this.ambientOscillators.forEach((osc, i) => {
      const ratio = [1, 1.5, 2.02, 3.01][i] ?? 1;
      osc.frequency.setTargetAtTime(root * ratio, now, 0.8);
    });
    if (this.ambientFilter) {
      const cutoff = scene === "play" || scene === "reverse" ? 520 : 340;
      this.ambientFilter.frequency.setTargetAtTime(cutoff, now, 0.8);
    }
    const level = scene === "menu" ? 0.05 : scene === "win" ? 0.035 : 0.045;
    this.ambientBus.gain.setTargetAtTime(level, now, 0.6);
  }

  private startAmbient(): void {
    if (!this.ctx || !this.ambientBus || this.ambientNodes) return;
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 380;
    filter.Q.value = 0.7;
    filter.connect(this.ambientBus);
    this.ambientFilter = filter;

    const gains = [0.5, 0.22, 0.16, 0.05];
    const types: OscillatorType[] = ["sine", "triangle", "sine", "sine"];
    const oscillators: OscillatorNode[] = [];
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = types[i] ?? "sine";
      osc.frequency.value = 65.41 * ([1, 1.5, 2.02, 3.01][i] ?? 1);
      const gain = ctx.createGain();
      gain.gain.value = gains[i] ?? 0.1;
      osc.connect(gain);
      gain.connect(filter);
      osc.start();
      oscillators.push(osc);
    }
    // Slow swell so the bed breathes instead of sitting perfectly still.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 130;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    // A very soft high shimmer, band-passed noise.
    let noiseSource: AudioBufferSourceNode | null = null;
    if (this.noiseBuffer) {
      noiseSource = ctx.createBufferSource();
      noiseSource.buffer = this.noiseBuffer;
      noiseSource.loop = true;
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 2400;
      band.Q.value = 9;
      const noiseGain = ctx.createGain();
      noiseGain.gain.value = 0.012;
      noiseSource.connect(band);
      band.connect(noiseGain);
      noiseGain.connect(this.ambientBus);
      noiseSource.start();
    }
    this.ambientOscillators = oscillators;
    this.ambientNodes = {
      stop: () => {
        for (const osc of oscillators) osc.stop();
        lfo.stop();
        noiseSource?.stop();
      },
    };
    if (this.scene !== "off") this.setScene(this.scene);
  }

  dispose(): void {
    this.ambientNodes?.stop();
    this.ambientNodes = null;
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
  }

  private claimVoice(key: string): boolean {
    if (!this.ctx || this.settings.muted) return false;
    const now = performance.now();
    const throttle = THROTTLE_MS[key as GameEventKind] ?? 0;
    if (now - (this.lastPlayed.get(key) ?? -Infinity) < throttle) return false;
    if (this.voices >= MAX_VOICES) return false;
    this.lastPlayed.set(key, now);
    return true;
  }

  private tone(options: ToneOptions): void {
    if (!this.ctx || !this.sfxBus) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + (options.delay ?? 0);
    const osc = ctx.createOscillator();
    osc.type = options.type ?? "sine";
    osc.frequency.setValueAtTime(Math.max(20, options.from), start);
    if (options.to !== undefined) {
      if (options.curve === "lin") {
        osc.frequency.linearRampToValueAtTime(Math.max(20, options.to), start + options.duration);
      } else {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, options.to),
          start + options.duration,
        );
      }
    }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(options.gain, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + options.duration);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    this.voices += 1;
    osc.onended = () => {
      this.voices -= 1;
    };
    osc.start(start);
    osc.stop(start + options.duration + 0.05);
  }

  private noise(options: NoiseOptions): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + (options.delay ?? 0);
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.playbackRate.value = 0.7 + Math.random() * 0.6;
    const filter = ctx.createBiquadFilter();
    filter.type = options.filterType ?? "bandpass";
    filter.frequency.setValueAtTime(options.from, start);
    if (options.to !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(40, options.to),
        start + options.duration,
      );
    }
    filter.Q.value = options.q ?? 1;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(options.gain, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + options.duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    this.voices += 1;
    source.onended = () => {
      this.voices -= 1;
    };
    source.start(start);
    source.stop(start + options.duration + 0.05);
  }

  playUi(kind: UiSound): void {
    if (!this.claimVoice(kind)) return;
    switch (kind) {
      case "move":
        this.tone({ type: "sine", from: 660, to: 880, duration: 0.07, gain: 0.05 });
        break;
      case "confirm":
        this.tone({ type: "triangle", from: 523.25, duration: 0.12, gain: 0.1 });
        this.tone({ type: "triangle", from: 783.99, duration: 0.16, gain: 0.1, delay: 0.06 });
        break;
      case "back":
        this.tone({ type: "triangle", from: 587.33, to: 392, duration: 0.14, gain: 0.08 });
        break;
      case "denied":
        this.tone({ type: "square", from: 160, to: 120, duration: 0.16, gain: 0.045 });
        break;
      case "pause":
        this.tone({ type: "sine", from: 440, duration: 0.1, gain: 0.07 });
        this.tone({ type: "sine", from: 440, duration: 0.1, gain: 0.07, delay: 0.11 });
        break;
      case "start":
        this.tone({ type: "triangle", from: 392, duration: 0.14, gain: 0.1 });
        this.tone({ type: "triangle", from: 523.25, duration: 0.14, gain: 0.1, delay: 0.09 });
        this.tone({ type: "triangle", from: 659.25, duration: 0.22, gain: 0.11, delay: 0.18 });
        break;
    }
  }

  /** One recipe per engine event kind. Quiet for frequent movement sounds. */
  playEvent(kind: GameEventKind): void {
    if (!this.claimVoice(kind)) return;
    switch (kind) {
      case "jump":
        this.tone({ type: "sine", from: 300, to: 620, duration: 0.16, gain: 0.055 });
        break;
      case "doubleJump":
        this.tone({ type: "sine", from: 460, to: 940, duration: 0.18, gain: 0.06 });
        this.noise({ duration: 0.12, gain: 0.02, from: 1800, to: 3200, q: 2 });
        break;
      case "land":
        this.noise({ duration: 0.09, gain: 0.05, from: 420, to: 160, filterType: "lowpass" });
        this.tone({ type: "sine", from: 120, to: 70, duration: 0.09, gain: 0.04 });
        break;
      case "throw":
        this.noise({ duration: 0.22, gain: 0.07, from: 900, to: 3400, q: 3 });
        this.tone({ type: "sawtooth", from: 880, to: 1560, duration: 0.18, gain: 0.018 });
        break;
      case "slash":
        this.noise({ duration: 0.16, gain: 0.11, from: 3800, to: 700, q: 1.4 });
        break;
      case "discBounce":
        this.tone({ type: "triangle", from: 1180, to: 900, duration: 0.09, gain: 0.055 });
        this.noise({ duration: 0.05, gain: 0.03, from: 2600, q: 4 });
        break;
      case "discReturn":
        this.noise({ duration: 0.2, gain: 0.035, from: 3000, to: 1200, q: 3 });
        break;
      case "discCatch":
        this.tone({ type: "triangle", from: 740, to: 990, duration: 0.1, gain: 0.06 });
        break;
      case "enemyDie":
        this.noise({ duration: 0.45, gain: 0.16, from: 1600, to: 120, filterType: "lowpass" });
        this.tone({ type: "sawtooth", from: 320, to: 45, duration: 0.42, gain: 0.09 });
        this.tone({ type: "square", from: 1240, to: 310, duration: 0.2, gain: 0.035 });
        break;
      case "enemyShoot":
        this.noise({ duration: 0.18, gain: 0.045, from: 700, to: 2200, q: 3 });
        this.tone({ type: "sawtooth", from: 620, to: 980, duration: 0.14, gain: 0.014 });
        break;
      case "enemySlash":
        this.noise({ duration: 0.15, gain: 0.08, from: 2600, to: 500, q: 1.6 });
        break;
      case "switchActivate":
        this.tone({ type: "square", from: 988, duration: 0.09, gain: 0.045 });
        this.tone({ type: "square", from: 1319, duration: 0.14, gain: 0.045, delay: 0.08 });
        this.noise({ duration: 0.06, gain: 0.05, from: 2000, q: 2 });
        break;
      case "doorCamera":
        this.tone({ type: "sine", from: 196, to: 294, duration: 0.4, gain: 0.05 });
        break;
      case "doorOpening":
        this.noise({ duration: 0.55, gain: 0.06, from: 300, to: 900, filterType: "lowpass" });
        this.tone({ type: "triangle", from: 98, to: 147, duration: 0.55, gain: 0.07 });
        break;
      case "doorOpen":
        this.tone({ type: "triangle", from: 392, duration: 0.16, gain: 0.06 });
        this.tone({ type: "triangle", from: 587.33, duration: 0.2, gain: 0.06, delay: 0.09 });
        break;
      case "glassBreak":
        this.noise({ duration: 0.35, gain: 0.13, from: 5200, to: 1800, filterType: "highpass" });
        for (let i = 0; i < 4; i++) {
          this.tone({
            type: "triangle",
            from: 2100 + i * 530,
            to: 1500 + i * 380,
            duration: 0.16,
            gain: 0.03,
            delay: i * 0.035,
          });
        }
        break;
      case "bonusAim":
        [880, 1108.7, 1318.5, 1760].forEach((freq, i) => {
          this.tone({ type: "sine", from: freq, duration: 0.22, gain: 0.07, delay: i * 0.07 });
        });
        break;
      case "bonusShield":
        [659.25, 880, 987.77].forEach((freq, i) => {
          this.tone({ type: "triangle", from: freq, duration: 0.26, gain: 0.08, delay: i * 0.08 });
        });
        this.noise({ duration: 0.3, gain: 0.025, from: 1400, to: 2800, q: 2 });
        break;
      case "shieldBlock":
        this.tone({ type: "triangle", from: 1568, to: 1046, duration: 0.22, gain: 0.09 });
        this.noise({ duration: 0.12, gain: 0.05, from: 3000, q: 3 });
        break;
      case "playerHurt":
        this.tone({ type: "sawtooth", from: 440, to: 110, duration: 0.4, gain: 0.11 });
        this.noise({ duration: 0.25, gain: 0.08, from: 900, to: 200, filterType: "lowpass" });
        break;
      case "playerDie":
        this.tone({ type: "sawtooth", from: 392, to: 49, duration: 1.1, gain: 0.1 });
        this.noise({ duration: 0.8, gain: 0.07, from: 1200, to: 90, filterType: "lowpass" });
        break;
      case "goal":
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          this.tone({ type: "triangle", from: freq, duration: 0.34, gain: 0.1, delay: i * 0.11 });
        });
        this.tone({ type: "sine", from: 1568, duration: 0.5, gain: 0.05, delay: 0.44 });
        break;
      case "aimSpawn":
        this.tone({ type: "sine", from: 1174.7, to: 1568, duration: 0.14, gain: 0.035 });
        break;
    }
  }
}
