//! Geometry: rotated boxes, bounds, hit-testing, snapping and resizing.
//!
//! Conventions (same as Canvas/CSS):
//! - Slide coordinates, origin top-left, **y grows downwards**.
//! - An object's `(x, y, w, h)` is its *unrotated* box. `rotation` is in degrees,
//!   applied about the box centre, and is clockwise on screen.
//! - Group children are in their group's local space: (0, 0) is the group box's
//!   top-left corner before the group's own rotation is applied.

use serde::Serialize;

use crate::model::{Object, ObjectType, Size, Slide};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn new(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    pub fn right(&self) -> f64 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f64 {
        self.y + self.h
    }
    pub fn cx(&self) -> f64 {
        self.x + self.w / 2.0
    }
    pub fn cy(&self) -> f64 {
        self.y + self.h / 2.0
    }
    pub fn union(&self, o: &Rect) -> Rect {
        let x = self.x.min(o.x);
        let y = self.y.min(o.y);
        Rect::new(x, y, self.right().max(o.right()) - x, self.bottom().max(o.bottom()) - y)
    }
    /// Rect spanning two arbitrary corner points (e.g. a marquee drag).
    pub fn from_points(x0: f64, y0: f64, x1: f64, y1: f64) -> Rect {
        Rect::new(x0.min(x1), y0.min(y1), (x1 - x0).abs(), (y1 - y0).abs())
    }
    pub fn contains_rect(&self, o: &Rect) -> bool {
        o.x >= self.x && o.y >= self.y && o.right() <= self.right() && o.bottom() <= self.bottom()
    }
}

/// Rotates point `p` about centre `c` by `deg` degrees.
///
/// With y pointing down, the standard rotation matrix
///   | cos θ  -sin θ |
///   | sin θ   cos θ |
/// turns a positive angle *clockwise* on screen, which matches Canvas `rotate()`.
pub fn rotate_point(px: f64, py: f64, cx: f64, cy: f64, deg: f64) -> (f64, f64) {
    if deg == 0.0 {
        return (px, py);
    }
    let (s, c) = deg.to_radians().sin_cos();
    let (dx, dy) = (px - cx, py - cy);
    (cx + dx * c - dy * s, cy + dx * s + dy * c)
}

/// The four corners of an object's rotated box, in its parent's space,
/// clockwise from the (unrotated) top-left.
pub fn corners(o: &Object) -> [(f64, f64); 4] {
    let (cx, cy) = (o.x + o.w / 2.0, o.y + o.h / 2.0);
    [
        rotate_point(o.x, o.y, cx, cy, o.rotation),
        rotate_point(o.x + o.w, o.y, cx, cy, o.rotation),
        rotate_point(o.x + o.w, o.y + o.h, cx, cy, o.rotation),
        rotate_point(o.x, o.y + o.h, cx, cy, o.rotation),
    ]
}

/// Axis-aligned bounding box of the rotated box, in the parent's space.
pub fn aabb(o: &Object) -> Rect {
    let c = corners(o);
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for (x, y) in c {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    Rect::new(x0, y0, x1 - x0, y1 - y0)
}

/// Does `o` contain the point (in `o`'s parent space)? `tol` widens the test
/// (in slide units) so thin shapes stay clickable.
pub fn contains_point(o: &Object, px: f64, py: f64, tol: f64) -> bool {
    if o.hidden {
        return false;
    }
    // Undo the rotation: rotating the point by -θ about the centre puts it in
    // the object's unrotated frame, where the shape is axis-aligned.
    let (cx, cy) = (o.x + o.w / 2.0, o.y + o.h / 2.0);
    let (lx, ly) = rotate_point(px, py, cx, cy, -o.rotation);
    match o.kind {
        ObjectType::Group => {
            // Children are relative to the group's top-left.
            let (gx, gy) = (lx - o.x, ly - o.y);
            o.children.as_deref().unwrap_or(&[]).iter().any(|c| contains_point(c, gx, gy, tol))
        }
        ObjectType::Ellipse => {
            // Inside the ellipse when (dx/rx)² + (dy/ry)² ≤ 1.
            let rx = o.w / 2.0 + tol;
            let ry = o.h / 2.0 + tol;
            if rx <= 0.0 || ry <= 0.0 {
                return false;
            }
            let (dx, dy) = ((lx - cx) / rx, (ly - cy) / ry);
            dx * dx + dy * dy <= 1.0
        }
        // M1: everything else (incl. paths) hit-tests on its box.
        _ => lx >= o.x - tol && lx <= o.x + o.w + tol && ly >= o.y - tol && ly <= o.y + o.h + tol,
    }
}

/// Topmost visible top-level object under the point.
pub fn hit_test(slide: &Slide, px: f64, py: f64, tol: f64) -> Option<&Object> {
    slide.objects.iter().rev().find(|o| contains_point(o, px, py, tol))
}

/// Visible top-level objects whose bounds lie entirely inside `r`.
pub fn marquee(slide: &Slide, r: &Rect) -> Vec<String> {
    slide
        .objects
        .iter()
        .filter(|o| !o.hidden && r.contains_rect(&aabb(o)))
        .map(|o| o.id.clone())
        .collect()
}

/// Union of the bounds of the given top-level objects.
pub fn bounds(slide: &Slide, ids: &[String]) -> Option<Rect> {
    slide
        .objects
        .iter()
        .filter(|o| ids.contains(&o.id))
        .map(aabb)
        .reduce(|a, b| a.union(&b))
}

// ---------------------------------------------------------------- snapping

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    /// A vertical guide line at x = pos.
    X,
    /// A horizontal guide line at y = pos.
    Y,
}

/// A guide line to draw: at `pos` on `axis`, spanning `from..to` on the other axis.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Guide {
    pub axis: Axis,
    pub pos: f64,
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SnapResult {
    /// Correction to add to the proposed rect.
    pub dx: f64,
    pub dy: f64,
    pub guides: Vec<Guide>,
}

/// A line something can snap to, with its extent along the other axis
/// (used to draw the guide from the target to the moving thing).
struct Target {
    pos: f64,
    lo: f64,
    hi: f64,
}

/// Which of the moving rect's lines take part: [start edge, centre, end edge].
pub type SnapMask = [bool; 3];
pub const SNAP_ALL: SnapMask = [true, true, true];

fn targets(slide: &Slide, size: Size, exclude: &[String], axis: Axis) -> Vec<Target> {
    let (sw, sh) = (size.w as f64, size.h as f64);
    // Slide edges and centre span the whole slide.
    let mut t: Vec<Target> = match axis {
        Axis::X => [0.0, sw / 2.0, sw].iter().map(|&p| Target { pos: p, lo: 0.0, hi: sh }).collect(),
        Axis::Y => [0.0, sh / 2.0, sh].iter().map(|&p| Target { pos: p, lo: 0.0, hi: sw }).collect(),
    };
    for o in slide.objects.iter().filter(|o| !o.hidden && !exclude.contains(&o.id)) {
        let b = aabb(o);
        let (lines, lo, hi) = match axis {
            Axis::X => ([b.x, b.cx(), b.right()], b.y, b.bottom()),
            Axis::Y => ([b.y, b.cy(), b.bottom()], b.x, b.right()),
        };
        t.extend(lines.iter().map(|&p| Target { pos: p, lo, hi }));
    }
    t
}

fn moving_lines(r: &Rect, axis: Axis, mask: SnapMask) -> Vec<f64> {
    let lines = match axis {
        Axis::X => [r.x, r.cx(), r.right()],
        Axis::Y => [r.y, r.cy(), r.bottom()],
    };
    lines.iter().zip(mask).filter(|(_, m)| *m).map(|(l, _)| *l).collect()
}

/// Smallest correction (≤ threshold) that lines up a moving line with a target.
fn best_delta(moving: &[f64], targets: &[Target], threshold: f64) -> f64 {
    let mut best: Option<f64> = None;
    for m in moving {
        for t in targets {
            let d = t.pos - m;
            if d.abs() <= threshold && best.is_none_or(|b| d.abs() < b.abs()) {
                best = Some(d);
            }
        }
    }
    best.unwrap_or(0.0)
}

/// Guides for every target that a moving line now sits exactly on.
fn guides_for(r: &Rect, axis: Axis, mask: SnapMask, targets: &[Target], snapped: bool) -> Vec<Guide> {
    if !snapped {
        return vec![];
    }
    let (rlo, rhi) = match axis {
        Axis::X => (r.y, r.bottom()),
        Axis::Y => (r.x, r.right()),
    };
    let mut out: Vec<Guide> = Vec::new();
    for m in moving_lines(r, axis, mask) {
        for t in targets.iter().filter(|t| (t.pos - m).abs() < 1e-6) {
            let g = Guide {
                axis,
                pos: t.pos,
                from: t.lo.min(rlo),
                to: t.hi.max(rhi),
            };
            if !out.contains(&g) {
                out.push(g);
            }
        }
    }
    out
}

/// Snaps a proposed rect (e.g. the selection bounds after a drag) to the slide
/// edges/centre and to other objects' edges/centres. Objects in `exclude`
/// (the ones being moved) are ignored as targets.
pub fn snap_rect(slide: &Slide, size: Size, exclude: &[String], r: Rect, mask_x: SnapMask, mask_y: SnapMask, threshold: f64) -> SnapResult {
    let tx = targets(slide, size, exclude, Axis::X);
    let ty = targets(slide, size, exclude, Axis::Y);
    let dx = best_delta(&moving_lines(&r, Axis::X, mask_x), &tx, threshold);
    let dy = best_delta(&moving_lines(&r, Axis::Y, mask_y), &ty, threshold);
    let snapped = Rect::new(r.x + dx, r.y + dy, r.w, r.h);
    let mut guides = guides_for(&snapped, Axis::X, mask_x, &tx, mask_x.iter().any(|m| *m));
    guides.extend(guides_for(&snapped, Axis::Y, mask_y, &ty, mask_y.iter().any(|m| *m)));
    SnapResult { dx, dy, guides }
}

// ---------------------------------------------------------------- resizing

/// A resize handle as a direction from the centre: hx, hy ∈ {-1, 0, 1}.
/// (1, 1) is the bottom-right corner, (0, -1) the top edge, and so on.
#[derive(Clone, Copy, Debug)]
pub struct Handle {
    pub hx: i8,
    pub hy: i8,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ResizeOptions {
    /// Keep the original aspect ratio (Shift).
    pub keep_aspect: bool,
    /// Resize symmetrically about the centre (Alt).
    pub from_center: bool,
    /// Smallest allowed width/height.
    pub min_size: f64,
}

/// New unrotated box for dragging `handle` of `start` (rotated by `rotation`
/// degrees) to the pointer `(px, py)`, in the parent's space.
///
/// The math works in the box's own unrotated frame, where (0, 0) is the box's
/// top-left and (w, h) its bottom-right:
/// 1. Map the pointer into that frame (undo the rotation about the centre).
/// 2. Move the edges the handle controls to the pointer; the opposite edges stay
///    put (or mirror, with `from_center`).
/// 3. The new box's centre, mapped back through the rotation, gives its position.
///    Because we rotate about the *old* centre and place the new centre, the
///    opposite corner stays fixed on screen even for rotated objects.
pub fn resize_box(start: Rect, rotation: f64, handle: Handle, px: f64, py: f64, opts: ResizeOptions) -> Rect {
    let (cx, cy) = (start.cx(), start.cy());
    // 1. Pointer in the local frame (origin at the box's top-left).
    let (rx, ry) = rotate_point(px, py, cx, cy, -rotation);
    let (qx, qy) = (rx - start.x, ry - start.y);
    let (w, h) = (start.w, start.h);

    // 2. Edges in the local frame: left, top, right, bottom.
    let (mut l, mut t, mut r, mut b) = (0.0, 0.0, w, h);
    match handle.hx {
        1 => r = qx,
        -1 => l = qx,
        _ => {}
    }
    match handle.hy {
        1 => b = qy,
        -1 => t = qy,
        _ => {}
    }
    if opts.from_center {
        // Mirror the moved edge across the centre.
        match handle.hx {
            1 => l = w - r,
            -1 => r = w - l,
            _ => {}
        }
        match handle.hy {
            1 => t = h - b,
            -1 => b = h - t,
            _ => {}
        }
    }
    // Don't let the box flip inside out: clamp so moved edges stay past the anchors.
    let min = opts.min_size.max(0.0);
    let mut nw = (r - l).max(min);
    let mut nh = (b - t).max(min);

    if opts.keep_aspect && w > 0.0 && h > 0.0 {
        // Scale both dimensions by the same factor. For an edge handle the
        // dragged axis decides; for a corner the larger relative change wins.
        let s = match (handle.hx != 0, handle.hy != 0) {
            (true, false) => nw / w,
            (false, true) => nh / h,
            _ => (nw / w).max(nh / h),
        };
        nw = (w * s).max(min);
        nh = (h * s).max(min);
    }

    // Re-anchor: the edge opposite the handle stays where it was (or the centre does).
    let anchor = |hd: i8, lo: f64, hi: f64, size: f64, new: f64| -> f64 {
        // Returns the new low edge in the local frame.
        if opts.from_center || hd == 0 {
            (lo + hi) / 2.0 - new / 2.0 // centred on the (possibly mirrored) span
        } else if hd == 1 {
            0.0 // left/top edge fixed
        } else {
            size - new // right/bottom edge fixed
        }
    };
    let nl = if handle.hx == 0 && !opts.from_center {
        (w - nw) / 2.0
    } else {
        anchor(handle.hx, l, r, w, nw)
    };
    let nt = if handle.hy == 0 && !opts.from_center {
        (h - nh) / 2.0
    } else {
        anchor(handle.hy, t, b, h, nh)
    };

    // 3. New centre in local coords → parent coords via the rotation about the old centre.
    let (lcx, lcy) = (start.x + nl + nw / 2.0, start.y + nt + nh / 2.0);
    let (ncx, ncy) = rotate_point(lcx, lcy, cx, cy, rotation);
    Rect::new(ncx - nw / 2.0, ncy - nh / 2.0, nw, nh)
}

/// Rotation (degrees) of the vector from the centre to the pointer, measured
/// clockwise from the positive x-axis.
pub fn angle_deg(cx: f64, cy: f64, px: f64, py: f64) -> f64 {
    (py - cy).atan2(px - cx).to_degrees()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn rotate_quarter_turn_is_clockwise_on_screen() {
        // Point to the right of the centre goes below it after +90°.
        let (x, y) = rotate_point(10.0, 0.0, 0.0, 0.0, 90.0);
        assert!(approx(x, 0.0) && approx(y, 10.0));
    }

    #[test]
    fn aabb_of_rotated_square() {
        let mut o = Object::new("a", ObjectType::Rect, 0.0, 0.0, 100.0, 100.0);
        o.rotation = 45.0;
        let b = aabb(&o);
        let half_diag = 50.0 * 2f64.sqrt();
        assert!(approx(b.w, 2.0 * half_diag) && approx(b.x, 50.0 - half_diag));
    }

    #[test]
    fn ellipse_hit_excludes_corners() {
        let o = Object::new("e", ObjectType::Ellipse, 0.0, 0.0, 100.0, 100.0);
        assert!(contains_point(&o, 50.0, 50.0, 0.0));
        assert!(!contains_point(&o, 2.0, 2.0, 0.0));
    }

    #[test]
    fn rotated_rect_hit() {
        let mut o = Object::new("r", ObjectType::Rect, 0.0, 40.0, 100.0, 20.0);
        assert!(contains_point(&o, 5.0, 50.0, 0.0));
        o.rotation = 90.0; // now a vertical bar centred at (50, 50)
        assert!(!contains_point(&o, 5.0, 50.0, 0.0));
        assert!(contains_point(&o, 50.0, 5.0, 0.0));
    }

    #[test]
    fn resize_corner_keeps_opposite_corner_fixed_when_rotated() {
        let start = Rect::new(100.0, 100.0, 200.0, 100.0);
        let rot = 30.0;
        let mut o = Object::new("r", ObjectType::Rect, start.x, start.y, start.w, start.h);
        o.rotation = rot;
        let tl_before = corners(&o)[0];
        // Drag the bottom-right corner somewhere further out.
        let r = resize_box(start, rot, Handle { hx: 1, hy: 1 }, 450.0, 380.0, ResizeOptions::default());
        let mut o2 = Object::new("r", ObjectType::Rect, r.x, r.y, r.w, r.h);
        o2.rotation = rot;
        let tl_after = corners(&o2)[0];
        assert!(approx(tl_before.0, tl_after.0) && approx(tl_before.1, tl_after.1));
        // And the dragged corner ends up under the pointer.
        let br = corners(&o2)[2];
        assert!(approx(br.0, 450.0) && approx(br.1, 380.0));
    }

    #[test]
    fn resize_edge_and_aspect_and_center() {
        let s = Rect::new(0.0, 0.0, 100.0, 50.0);
        let r = resize_box(s, 0.0, Handle { hx: 1, hy: 0 }, 150.0, 999.0, ResizeOptions::default());
        assert_eq!(r, Rect::new(0.0, 0.0, 150.0, 50.0));
        let r = resize_box(
            s,
            0.0,
            Handle { hx: -1, hy: -1 },
            -100.0,
            -10.0,
            ResizeOptions {
                keep_aspect: true,
                ..Default::default()
            },
        );
        assert_eq!(r, Rect::new(-100.0, -50.0, 200.0, 100.0));
        let r = resize_box(
            s,
            0.0,
            Handle { hx: 1, hy: 0 },
            110.0,
            0.0,
            ResizeOptions {
                from_center: true,
                ..Default::default()
            },
        );
        assert_eq!(r, Rect::new(-10.0, 0.0, 120.0, 50.0));
        // Dragging past the anchor clamps to min size instead of flipping.
        let r = resize_box(
            s,
            0.0,
            Handle { hx: 1, hy: 0 },
            -50.0,
            0.0,
            ResizeOptions {
                min_size: 1.0,
                ..Default::default()
            },
        );
        assert_eq!(r, Rect::new(0.0, 0.0, 1.0, 50.0));
    }

    #[test]
    fn snapping_to_slide_centre_and_objects() {
        let slide = Slide {
            id: "s".into(),
            background: None,
            transition: None,
            objects: vec![Object::new("other", ObjectType::Rect, 500.0, 100.0, 100.0, 100.0)],
            notes: String::new(),
            parent: None,
            agenda: false,
            sound: None,
            ambient: None,
        };
        let size = Size { w: 1600, h: 900 };
        // A 100-wide box at x=747 has its centre at 797: 3 units from the slide centre (800).
        let r = snap_rect(&slide, size, &[], Rect::new(747.0, 302.0, 100.0, 100.0), SNAP_ALL, SNAP_ALL, 5.0);
        assert!(approx(r.dx, 3.0));
        // Vertically (302..402) nothing is within 5 units, so no y snap.
        assert!(approx(r.dy, 0.0));
        assert!(r.guides.iter().any(|g| g.axis == Axis::X && approx(g.pos, 800.0)));
        // Left edge 4 units from the other object's right edge (600).
        let r = snap_rect(&slide, size, &[], Rect::new(604.0, 120.0, 50.0, 50.0), SNAP_ALL, SNAP_ALL, 5.0);
        assert!(approx(r.dx, -4.0));
        let g = r.guides.iter().find(|g| g.axis == Axis::X).unwrap();
        assert!(approx(g.pos, 600.0) && approx(g.from, 100.0) && approx(g.to, 200.0));
        // Excluded objects are not targets.
        let r = snap_rect(
            &slide,
            size,
            &["other".into()],
            Rect::new(604.0, 120.0, 50.0, 50.0),
            SNAP_ALL,
            SNAP_ALL,
            5.0,
        );
        assert!(approx(r.dx, 0.0));
    }
}
