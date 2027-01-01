# Disc Escape

A rebuild of the Flash game Tron Uprising: Escape from Argon City.
Fifteen levels, plus a mirrored reverse mode for each. All artwork is
drawn as vectors on a canvas and all sound is synthesised with WebAudio;
no original assets are used.

## Play

```sh
pnpm install
pnpm dev
```

Open the printed URL. The game fills the browser window, letterboxed to
its 3:2 aspect; `F` or the toolbar button switches to fullscreen, where
the toolbar slides away until the pointer reaches the bottom edge.

Arrow keys or WASD move, up jumps (twice for a double jump), down
crouches or slides, and space throws the disc or slashes up close.
Crouching or sliding and pressing space throws diagonally upward.
`R` restarts, `Esc`/`P` pauses, `M` mutes, and `F` toggles fullscreen.
Presses that arrive slightly too early — a jump just before landing, an
attack just before the disc returns, down just before touchdown, or any
action during a door cutscene — are remembered for a few frames and fire
as soon as they can take effect, so fast play is not dropped.

Clearing a level unlocks the next one. Stars depend on the throw count
against each level's PERFECT limit; melee attacks do not count as
throws. Clearing all fifteen normal levels unlocks the mirrored reverse
levels, where the hero wears white and hint signs disappear. Progress
and sound settings are stored in the browser's local storage.

## Checks

```sh
pnpm test
pnpm typecheck
pnpm build
```

To check the built site the way it would run on Cloudflare, start the
local Workers server and open the printed URL (`/api/health` answers
`{"status":"ok"}`):

```sh
pnpm build
pnpm run dev:workers
```

`dev:workers` runs `cf dev` in `.kamski/internal/cloudflare`, where
kamski generates `cloudflare.config.ts` alongside the wrangler files.

## Level data

Level JSON under `lib/level-data/` is committed as generated data. It was
converted from the original game's layout XML, which is not included in
this repository; `scripts/convert-levels.mjs` regenerates it when that XML
is present at `../work/level_design/` relative to the repository root:

```sh
pnpm convert-levels
```

The game engine in `lib/` is DOM-free and deterministic at a fixed
30 frames per second. Rendering (`lib/render.ts`, with interpolation
between simulation steps and visual-only particles), sound
(`lib/audio.ts`), input buffering (`lib/input.ts`), and save persistence
(`lib/save.ts`) are separate modules; the island in `islands/Game.tsx`
owns the screens and the game loop. The stylesheet in `styles/` is
imported by the layout, so it is collected into the document head.
