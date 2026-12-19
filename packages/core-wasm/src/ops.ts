// Operation types. These mirror `crates/deck-core/src/ops.rs`; see docs/OPERATIONS.md.
import type { Animation, Paragraph, Slide, SlideObject, Theme, Transition } from "./deck-types";

/** Partial props for updateObject/updateSlide. `null` resets a field to its default. */
export type Props = Record<string, unknown>;

export type Op =
  | { op: "addSlide"; slide: Slide; index?: number }
  | { op: "deleteSlide"; id: string }
  | { op: "moveSlide"; id: string; index: number }
  | { op: "duplicateSlide"; id: string; newId?: string; index?: number }
  | { op: "updateSlide"; id: string; props: { background?: string | null; notes?: string | null } }
  | { op: "addObject"; slide: string; object: SlideObject; parent?: string; index?: number }
  | { op: "deleteObject"; slide: string; id: string }
  | { op: "updateObject"; slide: string; id: string; props: Props }
  | { op: "moveObject"; slide: string; id: string; x: number; y: number }
  | { op: "resizeObject"; slide: string; id: string; x?: number; y?: number; w: number; h: number }
  | { op: "rotateObject"; slide: string; id: string; rotation: number }
  | { op: "reorderObject"; slide: string; id: string; index: number }
  | { op: "groupObjects"; slide: string; ids: string[]; groupId?: string }
  | { op: "ungroupObjects"; slide: string; id: string }
  | { op: "setText"; slide: string; id: string; text: Paragraph[] }
  | { op: "setTheme"; theme: Theme }
  | { op: "setNavigation"; navigation: "classic" | "tree" | null }
  | { op: "setTransition"; slide: string; transition: Transition | null }
  | { op: "setAnimation"; slide: string; id: string; slot: "enter" | "exit" | "emphasis"; animation: Animation | null };

export interface ChangeSet {
  /** Document revision after the change. */
  rev: number;
  /** Slides whose content changed. */
  slides: string[];
  /** The slide list changed (added, removed, reordered). */
  structure: boolean;
  /** The theme changed. */
  theme: boolean;
  /** The normalised ops that were applied (generated ids filled in). */
  ops?: Op[];
}

export type ErrorCode = "parse" | "notFound" | "duplicateId" | "invalidValue" | "invalidOp";

export interface DeckErrorInfo {
  code: ErrorCode;
  message: string;
  opIndex?: number;
  path?: string;
}

export type Axis = "x" | "y";
export interface Guide {
  axis: Axis;
  pos: number;
  from: number;
  to: number;
}
export interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
