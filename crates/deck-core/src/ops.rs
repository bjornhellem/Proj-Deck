//! Operations: the only way to change a document.
//!
//! Every op is a plain JSON object tagged by `"op"`. Applying an op returns its
//! *normalised* form (optional fields such as generated ids filled in, so
//! replaying it is deterministic) and a list of inverse ops that, applied in
//! order, restore the previous state exactly.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{DeckError, ErrorCode, Result};
use crate::geometry::{aabb, rotate_point, Rect};
use crate::model::*;
use crate::validate::{self, is_valid_id};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AnimationSlot {
    Enter,
    Exit,
    Emphasis,
}

// Ops are short-lived values, so the size difference between variants doesn't matter.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Op {
    /// Insert a slide at `index` (default: at the end).
    AddSlide {
        slide: Slide,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
    },
    DeleteSlide {
        id: String,
    },
    /// Move a slide so it ends up at `index`.
    MoveSlide {
        id: String,
        index: usize,
    },
    /// Copy a slide. Object ids are kept (so the copy morphs from the original).
    DuplicateSlide {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        new_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
    },
    /// Partial update of a slide's `background` and `notes`. `null` resets a field.
    UpdateSlide {
        id: String,
        props: Map<String, Value>,
    },
    /// Insert an object into a slide (or into group `parent`) at `index` (default: on top).
    AddObject {
        slide: String,
        object: Object,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
    },
    DeleteObject {
        slide: String,
        id: String,
    },
    /// Partial update of any object fields except `id` and `type`. `null` resets a field to its default.
    UpdateObject {
        slide: String,
        id: String,
        props: Map<String, Value>,
    },
    MoveObject {
        slide: String,
        id: String,
        x: f64,
        y: f64,
    },
    /// Set an object's size (and optionally position). Resizing a group scales its children.
    ResizeObject {
        slide: String,
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        w: f64,
        h: f64,
    },
    RotateObject {
        slide: String,
        id: String,
        rotation: f64,
    },
    /// Move an object within its parent's z-order so it ends up at `index` (0 = back).
    ReorderObject {
        slide: String,
        id: String,
        index: usize,
    },
    /// Wrap objects sharing one parent into a new group.
    GroupObjects {
        slide: String,
        ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group_id: Option<String>,
    },
    /// Replace a group by its children, keeping how they look on screen.
    UngroupObjects {
        slide: String,
        id: String,
    },
    SetText {
        slide: String,
        id: String,
        text: Vec<Paragraph>,
    },
    SetTheme {
        theme: Theme,
    },
    /// Set or (with `null`) reset how the presenter navigates: "classic" or "tree".
    SetNavigation {
        navigation: Option<Navigation>,
    },
    /// Set or (with `null`) remove a slide's transition.
    SetTransition {
        slide: String,
        transition: Option<Transition>,
    },
    /// Set or (with `null`) remove one of an object's animations.
    SetAnimation {
        slide: String,
        id: String,
        slot: AnimationSlot,
        animation: Option<Animation>,
    },
}

/// What an op touched, so views know what to redraw.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dirty {
    /// Slides whose content changed.
    pub slides: Vec<String>,
    /// The slide list changed (added, removed, reordered).
    pub structure: bool,
    /// The theme changed (affects every slide).
    pub theme: bool,
}

impl Dirty {
    fn slide(id: &str) -> Dirty {
        Dirty {
            slides: vec![id.to_string()],
            ..Default::default()
        }
    }
    fn structure(id: &str) -> Dirty {
        Dirty {
            slides: vec![id.to_string()],
            structure: true,
            theme: false,
        }
    }
    pub fn merge(&mut self, o: &Dirty) {
        for s in &o.slides {
            if !self.slides.contains(s) {
                self.slides.push(s.clone());
            }
        }
        self.structure |= o.structure;
        self.theme |= o.theme;
    }
}

pub struct Applied {
    pub op: Op,
    pub inverse: Vec<Op>,
    pub dirty: Dirty,
}

// ------------------------------------------------------------ lookup helpers

fn slide_index(deck: &Deck, id: &str) -> Result<usize> {
    deck.slides
        .iter()
        .position(|s| s.id == id)
        .ok_or_else(|| DeckError::not_found("slide", id))
}

/// Path of indices from the slide's object list down to the object.
fn find_path(objs: &[Object], id: &str) -> Option<Vec<usize>> {
    for (i, o) in objs.iter().enumerate() {
        if o.id == id {
            return Some(vec![i]);
        }
        if let Some(children) = &o.children {
            if let Some(mut p) = find_path(children, id) {
                p.insert(0, i);
                return Some(p);
            }
        }
    }
    None
}

fn object_path(slide: &Slide, id: &str) -> Result<Vec<usize>> {
    find_path(&slide.objects, id).ok_or_else(|| DeckError::not_found("object", id).at(format!("slide {}", slide.id)))
}

fn object_at<'a>(slide: &'a Slide, path: &[usize]) -> &'a Object {
    let mut o = &slide.objects[path[0]];
    for &i in &path[1..] {
        o = &o.children.as_ref().expect("path goes through groups")[i];
    }
    o
}

fn object_at_mut<'a>(slide: &'a mut Slide, path: &[usize]) -> &'a mut Object {
    let mut o = &mut slide.objects[path[0]];
    for &i in &path[1..] {
        o = &mut o.children.as_mut().expect("path goes through groups")[i];
    }
    o
}

/// The list that contains the object at `path` (the slide's list or a group's children).
fn list_mut<'a>(slide: &'a mut Slide, parent_path: &[usize]) -> &'a mut Vec<Object> {
    if parent_path.is_empty() {
        &mut slide.objects
    } else {
        object_at_mut(slide, parent_path).children.as_mut().expect("parent is a group")
    }
}

fn parent_id(slide: &Slide, path: &[usize]) -> Option<String> {
    (path.len() > 1).then(|| object_at(slide, &path[..path.len() - 1]).id.clone())
}

fn all_ids(objs: &[Object], out: &mut Vec<String>) {
    for o in objs {
        out.push(o.id.clone());
        if let Some(c) = &o.children {
            all_ids(c, out);
        }
    }
}

fn finite(v: f64, name: &str) -> Result<()> {
    if v.is_finite() {
        Ok(())
    } else {
        Err(DeckError::invalid(format!("{name} must be a finite number")).at(name))
    }
}

/// Makes a fresh id `base`, `base2`, `base3`, … that `taken` doesn't contain.
fn fresh_id(base: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(base) {
        return base.to_string();
    }
    (2..).map(|n| format!("{base}{n}")).find(|c| !taken(c)).expect("infinite iterator")
}

/// Applies a JSON-merge-style patch (`null` removes a key) to a value via its
/// JSON form. Returns the patched value and the inverse patch.
fn patch<T: Serialize + DeserializeOwned>(value: &T, props: &Map<String, Value>) -> Result<(T, Map<String, Value>)> {
    let Value::Object(mut m) = serde_json::to_value(value).expect("model serialises") else {
        unreachable!("models are JSON objects")
    };
    let mut inverse = Map::new();
    for (k, v) in props {
        inverse.insert(k.clone(), m.get(k).cloned().unwrap_or(Value::Null));
        if v.is_null() {
            m.remove(k);
        } else {
            m.insert(k.clone(), v.clone());
        }
    }
    let patched = serde_json::from_value(Value::Object(m)).map_err(|e| DeckError::invalid(e.to_string()).at("props"))?;
    Ok((patched, inverse))
}

// ------------------------------------------------------------------- apply

/// Applies one op. `strict` is false when replaying inverses: they may pass
/// through a state that is briefly invalid (an empty group) on the way back
/// to a valid one.
pub fn apply_op(deck: &mut Deck, op: Op, strict: bool) -> Result<Applied> {
    match op {
        Op::AddSlide { slide, index } => {
            if deck.slides.iter().any(|s| s.id == slide.id) {
                return Err(DeckError::new(
                    ErrorCode::DuplicateId,
                    format!("slide id '{}' already exists", slide.id),
                ));
            }
            validate::check_slide(&slide, &deck.theme, "slide")?;
            let index = index.unwrap_or(deck.slides.len());
            if index > deck.slides.len() {
                return Err(DeckError::invalid(format!("index {index} is past the end ({})", deck.slides.len())).at("index"));
            }
            let id = slide.id.clone();
            deck.slides.insert(index, slide.clone());
            Ok(Applied {
                op: Op::AddSlide { slide, index: Some(index) },
                inverse: vec![Op::DeleteSlide { id: id.clone() }],
                dirty: Dirty::structure(&id),
            })
        }

        Op::DeleteSlide { id } => {
            let i = slide_index(deck, &id)?;
            if strict && deck.slides.len() == 1 {
                return Err(DeckError::new(ErrorCode::InvalidOp, "can't delete the only slide"));
            }
            let slide = deck.slides.remove(i);
            Ok(Applied {
                inverse: vec![Op::AddSlide { slide, index: Some(i) }],
                dirty: Dirty::structure(&id),
                op: Op::DeleteSlide { id },
            })
        }

        Op::MoveSlide { id, index } => {
            let from = slide_index(deck, &id)?;
            if index >= deck.slides.len() {
                return Err(DeckError::invalid(format!("index {index} is out of range")).at("index"));
            }
            let s = deck.slides.remove(from);
            deck.slides.insert(index, s);
            Ok(Applied {
                inverse: vec![Op::MoveSlide {
                    id: id.clone(),
                    index: from,
                }],
                dirty: Dirty::structure(&id),
                op: Op::MoveSlide { id, index },
            })
        }

        Op::DuplicateSlide { id, new_id, index } => {
            let from = slide_index(deck, &id)?;
            let new_id = match new_id {
                Some(n) => n,
                None => fresh_id(&format!("{id}-copy"), |c| deck.slides.iter().any(|s| s.id == c)),
            };
            if !is_valid_id(&new_id) {
                return Err(DeckError::invalid(format!("bad slide id '{new_id}'")).at("newId"));
            }
            if deck.slides.iter().any(|s| s.id == new_id) {
                return Err(DeckError::new(
                    ErrorCode::DuplicateId,
                    format!("slide id '{new_id}' already exists"),
                ));
            }
            let index = index.unwrap_or(from + 1);
            if index > deck.slides.len() {
                return Err(DeckError::invalid(format!("index {index} is past the end")).at("index"));
            }
            let mut copy = deck.slides[from].clone();
            copy.id = new_id.clone();
            deck.slides.insert(index, copy);
            Ok(Applied {
                inverse: vec![Op::DeleteSlide { id: new_id.clone() }],
                dirty: Dirty::structure(&new_id),
                op: Op::DuplicateSlide {
                    id,
                    new_id: Some(new_id),
                    index: Some(index),
                },
            })
        }

        Op::UpdateSlide { id, props } => {
            let i = slide_index(deck, &id)?;
            for k in props.keys() {
                if !matches!(k.as_str(), "background" | "notes" | "parent" | "agenda" | "sound" | "ambient") {
                    return Err(DeckError::invalid(format!(
                        "updateSlide can't change '{k}' (only background, notes, parent, agenda, sound and ambient)"
                    ))
                    .at(format!("props.{k}")));
                }
            }
            let (new, inverse) = patch(&deck.slides[i], &props)?;
            validate::check_slide(&new, &deck.theme, "slide")?;
            deck.slides[i] = new;
            Ok(Applied {
                inverse: vec![Op::UpdateSlide {
                    id: id.clone(),
                    props: inverse,
                }],
                dirty: Dirty::slide(&id),
                op: Op::UpdateSlide { id, props },
            })
        }

        Op::AddObject {
            slide,
            object,
            parent,
            index,
        } => {
            let si = slide_index(deck, &slide)?;
            validate::check_object(&object, &deck.theme, "object")?;
            let s = &mut deck.slides[si];
            let mut existing = Vec::new();
            all_ids(&s.objects, &mut existing);
            let mut incoming = Vec::new();
            all_ids(std::slice::from_ref(&object), &mut incoming);
            for (n, id) in incoming.iter().enumerate() {
                if existing.contains(id) || incoming[..n].contains(id) {
                    return Err(DeckError::new(
                        ErrorCode::DuplicateId,
                        format!("object id '{id}' already exists on slide '{slide}'"),
                    ));
                }
            }
            let parent_path = match &parent {
                Some(pid) => {
                    let p = object_path(s, pid)?;
                    if object_at(s, &p).kind != ObjectType::Group {
                        return Err(DeckError::invalid(format!("parent '{pid}' is not a group")).at("parent"));
                    }
                    p
                }
                None => vec![],
            };
            let list = list_mut(s, &parent_path);
            let index = index.unwrap_or(list.len());
            if index > list.len() {
                return Err(DeckError::invalid(format!("index {index} is past the end ({})", list.len())).at("index"));
            }
            let id = object.id.clone();
            list.insert(index, object.clone());
            Ok(Applied {
                inverse: vec![Op::DeleteObject { slide: slide.clone(), id }],
                dirty: Dirty::slide(&slide),
                op: Op::AddObject {
                    slide,
                    object,
                    parent,
                    index: Some(index),
                },
            })
        }

        Op::DeleteObject { slide, id } => {
            let si = slide_index(deck, &slide)?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let parent = parent_id(s, &path);
            let (last, parent_path) = path.split_last().expect("non-empty path");
            let list = list_mut(s, parent_path);
            if strict && parent.is_some() && list.len() == 1 {
                return Err(DeckError::new(
                    ErrorCode::InvalidOp,
                    format!("'{id}' is the last object in its group; delete or ungroup the group instead"),
                ));
            }
            let object = list.remove(*last);
            Ok(Applied {
                inverse: vec![Op::AddObject {
                    slide: slide.clone(),
                    object,
                    parent,
                    index: Some(*last),
                }],
                dirty: Dirty::slide(&slide),
                op: Op::DeleteObject { slide, id },
            })
        }

        Op::UpdateObject { slide, id, props } => {
            let si = slide_index(deck, &slide)?;
            for k in props.keys() {
                if k == "id" || k == "type" {
                    return Err(
                        DeckError::invalid(format!("'{k}' can't be changed; delete and re-add the object instead"))
                            .at(format!("props.{k}")),
                    );
                }
            }
            let theme = deck.theme.clone();
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let (new, inverse) = patch(object_at(s, &path), &props)?;
            validate::check_object(&new, &theme, "object")?;
            let old = std::mem::replace(object_at_mut(s, &path), new);
            if props.contains_key("children") {
                // New children may clash with ids elsewhere on the slide.
                if let Err(e) = validate::check_unique_ids(s, "slide") {
                    *object_at_mut(s, &path) = old;
                    return Err(e);
                }
            }
            Ok(Applied {
                inverse: vec![Op::UpdateObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    props: inverse,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::UpdateObject { slide, id, props },
            })
        }

        Op::MoveObject { slide, id, x, y } => {
            finite(x, "x")?;
            finite(y, "y")?;
            let si = slide_index(deck, &slide)?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let o = object_at_mut(s, &path);
            let (ox, oy) = (o.x, o.y);
            o.x = x;
            o.y = y;
            Ok(Applied {
                inverse: vec![Op::MoveObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    x: ox,
                    y: oy,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::MoveObject { slide, id, x, y },
            })
        }

        Op::ResizeObject { slide, id, x, y, w, h } => {
            for (v, n) in [(w, "w"), (h, "h")] {
                if !v.is_finite() || v < 0.0 {
                    return Err(DeckError::invalid(format!("{n} must be a finite number ≥ 0")).at(n));
                }
            }
            x.map(|v| finite(v, "x")).transpose()?;
            y.map(|v| finite(v, "y")).transpose()?;
            let si = slide_index(deck, &slide)?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let o = object_at_mut(s, &path);
            let inverse = if o.kind == ObjectType::Group {
                // Children get rewritten; restore them wholesale (avoids float drift).
                let mut props = Map::new();
                props.insert("x".into(), o.x.into());
                props.insert("y".into(), o.y.into());
                props.insert("w".into(), o.w.into());
                props.insert("h".into(), o.h.into());
                props.insert("children".into(), serde_json::to_value(&o.children).expect("serialises"));
                Op::UpdateObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    props,
                }
            } else {
                Op::ResizeObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    x: Some(o.x),
                    y: Some(o.y),
                    w: o.w,
                    h: o.h,
                }
            };
            let (sx, sy) = (if o.w > 0.0 { w / o.w } else { 1.0 }, if o.h > 0.0 { h / o.h } else { 1.0 });
            if let Some(children) = o.children.as_mut() {
                scale_children(children, sx, sy);
            }
            o.x = x.unwrap_or(o.x);
            o.y = y.unwrap_or(o.y);
            o.w = w;
            o.h = h;
            let (nx, ny) = (o.x, o.y);
            Ok(Applied {
                inverse: vec![inverse],
                dirty: Dirty::slide(&slide),
                op: Op::ResizeObject {
                    slide,
                    id,
                    x: Some(nx),
                    y: Some(ny),
                    w,
                    h,
                },
            })
        }

        Op::RotateObject { slide, id, rotation } => {
            if !rotation.is_finite() || !(-3600.0..=3600.0).contains(&rotation) {
                return Err(DeckError::invalid("rotation must be between -3600 and 3600").at("rotation"));
            }
            let si = slide_index(deck, &slide)?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let o = object_at_mut(s, &path);
            let old = o.rotation;
            o.rotation = rotation;
            Ok(Applied {
                inverse: vec![Op::RotateObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    rotation: old,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::RotateObject { slide, id, rotation },
            })
        }

        Op::ReorderObject { slide, id, index } => {
            let si = slide_index(deck, &slide)?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let (from, parent_path) = path.split_last().expect("non-empty");
            let list = list_mut(s, parent_path);
            if index >= list.len() {
                return Err(DeckError::invalid(format!("index {index} is out of range (0..{})", list.len() - 1)).at("index"));
            }
            let o = list.remove(*from);
            list.insert(index, o);
            Ok(Applied {
                inverse: vec![Op::ReorderObject {
                    slide: slide.clone(),
                    id: id.clone(),
                    index: *from,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::ReorderObject { slide, id, index },
            })
        }

        Op::GroupObjects { slide, ids, group_id } => group_objects(deck, slide, ids, group_id),

        Op::UngroupObjects { slide, id } => ungroup_objects(deck, slide, id),

        Op::SetText { slide, id, text } => {
            let si = slide_index(deck, &slide)?;
            validate::check_paragraphs(&text, &deck.theme, "text")?;
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let o = object_at_mut(s, &path);
            if o.kind != ObjectType::Text {
                return Err(DeckError::invalid(format!("'{id}' is not a text object")));
            }
            let old = o.text.replace(text.clone()).unwrap_or_default();
            Ok(Applied {
                inverse: vec![Op::SetText {
                    slide: slide.clone(),
                    id: id.clone(),
                    text: old,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::SetText { slide, id, text },
            })
        }

        Op::SetTheme { theme } => {
            validate::check_theme(&theme)?;
            let old = std::mem::replace(&mut deck.theme, theme.clone());
            // Every theme reference in the deck must still resolve.
            if let Err(e) = validate::check_deck(deck) {
                deck.theme = old;
                return Err(DeckError::invalid(format!("the new theme breaks the deck: {}", e.message)).at(e.path.unwrap_or_default()));
            }
            Ok(Applied {
                op: Op::SetTheme { theme },
                inverse: vec![Op::SetTheme { theme: old }],
                dirty: Dirty {
                    slides: deck.slides.iter().map(|s| s.id.clone()).collect(),
                    structure: false,
                    theme: true,
                },
            })
        }

        Op::SetNavigation { navigation } => {
            let old = std::mem::replace(&mut deck.navigation, navigation);
            Ok(Applied {
                op: Op::SetNavigation { navigation },
                inverse: vec![Op::SetNavigation { navigation: old }],
                dirty: Dirty::default(),
            })
        }

        Op::SetTransition { slide, transition } => {
            let si = slide_index(deck, &slide)?;
            if let Some(t) = &transition {
                validate::check_transition(t, "transition")?;
            }
            let old = std::mem::replace(&mut deck.slides[si].transition, transition.clone());
            Ok(Applied {
                inverse: vec![Op::SetTransition {
                    slide: slide.clone(),
                    transition: old,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::SetTransition { slide, transition },
            })
        }

        Op::SetAnimation {
            slide,
            id,
            slot,
            animation,
        } => {
            let si = slide_index(deck, &slide)?;
            if let Some(a) = &animation {
                validate::check_animation(a, "animation")?;
            }
            let s = &mut deck.slides[si];
            let path = object_path(s, &id)?;
            let o = object_at_mut(s, &path);
            let field = match slot {
                AnimationSlot::Enter => &mut o.enter,
                AnimationSlot::Exit => &mut o.exit,
                AnimationSlot::Emphasis => &mut o.emphasis,
            };
            let old = std::mem::replace(field, animation.clone());
            Ok(Applied {
                inverse: vec![Op::SetAnimation {
                    slide: slide.clone(),
                    id: id.clone(),
                    slot,
                    animation: old,
                }],
                dirty: Dirty::slide(&slide),
                op: Op::SetAnimation {
                    slide,
                    id,
                    slot,
                    animation,
                },
            })
        }
    }
}

/// Scales children (in group-local space) by (sx, sy), recursing into nested groups.
fn scale_children(children: &mut [Object], sx: f64, sy: f64) {
    for c in children {
        c.x *= sx;
        c.y *= sy;
        let (cw, ch) = (c.w * sx, c.h * sy);
        let (csx, csy) = (if c.w > 0.0 { cw / c.w } else { 1.0 }, if c.h > 0.0 { ch / c.h } else { 1.0 });
        c.w = cw;
        c.h = ch;
        if let Some(gc) = c.children.as_mut() {
            scale_children(gc, csx, csy);
        }
    }
}

fn group_objects(deck: &mut Deck, slide: String, ids: Vec<String>, group_id: Option<String>) -> Result<Applied> {
    let si = slide_index(deck, &slide)?;
    let s = &mut deck.slides[si];
    if ids.len() < 2 {
        return Err(DeckError::invalid("groupObjects needs at least two ids").at("ids"));
    }
    // All members must exist and share one parent.
    let mut paths = Vec::new();
    for (n, id) in ids.iter().enumerate() {
        if ids[..n].contains(id) {
            return Err(DeckError::invalid(format!("'{id}' is listed twice")).at("ids"));
        }
        paths.push(object_path(s, id)?);
    }
    let parent_path = paths[0][..paths[0].len() - 1].to_vec();
    if paths.iter().any(|p| p[..p.len() - 1] != parent_path[..]) {
        return Err(DeckError::new(ErrorCode::InvalidOp, "objects to group must share the same parent"));
    }
    let mut existing = Vec::new();
    all_ids(&s.objects, &mut existing);
    let group_id = match group_id {
        Some(g) => g,
        None => fresh_id("group", |c| existing.iter().any(|e| e == c)),
    };
    if !is_valid_id(&group_id) {
        return Err(DeckError::invalid(format!("bad id '{group_id}'")).at("groupId"));
    }
    if existing.contains(&group_id) {
        return Err(DeckError::new(
            ErrorCode::DuplicateId,
            format!("object id '{group_id}' already exists"),
        ));
    }
    let parent = parent_id(s, &paths[0]);

    // Members in back-to-front order, with their original indices.
    let mut idx: Vec<usize> = paths.iter().map(|p| *p.last().expect("non-empty")).collect();
    idx.sort_unstable();
    let list = list_mut(s, &parent_path);
    let members: Vec<(usize, Object)> = idx.iter().map(|&i| (i, list[i].clone())).collect();
    for &i in idx.iter().rev() {
        list.remove(i);
    }

    // The group's box is the union of the members' rotated bounds.
    let bounds = members
        .iter()
        .map(|(_, o)| aabb(o))
        .reduce(|a, b| a.union(&b))
        .expect("≥ 2 members");
    let children = members
        .iter()
        .map(|(_, o)| {
            let mut c = o.clone();
            c.x -= bounds.x;
            c.y -= bounds.y;
            c
        })
        .collect();
    let mut group = Object::new(&group_id, ObjectType::Group, bounds.x, bounds.y, bounds.w, bounds.h);
    group.children = Some(children);
    // The group takes the z-position of its topmost member.
    let at = idx.last().expect("non-empty") - (idx.len() - 1);
    list.insert(at, group);

    let mut inverse = vec![Op::DeleteObject {
        slide: slide.clone(),
        id: group_id.clone(),
    }];
    for (i, o) in members {
        inverse.push(Op::AddObject {
            slide: slide.clone(),
            object: o,
            parent: parent.clone(),
            index: Some(i),
        });
    }
    Ok(Applied {
        inverse,
        dirty: Dirty::slide(&slide),
        op: Op::GroupObjects {
            slide,
            ids,
            group_id: Some(group_id),
        },
    })
}

fn ungroup_objects(deck: &mut Deck, slide: String, id: String) -> Result<Applied> {
    let si = slide_index(deck, &slide)?;
    let s = &mut deck.slides[si];
    let path = object_path(s, &id)?;
    let group = object_at(s, &path).clone();
    if group.kind != ObjectType::Group {
        return Err(DeckError::invalid(format!("'{id}' is not a group")));
    }
    let parent = parent_id(s, &path);
    let (at, parent_path) = path.split_last().expect("non-empty");
    let (gcx, gcy) = (group.x + group.w / 2.0, group.y + group.h / 2.0);

    // Bake the group's transform into each child so nothing moves on screen:
    // the child's centre (group-local) is offset by the group origin, then
    // rotated about the group centre; rotation adds and opacity multiplies.
    let children: Vec<Object> = group
        .children
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|mut c| {
            let (lcx, lcy) = (group.x + c.x + c.w / 2.0, group.y + c.y + c.h / 2.0);
            let (ncx, ncy) = rotate_point(lcx, lcy, gcx, gcy, group.rotation);
            c.x = ncx - c.w / 2.0;
            c.y = ncy - c.h / 2.0;
            c.rotation += group.rotation;
            c.opacity *= group.opacity;
            c.hidden |= group.hidden;
            c.locked |= group.locked;
            c
        })
        .collect();

    let list = list_mut(s, parent_path);
    list.remove(*at);
    let mut inverse = Vec::new();
    for (n, c) in children.into_iter().enumerate() {
        inverse.push(Op::DeleteObject {
            slide: slide.clone(),
            id: c.id.clone(),
        });
        list.insert(at + n, c);
    }
    inverse.push(Op::AddObject {
        slide: slide.clone(),
        object: group,
        parent,
        index: Some(*at),
    });
    Ok(Applied {
        inverse,
        dirty: Dirty::slide(&slide),
        op: Op::UngroupObjects { slide, id },
    })
}

/// The object box as a Rect (unrotated), for callers that need it.
pub fn object_rect(o: &Object) -> Rect {
    Rect::new(o.x, o.y, o.w, o.h)
}
