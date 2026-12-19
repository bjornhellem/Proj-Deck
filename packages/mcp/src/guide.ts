// What an agent needs to know to edit decks well. Served as MCP server
// instructions (short), the get_guide tool and resources (full docs).
import format from "../../../docs/FORMAT.md?raw";
import operations from "../../../docs/OPERATIONS.md?raw";

export const INSTRUCTIONS = `This server edits one presentation deck file (format deck/0.1).
Read the deck with get_deck / list_objects, change it ONLY with apply_ops (a batch of operations, applied atomically and saved immediately), and check your work with render_slide_png.
Call get_guide once for the op reference and the morph workflow before your first edit.`;

export const GUIDE = `# Editing decks: quick guide

## Model
- Slide coordinates are in slide units (see size in get_deck, usually 1600×900), origin top-left, y down. An object's (x, y, w, h) is its unrotated box; rotation is degrees clockwise about the centre.
- Object types: rect (radius), ellipse, path (SVG "d" in a 0–100 box), text (paragraphs → runs), image (src, crop), video (src, poster, autoplay, loop, muted), embed (url, fallbackImage), group (children, relative to the group's top-left).
- Colours: "#rrggbb", "#rrggbbaa" or theme references like "theme.accent". Fonts: family names or "theme.heading" / "theme.body".
- Object ids are unique per slide. **The same id on two consecutive slides = the same object**: a "morph" transition animates it between them.
- A slide's transition describes how the presenter ARRIVES at it: put {"type":"morph"} on the destination slide.

## Fast morph workflow
1. Build slide 1 (addObject…).
2. duplicateSlide with a newId: the copy keeps every object id.
3. On the copy, change what should animate: moveObject / resizeObject / rotateObject / updateObject (fill, opacity, radius…); delete objects that should fade out; add new ones (new ids) that should fade in.
4. setTransition on the copy: {"type":"morph","duration":1}.
5. Repeat for more slides. render_slide_png each slide to check layout.

## Text
{"id":"t","type":"text","x":120,"y":120,"w":900,"h":200,"text":[{"align":"left","runs":[{"text":"Title","size":96,"weight":700,"font":"theme.heading"}]},{"bullet":"disc","runs":[{"text":"A point","size":40}]}]}
Sizes are in slide units (a title is ~80–120, body ~32–48). Boxes don't auto-size: leave room (lines are ~1.2 × size tall).

## Animations
"enter" / "exit" / "emphasis": {"type":"fade|rise|pop|draw|spin","delay":0.2,"duration":0.6,"easing":"easeOutCubic"}. Objects that morph skip their enter/exit animation.

## Tree navigation (topics you can dive into or skip)
For a talk with topics, build a map instead of a line: a cover, an agenda with {"parent":"cover","agenda":true}, one slide per topic with {"parent":"agenda"}, and detail slides with {"parent":"<topic id>"}. Put children right after their parent in deck order (depth first). Set parent/agenda with addSlide's slide or updateSlide props. The presenter then uses arrows to move around the map (Down into a topic, Up out, Left/Right between topics), A for the agenda, and flies the camera between slides.

## Tables
{"id":"t","type":"table","x":140,"y":300,"w":1320,"h":400,"rows":[["Metric","Q1","Q2"],["Revenue","12,4","14,6"]]}. Optional: header (default true), fontSize, textColor, fill (header colour), radius. Keep tables short (8 rows or fewer) so text stays readable.

## Sound and moving backgrounds
Slide fields (via addSlide or updateSlide props): "sound": {"src":"assets/x.mp3","loop":true,"volume":0.6} (use add_asset for the file), and "ambient": {"type":"drift","color":"theme.accent","count":12,"speed":1} for gently moving shapes behind a title slide.

## Tips
- Batch many ops in one apply_ops call; if one fails, none apply, and the error says which op (opIndex) and why.
- Use readable ids ("title", "hero-image"), keep 60+ units of margin from slide edges, and prefer theme colours.
- add_asset copies a local image/video into the deck and returns its "src".
- undo reverts the last apply_ops batch.
`;

export const FORMAT_DOC = format;
export const OPERATIONS_DOC = operations;
