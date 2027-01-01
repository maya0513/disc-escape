export type Cell = [number, number];
/** Registration offsets [imin, imax, jmin, jmax] relative to the cell. */
export type Reg = [number, number, number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SolidKind =
  | "block"
  | "glass-block"
  | "platform-top"
  | "platform-bottom"
  | "glass-platform-top"
  | "glass-platform-bottom";

export interface Solid extends Rect {
  id: string;
  kind: SolidKind;
  assetId: string;
  cell: Cell;
  reg: Reg;
  breakable: boolean;
}

export interface Door extends Rect {
  id: string;
  meca: string;
  cell: Cell;
  reg: Reg;
}

export interface Switch extends Rect {
  id: string;
  meca: string;
  cell: Cell;
  reg: Reg;
  /** Placement rotation in degrees: 0, 90, -90, or 180. */
  rotation: number;
}

export interface EnemySpawn {
  id: string;
  x: number;
  y: number;
  cell: Cell;
  reg: Reg;
  facing: 1 | -1;
}

export interface BonusSpawn {
  id: string;
  kind: "aim" | "shield";
  x: number;
  y: number;
  cell: Cell;
  reg: Reg;
}

export interface GoalSpawn {
  id: string;
  x: number;
  y: number;
  cell: Cell;
  reg: Reg;
}

export interface HelpSpawn {
  id: string;
  assetId: string;
  x: number;
  y: number;
  cell: Cell;
  reg: Reg;
  depth: number;
}

export interface DecorCell {
  id: string;
  assetId: string;
  layer: "cells" | "bg1" | "bg2";
  x: number;
  y: number;
  cell: Cell;
  reg: Reg;
  depth: number;
  matrix: [number, number, number, number];
}

export interface CameraBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LevelData {
  version: 1;
  level: number;
  initialView: { x: number; y: number };
  start: { x: number; y: number; cell: Cell };
  goals: GoalSpawn[];
  cameraBounds: CameraBounds;
  solids: Solid[];
  doors: Door[];
  switches: Switch[];
  enemies: EnemySpawn[];
  bonuses: BonusSpawn[];
  helps: HelpSpawn[];
  decor: DecorCell[];
}

export interface Input {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  attack: boolean;
}

export const NO_INPUT: Input = {
  left: false,
  right: false,
  up: false,
  down: false,
  attack: false,
};
