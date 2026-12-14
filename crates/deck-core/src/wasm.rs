//! WASM bindings. Everything crosses the boundary as JSON strings or plain
//! numbers; `packages/core-wasm` wraps this in a typed TypeScript API.
//!
//! Fallible calls return `{"ok":true,"value":…}` or `{"ok":false,"error":{…}}`.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::error::DeckError;
use crate::geometry::{self, Handle, Rect, ResizeOptions, SnapMask};
use crate::json::to_compact;
use crate::Engine;

#[derive(Serialize)]
#[serde(untagged)]
enum Reply<T: Serialize> {
    Ok { ok: bool, value: T },
    Err { ok: bool, error: DeckError },
}

fn reply<T: Serialize>(r: Result<T, DeckError>) -> String {
    to_compact(&match r {
        Ok(value) => Reply::Ok { ok: true, value },
        Err(error) => Reply::Err { ok: false, error },
    })
}

fn ids(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

fn mask(bits: u32) -> SnapMask {
    [bits & 1 != 0, bits & 2 != 0, bits & 4 != 0]
}

#[wasm_bindgen]
pub struct DeckEngine {
    inner: Engine,
}

#[wasm_bindgen]
impl DeckEngine {
    /// Loads a deck. Returns a reply JSON with an error instead of throwing; see `create`.
    pub fn create(json: &str) -> Result<DeckEngine, String> {
        Engine::load(json).map(|inner| DeckEngine { inner }).map_err(|e| to_compact(&e))
    }

    #[wasm_bindgen(js_name = toJson)]
    pub fn to_json(&self) -> String {
        self.inner.to_json()
    }

    /// Compact JSON of the whole deck.
    #[wasm_bindgen(js_name = deckJson)]
    pub fn deck_json(&self) -> String {
        to_compact(self.inner.deck())
    }

    /// Compact JSON of one slide, or "" if it doesn't exist.
    #[wasm_bindgen(js_name = slideJson)]
    pub fn slide_json(&self, id: &str) -> String {
        self.inner.slide(id).map(to_compact).unwrap_or_default()
    }

    pub fn rev(&self) -> f64 {
        self.inner.rev() as f64
    }

    /// Applies a batch (JSON array of ops, or one op). Reply value: ChangeSet.
    pub fn apply(&mut self, ops: &str) -> String {
        reply(self.inner.apply_json(ops))
    }

    pub fn begin(&mut self) {
        self.inner.begin();
    }

    pub fn commit(&mut self) {
        self.inner.commit();
    }

    /// Reverts the open transaction. Returns ChangeSet JSON.
    pub fn cancel(&mut self) -> String {
        to_compact(&self.inner.cancel())
    }

    /// ChangeSet JSON, or "" if there was nothing to undo.
    pub fn undo(&mut self) -> String {
        self.inner.undo().map(|c| to_compact(&c)).unwrap_or_default()
    }

    pub fn redo(&mut self) -> String {
        self.inner.redo().map(|c| to_compact(&c)).unwrap_or_default()
    }

    #[wasm_bindgen(js_name = canUndo)]
    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }

    #[wasm_bindgen(js_name = canRedo)]
    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }

    /// Id of the topmost top-level object at the point, or "".
    #[wasm_bindgen(js_name = hitTest)]
    pub fn hit_test(&self, slide: &str, x: f64, y: f64, tolerance: f64) -> String {
        self.inner
            .slide(slide)
            .and_then(|s| geometry::hit_test(s, x, y, tolerance))
            .map(|o| o.id.clone())
            .unwrap_or_default()
    }

    /// JSON array of ids of top-level objects fully inside the rectangle spanned by two points.
    pub fn marquee(&self, slide: &str, x0: f64, y0: f64, x1: f64, y1: f64) -> String {
        let r = Rect::from_points(x0, y0, x1, y1);
        to_compact(&self.inner.slide(slide).map(|s| geometry::marquee(s, &r)).unwrap_or_default())
    }

    /// [x, y, w, h] of the union of the objects' rotated bounds, or [] if none.
    pub fn bounds(&self, slide: &str, ids_json: &str) -> Vec<f64> {
        self.inner
            .slide(slide)
            .and_then(|s| geometry::bounds(s, &ids(ids_json)))
            .map(|r| vec![r.x, r.y, r.w, r.h])
            .unwrap_or_default()
    }

    /// Snaps a proposed rect. `mask_x`/`mask_y` are bit sets: 1 = start edge,
    /// 2 = centre, 4 = end edge. Returns SnapResult JSON.
    #[allow(clippy::too_many_arguments)]
    pub fn snap(
        &self,
        slide: &str,
        exclude_json: &str,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        mask_x: u32,
        mask_y: u32,
        threshold: f64,
    ) -> String {
        let Some(s) = self.inner.slide(slide) else {
            return r#"{"dx":0,"dy":0,"guides":[]}"#.into();
        };
        let r = geometry::snap_rect(
            s,
            self.inner.deck().size,
            &ids(exclude_json),
            Rect::new(x, y, w, h),
            mask(mask_x),
            mask(mask_y),
            threshold,
        );
        to_compact(&r)
    }
}

#[wasm_bindgen]
impl DeckEngine {
    /// One frame of the morph from slide `from` to slide `to` at linear progress
    /// `p` (0..1), eased with `to`'s transition easing. Returns MorphFrame JSON.
    #[wasm_bindgen(js_name = morphFrame)]
    pub fn morph_frame(&self, from: &str, to: &str, p: f64) -> String {
        let (Some(a), Some(b)) = (self.inner.slide(from), self.inner.slide(to)) else {
            return String::new();
        };
        let easing = b
            .transition
            .as_ref()
            .and_then(|t| t.easing)
            .unwrap_or(crate::model::Easing::EaseInOutCubic);
        to_compact(&crate::morph::morph_frame(self.inner.deck(), a, b, p, easing))
    }

    /// JSON array of ids on slide `from` that morph into slide `to`.
    #[wasm_bindgen(js_name = morphPairs)]
    pub fn morph_pairs(&self, from: &str, to: &str) -> String {
        match (self.inner.slide(from), self.inner.slide(to)) {
            (Some(a), Some(b)) => to_compact(&crate::morph::morph_pairs(a, b)),
            _ => "[]".into(),
        }
    }
}

/// Eased progress for an easing name (e.g. "easeInOutCubic"); NaN for an unknown name.
#[wasm_bindgen]
pub fn ease(name: &str, t: f64) -> f64 {
    match serde_json::from_value::<crate::model::Easing>(serde_json::Value::String(name.into())) {
        Ok(e) => crate::easing::ease(e, t),
        Err(_) => f64::NAN,
    }
}

/// New [x, y, w, h] for dragging a resize handle. See `geometry::resize_box`.
#[wasm_bindgen(js_name = resizeBox)]
#[allow(clippy::too_many_arguments)]
pub fn resize_box(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rotation: f64,
    hx: i32,
    hy: i32,
    px: f64,
    py: f64,
    keep_aspect: bool,
    from_center: bool,
    min_size: f64,
) -> Vec<f64> {
    let r = geometry::resize_box(
        Rect::new(x, y, w, h),
        rotation,
        Handle {
            hx: hx.signum() as i8,
            hy: hy.signum() as i8,
        },
        px,
        py,
        ResizeOptions {
            keep_aspect,
            from_center,
            min_size,
        },
    );
    vec![r.x, r.y, r.w, r.h]
}

/// Rotates a point about a centre; returns [x, y].
#[wasm_bindgen(js_name = rotatePoint)]
pub fn rotate_point(px: f64, py: f64, cx: f64, cy: f64, deg: f64) -> Vec<f64> {
    let (x, y) = geometry::rotate_point(px, py, cx, cy, deg);
    vec![x, y]
}

/// Angle in degrees of the vector centre → point, clockwise from +x.
#[wasm_bindgen(js_name = angleDeg)]
pub fn angle_deg(cx: f64, cy: f64, px: f64, py: f64) -> f64 {
    geometry::angle_deg(cx, cy, px, py)
}
