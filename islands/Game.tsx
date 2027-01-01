import { defineIsland } from "@kamski-js/frontend";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  loadSoundSettings,
  saveSoundSettings,
  SoundEngine,
  type SoundSettings,
} from "../lib/audio.ts";
import {
  createGame,
  resetGame,
  stepGame,
  type GameState,
} from "../lib/engine.ts";
import {
  actionReadiness,
  bufferedPressFor,
  InputState,
  isGameCode,
  PressBuffer,
  type InputKey,
} from "../lib/input.ts";
import { loadLevel } from "../lib/levels.ts";
import {
  drawBackdrop,
  drawGame,
  Particles,
  takeSnapshot,
  type PositionSnapshot,
} from "../lib/render.ts";
import {
  applyWin,
  canPlay,
  isReverseUnlocked,
  markPlayed,
  starsFor,
  type SaveData,
  initialSave,
} from "../lib/rules.ts";
import { loadSave, persistSave } from "../lib/save.ts";
import type { LevelData } from "../lib/types.ts";
import { VIEW_H, VIEW_W } from "../lib/camera.ts";

type Screen = "title" | "select" | "help" | "playing" | "paused" | "win" | "lose";

interface Result {
  internalLevel: number;
  throws: number;
  stars: number;
  perfect: boolean;
  newBest: boolean;
  firstClear: boolean;
}

const STEP_MS = 1000 / 30;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function levelLabel(internalLevel: number): string {
  return internalLevel > 15 ? `裏 ${internalLevel - 15}` : `LEVEL ${internalLevel}`;
}

/*
 * Level select is an evacuation-route diagram, not a table: the fifteen
 * stages are places along one route line that climbs, doubles back, and
 * ends at the exit gate. Coordinates are percentages of the route plate.
 * The reverse tab mirrors the whole plate, like the stages themselves.
 */
const ROUTE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [6, 80],
  [16.5, 64],
  [26, 77],
  [36.5, 59],
  [46, 72],
  [56.5, 54],
  [66, 67],
  [76.5, 49],
  [86, 62],
  [92, 40],
  [83, 24],
  [70, 15],
  [57, 27],
  [44, 16],
  [30, 25],
];
const ROUTE_EXIT: readonly [number, number] = [12, 14];

/** One route segment, bent at a right angle halfway like a drawn route. */
function routeSegment(
  from: readonly [number, number],
  to: readonly [number, number],
  reverse: boolean,
): string {
  const x1 = reverse ? 100 - from[0] : from[0];
  const x2 = reverse ? 100 - to[0] : to[0];
  const midX = (x1 + x2) / 2;
  return `M ${x1} ${from[1]} L ${midX} ${from[1]} L ${midX} ${to[1]} L ${x2} ${to[1]}`;
}

function Game() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [screen, setScreen] = useState<Screen>("title");
  const [save, setSave] = useState<SaveData>(() => initialSave());
  const [settings, setSettings] = useState<SoundSettings>({ volume: 0.8, muted: false });
  const [reverseTab, setReverseTab] = useState(false);
  const [selected, setSelected] = useState(1);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");

  const screenRef = useRef<Screen>("title");
  const saveRef = useRef<SaveData>(save);
  const settingsRef = useRef<SoundSettings>(settings);
  const helpReturnRef = useRef<Screen>("title");
  const gameRef = useRef<GameState | null>(null);
  const baseDataRef = useRef<LevelData | null>(null);
  const prevSnapshotRef = useRef<PositionSnapshot | null>(null);
  const particlesRef = useRef(new Particles());
  // Presentation-only movement tracking for slide and footstep sounds.
  const prevModeRef = useRef<string | null>(null);
  const slideSoundRef = useRef(0);
  const stepSoundRef = useRef(0);
  const soundRef = useRef<SoundEngine | null>(null);
  const inputRef = useRef(new InputState());
  const bufferRef = useRef(new PressBuffer());
  const carryRef = useRef({ aim: false, shield: false });
  const endStepsRef = useRef(0);
  const endRecordedRef = useRef(false);
  const loadTokenRef = useRef(0);
  const scaleRef = useRef(1);
  const reverseTabRef = useRef(false);
  const continueTargetRef = useRef<() => number | null>(() => null);
  const toggleFullscreenRef = useRef<() => void>(() => {});
  const startLevelRef = useRef<
    (level: number, carry: { aim: boolean; shield: boolean }) => Promise<void>
  >(async () => {});

  const goScreen = (next: Screen) => {
    screenRef.current = next;
    setScreen(next);
  };

  const updateSave = (next: SaveData) => {
    saveRef.current = next;
    setSave(next);
    persistSave(storage(), next);
  };

  const updateSettings = (next: SoundSettings) => {
    settingsRef.current = next;
    setSettings(next);
    saveSoundSettings(storage(), next);
  };

  const sound = (): SoundEngine => {
    if (!soundRef.current) {
      soundRef.current = new SoundEngine(settingsRef.current);
    }
    return soundRef.current;
  };

  const unlockAudio = () => {
    const engine = sound();
    engine.unlock();
    const current = screenRef.current;
    if (current === "playing") {
      engine.setScene(gameRef.current?.reverse ? "reverse" : "play");
    } else if (current === "win") engine.setScene("win");
    else if (current === "lose") engine.setScene("lose");
    else engine.setScene("menu");
  };

  // Load persisted save/settings once on the client.
  useEffect(() => {
    const loadedSave = loadSave(storage());
    saveRef.current = loadedSave;
    setSave(loadedSave);
    const loadedSettings = loadSoundSettings(storage());
    settingsRef.current = loadedSettings;
    setSettings(loadedSettings);
    if (soundRef.current) {
      soundRef.current.setVolume(loadedSettings.volume);
      soundRef.current.setMuted(loadedSettings.muted);
    }
    const firstOpen = loadedSave.entries.findIndex((e) => e.state === "unlock");
    if (firstOpen >= 0) setSelected(firstOpen + 1);
  }, []);

  const startLevel = async (
    internalLevel: number,
    carry: { aim: boolean; shield: boolean },
  ) => {
    if (!canPlay(saveRef.current, internalLevel)) {
      sound().playUi("denied");
      setNotice(
        internalLevel > 15 && !isReverseUnlocked(saveRef.current)
          ? "裏モードは通常15面をクリアすると開きます。"
          : "この面はまだ開いていません。前の面をクリアしてください。",
      );
      return;
    }
    const token = ++loadTokenRef.current;
    setLoading(true);
    try {
      const baseLevel = internalLevel > 15 ? internalLevel - 15 : internalLevel;
      const data = await loadLevel(baseLevel);
      if (token !== loadTokenRef.current) return;
      baseDataRef.current = data;
      gameRef.current = createGame(data, internalLevel, {
        carryAim: carry.aim,
        carryShield: carry.shield,
      });
      prevSnapshotRef.current = null;
      particlesRef.current.clear();
      prevModeRef.current = null;
      inputRef.current.clear();
      bufferRef.current.clear();
      endStepsRef.current = 0;
      endRecordedRef.current = false;
      setResult(null);
      setSelected(internalLevel);
      setReverseTab(internalLevel > 15);
      updateSave(markPlayed(saveRef.current, internalLevel));
      goScreen("playing");
      const engine = sound();
      engine.unlock();
      engine.setScene(internalLevel > 15 ? "reverse" : "play");
      engine.playUi("start");
      (document.activeElement as HTMLElement | null)?.blur?.();
    } finally {
      if (token === loadTokenRef.current) setLoading(false);
    }
  };

  const restartLevel = () => {
    const game = gameRef.current;
    const data = baseDataRef.current;
    if (!game || !data) return;
    gameRef.current = resetGame(game, data);
    prevSnapshotRef.current = null;
    particlesRef.current.clear();
    prevModeRef.current = null;
    inputRef.current.clear();
    bufferRef.current.clear();
    endStepsRef.current = 0;
    endRecordedRef.current = false;
    setResult(null);
    goScreen("playing");
    const engine = sound();
    engine.unlock();
    engine.setScene(game.reverse ? "reverse" : "play");
    engine.playUi("confirm");
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  const goSelect = () => {
    const game = gameRef.current;
    if (game) {
      setSelected(game.internalLevel);
      setReverseTab(game.internalLevel > 15);
    }
    setNotice("");
    goScreen("select");
    sound().setScene("menu");
  };

  const goTitle = () => {
    goScreen("title");
    sound().setScene("menu");
  };

  const openHelp = (from: Screen) => {
    helpReturnRef.current = from;
    goScreen("help");
    sound().playUi("confirm");
  };

  const closeHelp = () => {
    goScreen(helpReturnRef.current);
    sound().playUi("back");
  };

  const pauseGame = () => {
    if (screenRef.current !== "playing") return;
    inputRef.current.clear();
    bufferRef.current.clear();
    goScreen("paused");
    sound().playUi("pause");
    sound().setScene("menu");
  };

  const resumeGame = () => {
    goScreen("playing");
    const engine = sound();
    engine.unlock();
    engine.setScene(gameRef.current?.reverse ? "reverse" : "play");
    engine.playUi("confirm");
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  // Route a fresh press through the press buffer when it cannot take
  // effect yet (see lib/input.ts); a press that acts at once cancels any
  // older buffered press of the same kind so it cannot suppress this one.
  const notePress = (key: InputKey) => {
    const game = gameRef.current;
    if (!game || game.status !== "playing") return;
    const kind = bufferedPressFor(key, game.player, game.meca !== null);
    if (kind) {
      bufferRef.current.press(kind, game.frame);
      inputRef.current.clearPulse(key);
    } else if (key === "up") {
      bufferRef.current.cancel("jump");
    } else if (key === "attack") {
      bufferRef.current.cancel("attack");
    }
  };

  const toggleMute = () => {
    const engine = sound();
    engine.unlock();
    const muted = engine.toggleMuted();
    updateSettings({ volume: engine.volume, muted });
  };

  const toggleFullscreen = () => {
    unlockAudio();
    // Otherwise the clicked button keeps focus and the fullscreen toolbar,
    // which reveals itself on focus-within, would never slide away.
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      // Fullscreen the whole shell so menus and the toolbar come along;
      // the stage letterboxes inside it at the game's 3:2 aspect.
      void shellRef.current?.requestFullscreen().catch(() => {});
    }
  };

  const changeVolume = (volume: number) => {
    const engine = sound();
    engine.unlock();
    engine.setVolume(volume);
    updateSettings({ volume: engine.volume, muted: engine.muted });
  };

  const continueTarget = (): number | null => {
    const entries = save.entries;
    for (let i = 0; i < 15; i++) {
      const entry = entries[i];
      if (entry && entry.state === "unlock") return i + 1;
    }
    if (isReverseUnlocked(save)) {
      for (let i = 15; i < 30; i++) {
        const entry = entries[i];
        if (entry && entry.state === "unlock") return i + 1;
      }
    }
    return null;
  };

  // ------------------------------------------------------------ game loop
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let accumulator = 0;

    const showEnd = () => {
      const game = gameRef.current;
      if (!game) return;
      if (game.status === "won") {
        goScreen("win");
        sound().setScene("win");
      } else if (game.status === "lost") {
        goScreen("lose");
        sound().setScene("lose");
      }
    };

    const stepOnce = () => {
      const game = gameRef.current;
      if (!game) return;
      prevSnapshotRef.current = takeSnapshot(game);
      const sampled = inputRef.current.sample();
      const frozen = game.meca !== null;
      const input = bufferRef.current.apply(
        sampled,
        game.frame,
        actionReadiness(game.player, frozen),
        frozen,
        game.prevInput,
      );
      const events = stepGame(game, input);
      for (const event of events) {
        // The aim-preview disc bounces silently; it is not a real throw.
        if (event.discKind !== "aim") {
          sound().playEvent(event.kind);
          particlesRef.current.spawnForEvent(event, game);
        }
        if (event.kind === "goal" && !endRecordedRef.current) {
          endRecordedRef.current = true;
          carryRef.current = { aim: game.player.hasAim, shield: game.player.hasShield };
          const before = saveRef.current.entries[game.internalLevel - 1];
          const stars = starsFor(game.throws, game.perfectLimit);
          setResult({
            internalLevel: game.internalLevel,
            throws: game.throws,
            stars,
            perfect: game.throws <= game.perfectLimit,
            newBest: (before?.stars ?? 0) < stars,
            firstClear: before?.state !== "win",
          });
          updateSave(applyWin(saveRef.current, game.internalLevel, game.throws));
          // The ambient bed opens up while the fog lifts, before the
          // result screen arrives.
          sound().setScene("win");
        }
        if (event.kind === "playerDie") {
          endRecordedRef.current = true;
          sound().setScene("lose");
        }
      }
      // Slide and footstep sounds have no engine event; watch the mode.
      if (game.status === "playing") {
        const mode = game.player.mode;
        if (mode === "slide" && prevModeRef.current !== "slide") {
          sound().playAction("slide");
          slideSoundRef.current = 0;
        } else if (mode === "slide") {
          slideSoundRef.current += 1;
          if (slideSoundRef.current % 16 === 0) sound().playAction("slideLoop");
        }
        if (mode === "run" && game.player.grounded && Math.abs(game.player.vx) > 8) {
          stepSoundRef.current += 1;
          if (stepSoundRef.current % 9 === 0) sound().playAction("step");
        } else {
          stepSoundRef.current = 0;
        }
        prevModeRef.current = mode;
      }
      particlesRef.current.emitForState(game);
      if (game.status !== "playing" && screenRef.current === "playing") {
        endStepsRef.current += 1;
        const delay = game.status === "won" ? 52 : 46;
        if (endStepsRef.current >= delay) showEnd();
      }
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const delta = Math.min(now - last, 250);
      last = now;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const current = screenRef.current;
      const game = gameRef.current;
      const inGame =
        game !== null &&
        (current === "playing" || current === "paused" || current === "win" || current === "lose" ||
          (current === "help" && helpReturnRef.current === "paused"));

      if (current === "playing" && game) {
        accumulator += delta;
        let steps = 0;
        while (accumulator >= STEP_MS && steps < 5) {
          stepOnce();
          accumulator -= STEP_MS;
          steps += 1;
        }
        // Drop leftover time instead of spiralling after a long stall.
        if (steps >= 5 && accumulator >= STEP_MS) accumulator = 0;
        particlesRef.current.update(delta / STEP_MS);
      } else {
        accumulator = 0;
        if (current === "win" || current === "lose") {
          particlesRef.current.update(delta / STEP_MS);
        }
      }

      ctx.setTransform(scaleRef.current, 0, 0, scaleRef.current, 0, 0);
      if (inGame && game) {
        drawGame(ctx, game, {
          alpha: current === "playing" ? accumulator / STEP_MS : 1,
          prev: current === "playing" ? prevSnapshotRef.current : null,
          particles: particlesRef.current,
          hud: { muted: settingsRef.current.muted, volume: settingsRef.current.volume },
          timeMs: now,
        });
      } else {
        drawBackdrop(ctx, now, reverseTabRef.current);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // The loop reads everything through refs; it is installed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    reverseTabRef.current = reverseTab;
  }, [reverseTab]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Canvas backing store follows the displayed size and device pixel ratio.
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const resize = () => {
      const rect = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const width = Math.max(1, Math.min(3200, Math.round(rect.width * dpr)));
      const height = Math.round((width * VIEW_H) / VIEW_W);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      scaleRef.current = width / VIEW_W;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    window.addEventListener("resize", resize);
    document.addEventListener("fullscreenchange", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      document.removeEventListener("fullscreenchange", resize);
    };
  }, []);

  // Focus the primary control whenever a menu screen opens.
  useEffect(() => {
    if (screen === "playing") return;
    const timer = window.setTimeout(() => {
      const target = stageRef.current?.querySelector<HTMLElement>("[data-autofocus]");
      target?.focus({ preventScroll: true });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [screen]);

  // -------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      unlockAudio();
      const current = screenRef.current;
      const target = event.target as HTMLElement | null;
      const onControl =
        target !== null &&
        (target.tagName === "BUTTON" || target.tagName === "INPUT" || target.tagName === "SELECT");

      if (event.code === "KeyM" && !event.repeat) {
        event.preventDefault();
        toggleMute();
        return;
      }

      if (event.code === "KeyF" && !event.repeat) {
        event.preventDefault();
        toggleFullscreenRef.current();
        return;
      }

      if (current === "playing") {
        if (event.code === "Escape" || event.code === "KeyP") {
          event.preventDefault();
          if (!event.repeat) pauseGame();
          return;
        }
        if (event.code === "KeyR" && !event.repeat) {
          event.preventDefault();
          restartLevel();
          return;
        }
        const game = gameRef.current;
        if (game && game.status !== "playing" && (event.code === "Enter" || event.code === "Space")) {
          event.preventDefault();
          goScreen(game.status === "won" ? "win" : "lose");
          return;
        }
        if (isGameCode(event.code)) {
          event.preventDefault();
          const key = inputRef.current.press(event.code, event.repeat);
          if (key) notePress(key);
        }
        return;
      }

      if (current === "paused") {
        if (event.code === "Escape" || event.code === "KeyP") {
          event.preventDefault();
          if (!event.repeat) resumeGame();
        } else if (event.code === "KeyR" && !event.repeat) {
          event.preventDefault();
          restartLevel();
        }
        return;
      }

      if (current === "help") {
        if (event.code === "Escape") {
          event.preventDefault();
          closeHelp();
        }
        return;
      }

      if (current === "select") {
        if (event.code === "Escape") {
          event.preventDefault();
          goTitle();
          sound().playUi("back");
        }
        return;
      }

      if (current === "win" || current === "lose") {
        if (event.code === "KeyR" && !event.repeat) {
          event.preventDefault();
          restartLevel();
        } else if (event.code === "Escape") {
          event.preventDefault();
          goSelect();
        }
        return;
      }

      if (current === "title" && !onControl && (event.code === "Enter" || event.code === "Space")) {
        event.preventDefault();
        const targetLevel = continueTargetRef.current();
        if (targetLevel !== null) void startLevelRef.current(targetLevel, { aim: false, shield: false });
        else goScreen("select");
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      inputRef.current.release(event.code);
    };
    const onBlur = () => {
      inputRef.current.clear();
      bufferRef.current.clear();
      if (screenRef.current === "playing" && gameRef.current?.status === "playing") {
        pauseGame();
      }
    };
    const onVisibility = () => {
      if (document.hidden) onBlur();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // Handlers read current state through refs and stable helpers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  continueTargetRef.current = continueTarget;
  startLevelRef.current = startLevel;
  toggleFullscreenRef.current = toggleFullscreen;

  // ------------------------------------------------------------------ UI
  const reverseUnlocked = isReverseUnlocked(save);
  const totalStars = save.entries.reduce((sum, e) => sum + e.stars, 0);
  const cleared = save.entries.filter((e) => e.state === "win").length;
  const target = continueTarget();
  const fresh = cleared === 0 && !save.entries.some((e) => e.played);

  const selectTab = (reverse: boolean) => {
    unlockAudio();
    if (reverse && !reverseUnlocked) {
      sound().playUi("denied");
      setNotice("裏モードは通常15面をクリアすると開きます。");
      return;
    }
    setReverseTab(reverse);
    setNotice("");
    sound().playUi("move");
    const first = reverse ? 16 : 1;
    const keep = reverse ? selected > 15 : selected <= 15;
    const nextSelected = keep ? selected : first;
    setSelected(nextSelected);
    window.setTimeout(() => {
      document.getElementById(`level-btn-${nextSelected}`)?.focus({ preventScroll: true });
    }, 30);
  };

  const onRouteKeyDown = (event: KeyboardEvent) => {
    const base = reverseTab ? 16 : 1;
    const index = selected - base;
    let nextIndex: number | null = null;
    // Arrow keys walk the route: forward toward the exit, back toward start.
    if (
      event.code === "ArrowRight" ||
      event.code === "ArrowDown" ||
      event.code === "KeyD" ||
      event.code === "KeyS"
    )
      nextIndex = index + 1;
    else if (
      event.code === "ArrowLeft" ||
      event.code === "ArrowUp" ||
      event.code === "KeyA" ||
      event.code === "KeyW"
    )
      nextIndex = index - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(14, nextIndex));
    const next = base + clamped;
    setSelected(next);
    sound().playUi("move");
    document.getElementById(`level-btn-${next}`)?.focus({ preventScroll: true });
  };

  const clickLevel = (internalLevel: number) => {
    unlockAudio();
    setSelected(internalLevel);
    if (!canPlay(save, internalLevel)) {
      sound().playUi("denied");
      setNotice(
        internalLevel > 15 && !reverseUnlocked
          ? "裏モードは通常15面をクリアすると開きます。"
          : "この面はまだ開いていません。前の面をクリアしてください。",
      );
      return;
    }
    void startLevel(internalLevel, { aim: false, shield: false });
  };

  const nextLevel =
    result && result.internalLevel < 30 ? result.internalLevel + 1 : null;
  const nextPlayable = nextLevel !== null && canPlay(save, nextLevel);

  return (
    <div class="game-shell" ref={shellRef} onPointerDown={unlockAudio}>
      <div class="stage-wrap">
      <div class="stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          width={VIEW_W}
          height={VIEW_H}
          aria-label="Disc Escape ゲーム画面"
          onPointerDown={(event) => {
            if (screenRef.current !== "playing") return;
            event.preventDefault();
            const key = inputRef.current.press("PointerAttack", false);
            if (key) notePress(key);
            window.setTimeout(() => inputRef.current.release("PointerAttack"), 90);
          }}
        />

        {loading && (
          <div class="overlay overlay-center">
            <p class="loading">読み込み中…</p>
          </div>
        )}

        {screen === "title" && (
          <div class="overlay overlay-title">
            <h2 class="game-title">
              DISC
              <span>ESCAPE</span>
            </h2>
            <p class="title-lead">
              円盤を投げ、跳ね返し、敵と仕掛けをくぐり抜けて
              <br />
              出口の門へたどり着こう。全15面と、鏡像の裏15面。
            </p>
            <div class="menu-buttons">
              <button
                type="button"
                class="btn btn-primary"
                data-autofocus
                onClick={() => {
                  unlockAudio();
                  if (target !== null) void startLevel(target, { aim: false, shield: false });
                  else goScreen("select");
                }}
              >
                {fresh
                  ? "はじめる"
                  : target !== null
                    ? `つづきから（${levelLabel(target)}）`
                    : "面を選ぶ"}
              </button>
              <button type="button" class="btn" onClick={() => { unlockAudio(); goSelect(); sound().playUi("confirm"); }}>
                面選択
              </button>
              <button type="button" class="btn" onClick={() => openHelp("title")}>
                あそびかた
              </button>
            </div>
            <p class="title-meta">
              {cleared > 0
                ? `クリア ${cleared} / 30 面${reverseUnlocked ? "　裏モード解放済み" : ""}`
                : "矢印キー / WASD で移動、スペースで円盤を投げる"}
            </p>
          </div>
        )}

        {screen === "select" && (
          <div class={reverseTab ? "overlay overlay-select overlay-select-reverse" : "overlay overlay-select"}>
            <div class="select-head">
              <h2>面選択</h2>
              <div class="tabs" role="tablist" aria-label="通常と裏の切替">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!reverseTab}
                  class={!reverseTab ? "tab tab-active" : "tab"}
                  onClick={() => selectTab(false)}
                >
                  通常
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={reverseTab}
                  aria-disabled={!reverseUnlocked}
                  class={reverseTab ? "tab tab-active tab-reverse" : "tab tab-reverse"}
                  onClick={() => selectTab(true)}
                >
                  裏{reverseUnlocked ? "" : "（未解放）"}
                </button>
              </div>
            </div>
            {!reverseUnlocked && (
              <p class="select-note">裏モードは通常15面をクリアすると開きます。</p>
            )}
            <div
              class={reverseTab ? "route-plate route-reverse" : "route-plate"}
              onKeyDown={onRouteKeyDown}
            >
              <svg
                class="route-lines"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {ROUTE_POINTS.map((point, i) => {
                  const internal = (reverseTab ? 16 : 1) + i;
                  const entry = save.entries[internal - 1];
                  const next = ROUTE_POINTS[i + 1] ?? ROUTE_EXIT;
                  const state =
                    entry?.state === "win"
                      ? "route-done"
                      : entry && entry.state !== "lock"
                        ? "route-open"
                        : "route-locked";
                  return (
                    <path
                      key={internal}
                      class={`route-segment ${state}`}
                      d={routeSegment(point, next, reverseTab)}
                      vector-effect="non-scaling-stroke"
                    />
                  );
                })}
              </svg>
              <span
                class="route-exit"
                style={{
                  left: `${reverseTab ? 100 - ROUTE_EXIT[0] : ROUTE_EXIT[0]}%`,
                  top: `${ROUTE_EXIT[1]}%`,
                }}
                aria-hidden="true"
              >
                出口 EXIT
              </span>
              <span
                class="route-start"
                style={{
                  left: `${reverseTab ? 100 - ROUTE_POINTS[0]![0] : ROUTE_POINTS[0]![0]}%`,
                  top: `${ROUTE_POINTS[0]![1]}%`,
                }}
                aria-hidden="true"
              >
                現在地
              </span>
              {Array.from({ length: 15 }, (_, i) => {
                const internal = (reverseTab ? 16 : 1) + i;
                const entry = save.entries[internal - 1];
                const locked = !entry || entry.state === "lock";
                const won = entry?.state === "win";
                const point = ROUTE_POINTS[i]!;
                return (
                  <button
                    key={internal}
                    id={`level-btn-${internal}`}
                    type="button"
                    data-autofocus={selected === internal ? true : undefined}
                    aria-disabled={locked}
                    aria-label={`${levelLabel(internal)}${locked ? "、未解放" : won ? `、クリア済み、星${entry.stars}` : "、挑戦可能"}`}
                    class={[
                      "level-btn",
                      locked ? "level-locked" : "",
                      won ? "level-won" : "",
                      selected === internal ? "level-selected" : "",
                      reverseTab ? "level-reverse" : "",
                    ].join(" ")}
                    style={{
                      left: `${reverseTab ? 100 - point[0] : point[0]}%`,
                      top: `${point[1]}%`,
                      "--tilt": `${((i * 37) % 5) - 2}deg`,
                    }}
                    onFocus={() => setSelected(internal)}
                    onMouseEnter={() => setSelected(internal)}
                    onClick={() => clickLevel(internal)}
                  >
                    <span class="level-number">{i + 1}</span>
                    <span class="level-stars" aria-hidden="true">
                      {[0, 1, 2].map((s) => (
                        <span key={s} class={entry && s < entry.stars ? "star-on" : "star-off"}>
                          ★
                        </span>
                      ))}
                    </span>
                    <span class="level-state">
                      {locked
                        ? "未解放"
                        : won
                          ? "クリア"
                          : entry?.played
                            ? "挑戦中"
                            : "NEW"}
                    </span>
                  </button>
                );
              })}
            </div>
            <div class="select-foot">
              <button type="button" class="btn btn-small" onClick={() => { goTitle(); sound().playUi("back"); }}>
                ← タイトルへ
              </button>
              <p class="notice" role="status">
                {notice ||
                  (() => {
                    const entry = save.entries[selected - 1];
                    const state =
                      !entry || entry.state === "lock"
                        ? "未解放"
                        : entry.state === "win"
                          ? "クリア済み"
                          : entry.played
                            ? "挑戦中"
                            : "NEW";
                    return `${levelLabel(selected)}　${state}　矢印キーで経路をたどり、Enter で開始`;
                  })()}
              </p>
              <span class="select-total" aria-label={`星の記録 ${totalStars}`}>★ {totalStars}</span>
            </div>
          </div>
        )}

        {screen === "help" && (
          <div class="overlay overlay-help">
            <div class="panel panel-help">
              <h2>あそびかた</h2>
              <div class="help-columns">
                <section>
                  <h3>操作</h3>
                  <ul class="key-list">
                    <li><kbd>←</kbd><kbd>→</kbd> / <kbd>A</kbd><kbd>D</kbd> 移動</li>
                    <li><kbd>↑</kbd> / <kbd>W</kbd> ジャンプ（空中でもう一度で二段ジャンプ）</li>
                    <li><kbd>↓</kbd> / <kbd>S</kbd> しゃがむ／走行中はスライド</li>
                    <li><kbd>Space</kbd> 円盤を投げる。敵やスイッチの近くでは近接攻撃</li>
                    <li>しゃがみ・スライド中に <kbd>Space</kbd> で斜め上へ投げる</li>
                    <li><kbd>R</kbd> やり直し　<kbd>Esc</kbd>/<kbd>P</kbd> ポーズ　<kbd>M</kbd> 消音</li>
                    <li><kbd>F</kbd> 全画面表示の切り替え（下のボタンでも切り替えられます）</li>
                  </ul>
                </section>
                <section>
                  <h3>目的と星</h3>
                  <p>
                    緑の出口の門に触れればクリアです。星は少ない投擲で
                    抜けたときの記録として残るだけなので、好きに投げて、
                    かっこよく抜けてください。近接攻撃は投擲に数えません。
                  </p>
                  <p>
                    山吹色のスイッチを円盤か近接で叩くと、対応するドアが開きます。作動したスイッチは緑になります。
                    ひびの入ったガラスは円盤で割れます。
                  </p>
                </section>
                <section>
                  <h3>敵とボーナス</h3>
                  <p>
                    敵は予告のあと円盤を投げるか、近づくと斬りかかります。
                    山吹色の「!」は投擲、朱色の「!」は近接の合図です。
                    しゃがむ・スライドで敵の円盤をかわせます。
                  </p>
                  <p>
                    群青の照準ボーナスを取ると、次に投げる円盤の軌跡が見えます。
                    緑のシールドは一度だけ被弾を防ぎます。
                  </p>
                </section>
                <section>
                  <h3>裏モード</h3>
                  <p>
                    通常15面をすべてクリアすると、左右が鏡像になった裏15面が開きます。
                    主人公は白い姿になり、ヒント表示は消えます。
                  </p>
                </section>
              </div>
              <button type="button" class="btn btn-primary" data-autofocus onClick={closeHelp}>
                もどる
              </button>
            </div>
          </div>
        )}

        {screen === "paused" && (
          <div class="overlay overlay-center">
            <div class="panel">
              <h2>ポーズ</h2>
              <p class="panel-sub">
                {gameRef.current ? levelLabel(gameRef.current.internalLevel) : ""}
              </p>
              <div class="menu-buttons">
                <button type="button" class="btn btn-primary" data-autofocus onClick={resumeGame}>
                  つづける
                </button>
                <button type="button" class="btn" onClick={restartLevel}>
                  やり直す（R）
                </button>
                <button type="button" class="btn" onClick={() => openHelp("paused")}>
                  あそびかた
                </button>
                <button type="button" class="btn" onClick={goSelect}>
                  面選択へ
                </button>
              </div>
              <label class="volume-row">
                音量
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={Math.round(settings.volume * 100)}
                  onInput={(event) =>
                    changeVolume(Number((event.target as HTMLInputElement).value) / 100)
                  }
                />
                <button type="button" class="btn btn-small" onClick={toggleMute}>
                  {settings.muted ? "消音中（M）" : "消音（M）"}
                </button>
              </label>
            </div>
          </div>
        )}

        {screen === "win" && result && (
          <div class="overlay overlay-center">
            <div class="panel panel-result">
              <p class="result-kicker">{levelLabel(result.internalLevel)}</p>
              <h2 class="result-title">出口にたどり着いた</h2>
              <div class="result-stars" aria-label={`星${result.stars}つ`}>
                {[0, 1, 2].map((s) => (
                  <span
                    key={s}
                    class={s < result.stars ? "result-star star-on" : "result-star star-off"}
                    style={{ animationDelay: `${s * 0.18}s` }}
                  >
                    ★
                  </span>
                ))}
              </div>
              {result.perfect && <p class="perfect-note">少ない投擲で抜けた</p>}
              {result.firstClear && result.internalLevel === 15 && (
                <p class="unlock-banner">裏モードが開きました</p>
              )}
              {result.internalLevel === 30 && (
                <p class="unlock-banner">裏15面も制覇しました</p>
              )}
              <p class="result-note">
                投擲 {result.throws} 回
                {result.newBest ? "　星の記録を更新" : result.firstClear ? "　初クリア" : ""}
              </p>
              <div class="menu-buttons menu-buttons-row">
                {nextPlayable && nextLevel !== null ? (
                  <button
                    type="button"
                    class="btn btn-primary"
                    data-autofocus
                    onClick={() => void startLevel(nextLevel, carryRef.current)}
                  >
                    次へ（{levelLabel(nextLevel)}）
                  </button>
                ) : (
                  <button type="button" class="btn btn-primary" data-autofocus onClick={goSelect}>
                    面選択へ
                  </button>
                )}
                <button type="button" class="btn" onClick={restartLevel}>
                  もう一度（R）
                </button>
                {nextPlayable && (
                  <button type="button" class="btn" onClick={goSelect}>
                    面選択
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {screen === "lose" && (
          <div class="overlay overlay-center">
            <div class="panel panel-result">
              <p class="result-kicker result-kicker-lose">
                {gameRef.current ? levelLabel(gameRef.current.internalLevel) : ""}
              </p>
              <h2 class="lose-title">倒れてしまった</h2>
              <p class="panel-sub">
                予告の合図を見て、しゃがみやスライドでかわそう。
              </p>
              <div class="menu-buttons menu-buttons-row">
                <button type="button" class="btn btn-primary" data-autofocus onClick={restartLevel}>
                  もう一度（R）
                </button>
                <button type="button" class="btn" onClick={goSelect}>
                  面選択へ
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      </div>

      <div class="toolbar">
        <button
          type="button"
          class="tool-btn"
          onClick={toggleMute}
          aria-label={settings.muted ? "音を出す" : "消音する"}
        >
          {settings.muted ? "消音中" : "音あり"}
        </button>
        <label class="toolbar-volume">
          音量
          <input
            type="range"
            min="0"
            max="100"
            value={Math.round(settings.volume * 100)}
            aria-label="音量"
            onInput={(event) =>
              changeVolume(Number((event.target as HTMLInputElement).value) / 100)
            }
          />
        </label>
        {screen === "playing" && (
          <button type="button" class="tool-btn" onClick={pauseGame}>
            ポーズ
          </button>
        )}
        {(screen === "playing" || screen === "paused") && (
          <button type="button" class="tool-btn" onClick={restartLevel}>
            やり直し
          </button>
        )}
        <button
          type="button"
          class="tool-btn"
          onClick={toggleFullscreen}
          aria-label={fullscreen ? "全画面表示をやめる" : "全画面表示にする"}
        >
          {fullscreen ? "全画面をやめる（F）" : "全画面（F）"}
        </button>
        <span class="toolbar-hint">
          ←→/AD 移動　↑/W ジャンプ×2　↓/S しゃがむ・スライド　Space 投げる／斬る　F 全画面
        </span>
      </div>
    </div>
  );
}

export default defineIsland(Game, { trigger: "load" });
