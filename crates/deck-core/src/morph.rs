//! Morph transitions: match objects by id between two slides and interpolate.
//!
//! For eased progress e ∈ [0, 1] a frame contains:
//! - objects on both slides (same top-level id, same type): position, size,
//!   rotation, opacity, radius, stroke width, fill/stroke colour and image crop
//!   interpolated. If their content differs (text, path data, image source,
//!   group children…), both versions are drawn at the interpolated geometry
//!   and cross-faded.
//! - objects only on the first slide: fade out (opacity × (1 − e)).
//! - objects only on the second slide: fade in (opacity × e).
//!
//! Colours are interpolated in linear-light RGB, which avoids the muddy
//! midpoints of interpolating sRGB values directly.

use serde::Serialize;

use crate::easing::ease;
use crate::model::{Crop, Deck, Easing, Object, Slide, Theme};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MorphFrame {
    /// Interpolated background, as #rrggbbaa.
    pub background: String,
    /// Objects to draw, back to front. Ids are unique: cross-faded "from"
    /// copies get the suffix `~from`.
    pub objects: Vec<Object>,
}

/// Suffix for the outgoing copy of a cross-faded object.
pub const FROM_SUFFIX: &str = "~from";

pub type Rgba = [f64; 4];

pub fn parse_hex(s: &str) -> Option<Rgba> {
    let h = s.strip_prefix('#')?;
    let byte = |i: usize| u8::from_str_radix(h.get(i..i + 2)?, 16).ok().map(|b| b as f64 / 255.0);
    match h.len() {
        6 => Some([byte(0)?, byte(2)?, byte(4)?, 1.0]),
        8 => Some([byte(0)?, byte(2)?, byte(4)?, byte(6)?]),
        _ => None,
    }
}

pub fn to_hex(c: Rgba) -> String {
    let b = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}{:02x}", b(c[0]), b(c[1]), b(c[2]), b(c[3]))
}

/// Resolves a colour value (hex or `theme.name`) to RGBA.
pub fn resolve_color(value: &str, theme: &Theme) -> Option<Rgba> {
    match value.strip_prefix("theme.") {
        Some(name) => parse_hex(theme.colors.get(name)?),
        None => parse_hex(value),
    }
}

// sRGB transfer function and its inverse (IEC 61966-2-1).
fn to_linear(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
fn from_linear(c: f64) -> f64 {
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.max(0.0).powf(1.0 / 2.4) - 0.055
    }
}

/// Interpolates two colours in linear light. Alpha is interpolated linearly.
pub fn mix_color(a: Rgba, b: Rgba, t: f64) -> Rgba {
    // Exact endpoints (the sRGB round trip isn't bit-exact).
    if t <= 0.0 {
        return a;
    }
    if t >= 1.0 {
        return b;
    }
    let m = |x: f64, y: f64| from_linear(to_linear(x) + (to_linear(y) - to_linear(x)) * t);
    [m(a[0], b[0]), m(a[1], b[1]), m(a[2], b[2]), a[3] + (b[3] - a[3]) * t]
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// Colour of an optional paint; a missing paint becomes the other side's colour
/// at zero alpha, so it fades instead of flashing black.
fn mix_paint(a: Option<&str>, b: Option<&str>, theme: &Theme, t: f64) -> Option<String> {
    let ca = a.and_then(|v| resolve_color(v, theme));
    let cb = b.and_then(|v| resolve_color(v, theme));
    let (ca, cb) = match (ca, cb) {
        (None, None) => return None,
        (Some(x), None) => (x, [x[0], x[1], x[2], 0.0]),
        (None, Some(y)) => ([y[0], y[1], y[2], 0.0], y),
        (Some(x), Some(y)) => (x, y),
    };
    Some(to_hex(mix_color(ca, cb, t)))
}

fn full_crop() -> Crop {
    Crop {
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
    }
}

/// Opacity an object contributes (hidden objects count as transparent).
fn visible_opacity(o: &Object) -> f64 {
    if o.hidden {
        0.0
    } else {
        o.opacity
    }
}

/// True if two same-type objects differ in something we can't interpolate.
fn content_differs(a: &Object, b: &Object) -> bool {
    a.d != b.d
        || a.text != b.text
        || a.vertical_align != b.vertical_align
        || a.src != b.src
        || a.url != b.url
        || a.children != b.children
        || a.rows != b.rows
        || a.header != b.header
}

fn with_opacity(o: &Object, opacity: f64) -> Object {
    let mut c = o.clone();
    c.opacity = opacity.clamp(0.0, 1.0);
    c.hidden = false;
    c.enter = None;
    c.exit = None;
    c.emphasis = None;
    c
}

/// Interpolates the geometry and paint of `b` from `a` (same type) at eased progress `t`.
fn tween(a: &Object, b: &Object, theme: &Theme, t: f64) -> Object {
    let mut o = with_opacity(b, 1.0);
    o.x = lerp(a.x, b.x, t);
    o.y = lerp(a.y, b.y, t);
    o.w = lerp(a.w, b.w, t).max(0.0);
    o.h = lerp(a.h, b.h, t).max(0.0);
    o.rotation = lerp(a.rotation, b.rotation, t);
    o.opacity = lerp(visible_opacity(a), visible_opacity(b), t).clamp(0.0, 1.0);
    if a.radius.is_some() || b.radius.is_some() {
        o.radius = Some(lerp(a.radius.unwrap_or(0.0), b.radius.unwrap_or(0.0), t).max(0.0));
    }
    if a.stroke_width.is_some() || b.stroke_width.is_some() {
        o.stroke_width = Some(lerp(a.stroke_width.unwrap_or(1.0), b.stroke_width.unwrap_or(1.0), t).max(0.0));
    }
    o.fill = mix_paint(a.fill.as_deref(), b.fill.as_deref(), theme, t);
    o.stroke = mix_paint(a.stroke.as_deref(), b.stroke.as_deref(), theme, t);
    if a.crop.is_some() || b.crop.is_some() {
        let (ca, cb) = (a.crop.clone().unwrap_or_else(full_crop), b.crop.clone().unwrap_or_else(full_crop));
        o.crop = Some(Crop {
            x: lerp(ca.x, cb.x, t),
            y: lerp(ca.y, cb.y, t),
            w: lerp(ca.w, cb.w, t),
            h: lerp(ca.h, cb.h, t),
        });
    }
    o
}

/// The frame at linear progress `p` of a morph from `from` to `to`.
pub fn morph_frame(deck: &Deck, from: &Slide, to: &Slide, p: f64, easing: Easing) -> MorphFrame {
    let theme = &deck.theme;
    let e = ease(easing, p);
    // Opacity uses clamped progress so overshooting easings don't over-fade.
    let ef = e.clamp(0.0, 1.0);

    let bg = |s: &Slide| resolve_color(s.background.as_deref().unwrap_or("theme.bg"), theme).unwrap_or([0.0, 0.0, 0.0, 1.0]);
    let background = to_hex(mix_color(bg(from), bg(to), ef));

    let mut objects = Vec::new();
    // Objects that leave: bottom of the stack, fading out.
    for a in &from.objects {
        if !to.objects.iter().any(|b| b.id == a.id) {
            objects.push(with_opacity(a, visible_opacity(a) * (1.0 - ef)));
        }
    }
    for b in &to.objects {
        match from.objects.iter().find(|a| a.id == b.id) {
            None => objects.push(with_opacity(b, visible_opacity(b) * ef)),
            Some(a) if a.kind != b.kind => {
                // Different types: cross-fade, each at its own place.
                let mut out = with_opacity(a, visible_opacity(a) * (1.0 - ef));
                out.id = format!("{}{FROM_SUFFIX}", a.id);
                objects.push(out);
                objects.push(with_opacity(b, visible_opacity(b) * ef));
            }
            Some(a) => {
                let mut o = tween(a, b, theme, e);
                if content_differs(a, b) {
                    // Same geometry tween, content cross-faded.
                    let mut out = with_opacity(a, 1.0);
                    out.x = o.x;
                    out.y = o.y;
                    out.w = o.w;
                    out.h = o.h;
                    out.rotation = o.rotation;
                    out.id = format!("{}{FROM_SUFFIX}", a.id);
                    out.opacity = o.opacity * (1.0 - ef);
                    o.opacity *= ef;
                    objects.push(out);
                }
                objects.push(o);
            }
        }
    }
    MorphFrame { background, objects }
}

/// Ids of top-level objects on `from` that will morph into `to` (same id and type).
pub fn morph_pairs(from: &Slide, to: &Slide) -> Vec<String> {
    from.objects
        .iter()
        .filter(|a| to.objects.iter().any(|b| b.id == a.id && b.kind == a.kind))
        .map(|a| a.id.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Engine;

    const DEMO: &str = include_str!("../../../schema/examples/basic.deck.json");

    fn frame(p: f64) -> MorphFrame {
        let e = Engine::load(DEMO).unwrap();
        let d = e.deck();
        morph_frame(d, &d.slides[0], &d.slides[1], p, Easing::Linear)
    }

    fn get<'a>(f: &'a MorphFrame, id: &str) -> &'a Object {
        f.objects.iter().find(|o| o.id == id).unwrap_or_else(|| panic!("{id} missing"))
    }

    #[test]
    fn endpoints_match_the_slides() {
        let e = Engine::load(DEMO).unwrap();
        let d = e.deck();
        let f0 = frame(0.0);
        let f1 = frame(1.0);
        for id in ["orb", "card", "star"] {
            let a = d.slides[0].objects.iter().find(|o| o.id == id).unwrap();
            let b = d.slides[1].objects.iter().find(|o| o.id == id).unwrap();
            let (o0, o1) = (get(&f0, id), get(&f1, id));
            assert_eq!((o0.x, o0.y, o0.w, o0.h, o0.rotation), (a.x, a.y, a.w, a.h, a.rotation));
            assert_eq!((o1.x, o1.y, o1.w, o1.h, o1.rotation), (b.x, b.y, b.w, b.h, b.rotation));
        }
        // Title only on slide 1: fully visible at 0, gone at 1. 'point' the other way.
        assert_eq!(get(&f0, "title").opacity, 1.0);
        assert_eq!(get(&f1, "title").opacity, 0.0);
        assert_eq!(get(&f0, "point").opacity, 0.0);
        assert_eq!(get(&f1, "point").opacity, 1.0);
    }

    #[test]
    fn midpoint_interpolates_geometry_and_colour() {
        let f = frame(0.5);
        let card = get(&f, "card");
        assert_eq!((card.x, card.w, card.rotation, card.radius), (380.0, 580.0, -2.0, Some(36.0)));
        let orb = get(&f, "orb");
        assert_eq!(orb.opacity, 0.8);
        // accent (#ff2e7e) → muted (#3b6b7a): linear-light midpoint, not the sRGB average.
        let c = parse_hex(orb.fill.as_deref().unwrap()).unwrap();
        let srgb_avg = (1.0 + 0x3b as f64 / 255.0) / 2.0;
        assert!(c[0] > srgb_avg, "linear-light mixing keeps the midpoint brighter");
    }

    #[test]
    fn colour_helpers_round_trip() {
        assert_eq!(to_hex(parse_hex("#ff2e7e").unwrap()), "#ff2e7eff");
        let c = mix_color([1.0, 0.0, 0.0, 1.0], [0.0, 0.0, 1.0, 0.0], 0.0);
        assert_eq!(c, [1.0, 0.0, 0.0, 1.0]);
    }

    #[test]
    fn content_change_cross_fades() {
        let mut e = Engine::load(DEMO).unwrap();
        e.apply_json(r#"{"op":"setText","slide":"s2","id":"point","text":[{"runs":[{"text":"x"}]}]}"#)
            .unwrap();
        e.apply_json(r#"{"op":"addObject","slide":"s1","object":{"id":"point","type":"text","x":0,"y":0,"w":100,"h":50,"text":[{"runs":[{"text":"y"}]}]}}"#)
            .unwrap();
        let d = e.deck();
        let f = morph_frame(d, &d.slides[0], &d.slides[1], 0.25, Easing::Linear);
        let from = get(&f, "point~from");
        let to = get(&f, "point");
        assert_eq!((from.x, from.w), (to.x, to.w), "both copies share the tweened box");
        assert!((from.opacity - 0.75).abs() < 1e-9 && (to.opacity - 0.25).abs() < 1e-9);
        assert_eq!(morph_pairs(&d.slides[0], &d.slides[1]), vec!["orb", "card", "star", "point"]);
    }
}
