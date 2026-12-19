/* Generated from schema/deck.schema.json by scripts/gen-types.mjs. Do not edit. */

/**
 * #rrggbb or #rrggbbaa.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "hexColor".
 */
export type HexColor = string;
/**
 * Stable identifier. Slide ids are unique in the deck; object ids are unique within a slide (including group children). The same object id on consecutive slides means 'the same object' for morph transitions.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "id".
 */
export type Id = string;
/**
 * Any slide object. The 'type' field selects which of the definitions below applies.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "object".
 */
export type SlideObject = Rect | Ellipse | Path | Text | Image | Video | Embed | Group | Table;
/**
 * A hex colour, or a reference to a theme colour such as 'theme.accent'.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "color".
 */
export type Color = string;
/**
 * A font family name ('Inter') or a theme font reference ('theme.heading').
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "font".
 */
export type Font = string;
/**
 * Relative path inside the deck (e.g. 'assets/photo.jpg') or an absolute http(s) URL.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "assetRef".
 */
export type AssetRef = string;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "easing".
 */
export type Easing =
  | "linear"
  | "easeInQuad"
  | "easeOutQuad"
  | "easeInOutQuad"
  | "easeInCubic"
  | "easeOutCubic"
  | "easeInOutCubic"
  | "easeOutBack";
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "rect".
 */
export type Rect = ObjectBase & StrokeProps & Rect1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "ellipse".
 */
export type Ellipse = ObjectBase & StrokeProps & Ellipse1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "path".
 */
export type Path = ObjectBase & StrokeProps & Path1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "text".
 */
export type Text = ObjectBase & Text1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "image".
 */
export type Image = ObjectBase & Image1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "video".
 */
export type Video = ObjectBase & Video1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "embed".
 */
export type Embed = ObjectBase & Embed1;
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "group".
 */
export type Group = ObjectBase & Group1;
/**
 * A grid of text cells. Rows are stored in the deck (a snapshot), so it presents and exports offline; `source` names the CSV file they came from, and the editor refreshes them from it.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "table".
 */
export type Table = ObjectBase & StrokeProps & Table1;

/**
 * A presentation document, format deck/0.1. Coordinates are in slide units (1 unit = 1 px at the deck's native size), origin top-left, y down.
 */
export interface Deck {
  format: "deck/0.1";
  size: {
    w: number;
    h: number;
  };
  theme: Theme;
  /**
   * How the presenter moves: 'classic' (one slide after another) or 'tree' (a map of topics, using slides' parent). Default: tree when any slide has a parent, otherwise classic.
   */
  navigation?: "classic" | "tree";
  /**
   * @minItems 1
   */
  slides: [Slide, ...Slide[]];
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "theme".
 */
export interface Theme {
  /**
   * Named colours. 'bg' and 'fg' are required because they are the defaults for slide backgrounds and text.
   */
  colors: {
    [k: string]: HexColor;
  };
  /**
   * Named font families. 'body' is required because it is the default font for text.
   */
  fonts: {
    [k: string]: string;
  };
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "slide".
 */
export interface Slide {
  id: Id;
  /**
   * A hex colour, or a reference to a theme colour such as 'theme.accent'.
   */
  background?: string;
  transition?: Transition;
  /**
   * Back-to-front: the first object is drawn first (bottom of the z-order).
   */
  objects: SlideObject[];
  notes?: string;
  /**
   * Tree navigation: the id of an earlier slide this one sits under. In the presenter, Down goes to a slide's first child, Up to its parent, Left/Right between siblings. A missing or later parent makes the slide top level.
   */
  parent?: Id;
  /**
   * Tree navigation: the slide the presenter's A key returns to.
   */
  agenda?: boolean;
  sound?: Sound;
  ambient?: Ambient;
}
/**
 * Sound that plays while the slide is shown when presenting. Keeps playing into the next slide if that slide has the same src.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "sound".
 */
export interface Sound {
  /**
   * Audio file: a path inside the deck such as 'assets/intro.mp3', or a URL.
   */
  src: string;
  loop?: boolean;
  volume?: number;
}
/**
 * Gently moving shapes behind the slide's objects when presenting (drawn still in the editor).
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "ambient".
 */
export interface Ambient {
  type: "drift";
  /**
   * A hex colour, or a reference to a theme colour such as 'theme.accent'.
   */
  color?: string;
  count?: number;
  speed?: number;
}
/**
 * How the presenter arrives at this slide from the previous one.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "transition".
 */
export interface Transition {
  type: "none" | "fade" | "morph";
  duration?: number;
  easing?:
    | "linear"
    | "easeInQuad"
    | "easeOutQuad"
    | "easeInOutQuad"
    | "easeInCubic"
    | "easeOutCubic"
    | "easeInOutCubic"
    | "easeOutBack";
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "animation".
 */
export interface Animation {
  type: "fade" | "rise" | "pop" | "draw" | "spin";
  /**
   * Seconds after the slide (or its transition) finishes.
   */
  delay?: number;
  duration?: number;
  easing?:
    | "linear"
    | "easeInQuad"
    | "easeOutQuad"
    | "easeInOutQuad"
    | "easeInCubic"
    | "easeOutCubic"
    | "easeInOutCubic"
    | "easeOutBack";
}
/**
 * Fields shared by every object. (x, y, w, h) is the unrotated box; rotation is applied about the box centre.
 *
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "objectBase".
 */
export interface ObjectBase {
  id: Id;
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * Degrees, clockwise, about the box centre. Not normalised: 360 is a full turn when morphing from 0.
   */
  rotation?: number;
  opacity?: number;
  locked?: boolean;
  hidden?: boolean;
  enter?: Animation;
  exit?: Animation;
  emphasis?: Animation;
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "strokeProps".
 */
export interface StrokeProps {
  /**
   * Omitted means no fill.
   */
  fill?: string;
  /**
   * Omitted means no stroke.
   */
  stroke?: string;
  /**
   * Slide units; not scaled with the object.
   */
  strokeWidth?: number;
}
export interface Rect1 {
  type: "rect";
  /**
   * Corner radius in slide units; rendered clamped to min(w, h) / 2.
   */
  radius?: number;
}
export interface Ellipse1 {
  type: "ellipse";
}
export interface Path1 {
  type: "path";
  /**
   * SVG path data in a 0–100 × 0–100 box, stretched to (w, h).
   */
  d: string;
}
export interface Text1 {
  type: "text";
  verticalAlign?: "top" | "middle" | "bottom";
  text: Paragraph[];
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "paragraph".
 */
export interface Paragraph {
  runs: Run[];
  align?: "left" | "center" | "right" | "justify";
  bullet?: "none" | "disc" | "number";
  /**
   * Indent level for bullets.
   */
  level?: number;
  /**
   * Multiple of font size.
   */
  lineHeight?: number;
  spaceBefore?: number;
  spaceAfter?: number;
}
/**
 * This interface was referenced by `Deck`'s JSON-Schema
 * via the `definition` "run".
 */
export interface Run {
  text: string;
  /**
   * A font family name ('Inter') or a theme font reference ('theme.heading').
   */
  font?: string;
  size?: number;
  weight?: number;
  italic?: boolean;
  underline?: boolean;
  /**
   * A hex colour, or a reference to a theme colour such as 'theme.accent'.
   */
  color?: string;
}
export interface Image1 {
  type: "image";
  src: AssetRef;
  /**
   * Visible part of the source image, as fractions (0–1) of its width and height. The cropped region is stretched to (w, h).
   */
  crop?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  radius?: number;
}
export interface Video1 {
  type: "video";
  src: AssetRef;
  poster?: AssetRef;
  autoplay?: boolean;
  loop?: boolean;
  muted?: boolean;
}
export interface Embed1 {
  type: "embed";
  url: string;
  fallbackImage?: AssetRef;
}
export interface Table1 {
  type: "table";
  /**
   * Cell text, row by row (max 200 rows × 30 columns).
   *
   * @minItems 1
   * @maxItems 200
   */
  rows: [string[], ...string[][]];
  /**
   * Style the first row as a header.
   */
  header?: boolean;
  /**
   * The CSV file the rows came from: a deck asset such as 'assets/sales.csv'.
   */
  source?: AssetRef;
  fontSize?: number;
  /**
   * A hex colour, or a reference to a theme colour such as 'theme.accent'.
   */
  textColor?: string;
  /**
   * Corner radius of the table's frame.
   */
  radius?: number;
}
export interface Group1 {
  type: "group";
  /**
   * Back-to-front. Child coordinates are relative to the group's top-left corner; the group's rotation and opacity apply to all children.
   *
   * @minItems 1
   */
  children: [SlideObject, ...SlideObject[]];
}
