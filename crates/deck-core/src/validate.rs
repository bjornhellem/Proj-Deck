//! Semantic validation. Mirrors the JSON Schema's value rules and adds what a
//! schema can't express: unique ids, existing theme references, and which
//! fields each object type may use.

use std::collections::HashSet;

use crate::error::{DeckError, ErrorCode, Result};
use crate::model::*;

pub fn is_valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() => {}
        _ => return false,
    }
    id.len() <= 64 && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn is_hex_color(s: &str) -> bool {
    let Some(hex) = s.strip_prefix('#') else { return false };
    (hex.len() == 6 || hex.len() == 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// Checks a colour value: a hex colour, or `theme.<name>` where the theme defines `name`.
pub fn check_color(value: &str, theme: &Theme, path: &str) -> Result<()> {
    if is_hex_color(value) {
        return Ok(());
    }
    if let Some(name) = value.strip_prefix("theme.") {
        if !is_valid_id(name) {
            return Err(DeckError::invalid(format!("bad theme colour reference '{value}'")).at(path));
        }
        if !theme.colors.contains_key(name) {
            return Err(DeckError::invalid(format!("theme has no colour '{name}'")).at(path));
        }
        return Ok(());
    }
    Err(DeckError::invalid(format!("'{value}' is not a colour (use #rrggbb, #rrggbbaa or theme.<name>)")).at(path))
}

fn check_font(value: &str, theme: &Theme, path: &str) -> Result<()> {
    if value.is_empty() || value.len() > 128 {
        return Err(DeckError::invalid("font name must be 1–128 characters").at(path));
    }
    if let Some(name) = value.strip_prefix("theme.") {
        if !theme.fonts.contains_key(name) {
            return Err(DeckError::invalid(format!("theme has no font '{name}'")).at(path));
        }
    }
    Ok(())
}

fn range(v: f64, min: f64, max: f64, what: &str, path: &str) -> Result<()> {
    if !v.is_finite() || v < min || v > max {
        return Err(DeckError::invalid(format!("{what} must be between {min} and {max}, got {v}")).at(path));
    }
    Ok(())
}

fn positive(v: f64, max: f64, what: &str, path: &str) -> Result<()> {
    if !v.is_finite() || v <= 0.0 || v > max {
        return Err(DeckError::invalid(format!("{what} must be > 0 and ≤ {max}, got {v}")).at(path));
    }
    Ok(())
}

pub fn check_theme(theme: &Theme) -> Result<()> {
    for req in ["bg", "fg"] {
        if !theme.colors.contains_key(req) {
            return Err(DeckError::invalid(format!("theme.colors.{req} is required")).at("theme.colors"));
        }
    }
    if !theme.fonts.contains_key("body") {
        return Err(DeckError::invalid("theme.fonts.body is required").at("theme.fonts"));
    }
    for (k, v) in theme.colors.iter() {
        if !is_valid_id(k) {
            return Err(DeckError::invalid(format!("bad theme colour name '{k}'")).at("theme.colors"));
        }
        if !is_hex_color(v) {
            return Err(DeckError::invalid(format!("theme colours must be hex, got '{v}'")).at(format!("theme.colors.{k}")));
        }
    }
    for (k, v) in theme.fonts.iter() {
        if !is_valid_id(k) {
            return Err(DeckError::invalid(format!("bad theme font name '{k}'")).at("theme.fonts"));
        }
        if v.is_empty() || v.len() > 128 {
            return Err(DeckError::invalid("font name must be 1–128 characters").at(format!("theme.fonts.{k}")));
        }
    }
    Ok(())
}

pub fn check_transition(t: &Transition, path: &str) -> Result<()> {
    if let Some(d) = t.duration {
        positive(d, 10.0, "transition duration", &format!("{path}.duration"))?;
    }
    Ok(())
}

pub fn check_animation(a: &Animation, path: &str) -> Result<()> {
    if let Some(d) = a.delay {
        range(d, 0.0, 60.0, "delay", &format!("{path}.delay"))?;
    }
    if let Some(d) = a.duration {
        positive(d, 60.0, "duration", &format!("{path}.duration"))?;
    }
    Ok(())
}

pub fn check_paragraphs(text: &[Paragraph], theme: &Theme, path: &str) -> Result<()> {
    for (pi, p) in text.iter().enumerate() {
        let pp = format!("{path}[{pi}]");
        if let Some(l) = p.level {
            if l > 8 {
                return Err(DeckError::invalid("level must be 0–8").at(format!("{pp}.level")));
            }
        }
        if let Some(v) = p.line_height {
            range(v, 0.5, 4.0, "lineHeight", &format!("{pp}.lineHeight"))?;
        }
        if let Some(v) = p.space_before {
            range(v, 0.0, f64::MAX, "spaceBefore", &format!("{pp}.spaceBefore"))?;
        }
        if let Some(v) = p.space_after {
            range(v, 0.0, f64::MAX, "spaceAfter", &format!("{pp}.spaceAfter"))?;
        }
        for (ri, r) in p.runs.iter().enumerate() {
            let rp = format!("{pp}.runs[{ri}]");
            if let Some(f) = &r.font {
                check_font(f, theme, &format!("{rp}.font"))?;
            }
            if let Some(s) = r.size {
                positive(s, 2000.0, "size", &format!("{rp}.size"))?;
            }
            if let Some(wt) = r.weight {
                if !(100..=900).contains(&wt) || wt % 100 != 0 {
                    return Err(DeckError::invalid("weight must be 100, 200, … 900").at(format!("{rp}.weight")));
                }
            }
            if let Some(c) = &r.color {
                check_color(c, theme, &format!("{rp}.color"))?;
            }
        }
    }
    Ok(())
}

/// Which optional fields each object type may carry.
fn allowed_fields(kind: ObjectType) -> &'static [&'static str] {
    use ObjectType::*;
    match kind {
        Rect => &["radius", "fill", "stroke", "strokeWidth"],
        Ellipse => &["fill", "stroke", "strokeWidth"],
        Path => &["fill", "stroke", "strokeWidth", "d"],
        Text => &["verticalAlign", "text"],
        Image => &["src", "crop", "radius"],
        Video => &["src", "poster", "autoplay", "loop", "muted"],
        Embed => &["url", "fallbackImage"],
        Group => &["children"],
        Table => &[
            "fill",
            "stroke",
            "strokeWidth",
            "radius",
            "rows",
            "header",
            "source",
            "fontSize",
            "textColor",
        ],
    }
}

fn present_type_fields(o: &Object) -> Vec<&'static str> {
    let mut v = Vec::new();
    macro_rules! has {
        ($field:ident, $name:literal) => {
            if o.$field.is_some() {
                v.push($name);
            }
        };
    }
    has!(radius, "radius");
    has!(fill, "fill");
    has!(stroke, "stroke");
    has!(stroke_width, "strokeWidth");
    has!(d, "d");
    has!(vertical_align, "verticalAlign");
    has!(text, "text");
    has!(src, "src");
    has!(crop, "crop");
    has!(poster, "poster");
    has!(autoplay, "autoplay");
    has!(looped, "loop");
    has!(muted, "muted");
    has!(url, "url");
    has!(fallback_image, "fallbackImage");
    has!(children, "children");
    has!(rows, "rows");
    has!(header, "header");
    has!(source, "source");
    has!(font_size, "fontSize");
    has!(text_color, "textColor");
    v
}

/// Checks one object (and, for groups, its children) against the theme.
/// Does not check id uniqueness; see `check_unique_ids`.
pub fn check_object(o: &Object, theme: &Theme, path: &str) -> Result<()> {
    if !is_valid_id(&o.id) {
        return Err(DeckError::invalid(format!(
            "bad id '{}': must start with a letter and contain only letters, digits, '_' or '-' (max 64)",
            o.id
        ))
        .at(format!("{path}.id")));
    }
    let allowed = allowed_fields(o.kind);
    for f in present_type_fields(o) {
        if !allowed.contains(&f) {
            return Err(
                DeckError::invalid(format!("'{f}' is not allowed on a {:?} object", o.kind).to_lowercase()).at(format!("{path}.{f}")),
            );
        }
    }
    for (v, name) in [(o.x, "x"), (o.y, "y")] {
        if !v.is_finite() {
            return Err(DeckError::invalid(format!("{name} must be a finite number")).at(format!("{path}.{name}")));
        }
    }
    range(o.w, 0.0, f64::MAX, "w", &format!("{path}.w"))?;
    range(o.h, 0.0, f64::MAX, "h", &format!("{path}.h"))?;
    range(o.rotation, -3600.0, 3600.0, "rotation", &format!("{path}.rotation"))?;
    range(o.opacity, 0.0, 1.0, "opacity", &format!("{path}.opacity"))?;
    if let Some(r) = o.radius {
        range(r, 0.0, f64::MAX, "radius", &format!("{path}.radius"))?;
    }
    if let Some(c) = &o.fill {
        check_color(c, theme, &format!("{path}.fill"))?;
    }
    if let Some(c) = &o.stroke {
        check_color(c, theme, &format!("{path}.stroke"))?;
    }
    if let Some(sw) = o.stroke_width {
        range(sw, 0.0, 1000.0, "strokeWidth", &format!("{path}.strokeWidth"))?;
    }
    let require = |present: bool, field: &str| -> Result<()> {
        if present {
            Ok(())
        } else {
            Err(DeckError::invalid(format!("a {:?} object needs '{field}'", o.kind).to_lowercase()).at(format!("{path}.{field}")))
        }
    };
    match o.kind {
        ObjectType::Path => {
            require(o.d.is_some(), "d")?;
            if o.d.as_deref() == Some("") {
                return Err(DeckError::invalid("path data must not be empty").at(format!("{path}.d")));
            }
        }
        ObjectType::Text => require(o.text.is_some(), "text")?,
        ObjectType::Image | ObjectType::Video => require(o.src.as_deref().is_some_and(|s| !s.is_empty()), "src")?,
        ObjectType::Embed => {
            require(o.url.is_some(), "url")?;
            let url = o.url.as_deref().unwrap_or("");
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err(DeckError::invalid("embed url must start with http:// or https://").at(format!("{path}.url")));
            }
        }
        ObjectType::Group => {
            require(o.children.as_ref().is_some_and(|c| !c.is_empty()), "children")?;
        }
        ObjectType::Table => {
            require(o.rows.as_ref().is_some_and(|r| !r.is_empty()), "rows")?;
            let rows = o.rows.as_deref().unwrap_or_default();
            if rows.len() > 200 || rows.iter().any(|r| r.len() > 30) {
                return Err(DeckError::invalid("a table can have at most 200 rows and 30 columns").at(format!("{path}.rows")));
            }
            if rows.iter().flatten().any(|c| c.chars().count() > 1000) {
                return Err(DeckError::invalid("table cells can hold at most 1000 characters").at(format!("{path}.rows")));
            }
            if let Some(fs) = o.font_size {
                positive(fs, 400.0, "fontSize", &format!("{path}.fontSize"))?;
            }
            if let Some(c) = &o.text_color {
                check_color(c, theme, &format!("{path}.textColor"))?;
            }
        }
        _ => {}
    }
    if let Some(text) = &o.text {
        check_paragraphs(text, theme, &format!("{path}.text"))?;
    }
    if let Some(c) = &o.crop {
        let cp = format!("{path}.crop");
        range(c.x, 0.0, 1.0, "crop.x", &cp)?;
        range(c.y, 0.0, 1.0, "crop.y", &cp)?;
        positive(c.w, 1.0, "crop.w", &cp)?;
        positive(c.h, 1.0, "crop.h", &cp)?;
    }
    for (a, name) in [(&o.enter, "enter"), (&o.exit, "exit"), (&o.emphasis, "emphasis")] {
        if let Some(a) = a {
            check_animation(a, &format!("{path}.{name}"))?;
        }
    }
    if let Some(children) = &o.children {
        for (i, c) in children.iter().enumerate() {
            check_object(c, theme, &format!("{path}.children[{i}]"))?;
        }
    }
    Ok(())
}

/// Object ids must be unique within a slide, counting group children.
pub fn check_unique_ids(slide: &Slide, path: &str) -> Result<()> {
    fn walk(objs: &[Object], seen: &mut HashSet<String>, path: &str) -> Result<()> {
        for (i, o) in objs.iter().enumerate() {
            if !seen.insert(o.id.clone()) {
                return Err(
                    DeckError::new(ErrorCode::DuplicateId, format!("object id '{}' is used twice on this slide", o.id))
                        .at(format!("{path}[{i}].id")),
                );
            }
            if let Some(c) = &o.children {
                walk(c, seen, &format!("{path}[{i}].children"))?;
            }
        }
        Ok(())
    }
    walk(&slide.objects, &mut HashSet::new(), &format!("{path}.objects"))
}

pub fn check_slide(slide: &Slide, theme: &Theme, path: &str) -> Result<()> {
    if !is_valid_id(&slide.id) {
        return Err(DeckError::invalid(format!("bad slide id '{}'", slide.id)).at(format!("{path}.id")));
    }
    if let Some(bg) = &slide.background {
        check_color(bg, theme, &format!("{path}.background"))?;
    }
    if let Some(t) = &slide.transition {
        check_transition(t, &format!("{path}.transition"))?;
    }
    // A parent that doesn't exist (or comes later) only makes the slide top level when
    // presenting, so deleting or moving slides never breaks a deck; just reject nonsense.
    if let Some(p) = &slide.parent {
        if !is_valid_id(p) || *p == slide.id {
            return Err(DeckError::invalid(format!("bad parent '{p}' (an earlier slide's id)")).at(format!("{path}.parent")));
        }
    }
    if let Some(snd) = &slide.sound {
        if snd.src.is_empty() || snd.src.len() > 2048 {
            return Err(DeckError::invalid("sound src must be 1–2048 characters").at(format!("{path}.sound.src")));
        }
        if let Some(v) = snd.volume {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(DeckError::invalid(format!("sound volume must be 0–1, got {v}")).at(format!("{path}.sound.volume")));
            }
        }
    }
    if let Some(a) = &slide.ambient {
        if let Some(c) = &a.color {
            check_color(c, theme, &format!("{path}.ambient.color"))?;
        }
        if let Some(n) = a.count {
            if !(1..=40).contains(&n) {
                return Err(DeckError::invalid(format!("ambient count must be 1–40, got {n}")).at(format!("{path}.ambient.count")));
            }
        }
        if let Some(s) = a.speed {
            positive(s, 10.0, "ambient speed", &format!("{path}.ambient.speed"))?;
        }
    }
    for (i, o) in slide.objects.iter().enumerate() {
        check_object(o, theme, &format!("{path}.objects[{i}]"))?;
    }
    check_unique_ids(slide, path)
}

pub fn check_deck(deck: &Deck) -> Result<()> {
    if deck.format != FORMAT {
        return Err(DeckError::invalid(format!("unsupported format '{}', expected '{FORMAT}'", deck.format)).at("format"));
    }
    for (v, n) in [(deck.size.w, "w"), (deck.size.h, "h")] {
        if !(1..=10000).contains(&v) {
            return Err(DeckError::invalid("size must be 1–10000").at(format!("size.{n}")));
        }
    }
    check_theme(&deck.theme)?;
    if deck.slides.is_empty() {
        return Err(DeckError::invalid("a deck needs at least one slide").at("slides"));
    }
    let mut ids = HashSet::new();
    for (i, s) in deck.slides.iter().enumerate() {
        check_slide(s, &deck.theme, &format!("slides[{i}]"))?;
        if !ids.insert(s.id.as_str()) {
            return Err(DeckError::new(ErrorCode::DuplicateId, format!("slide id '{}' is used twice", s.id)).at(format!("slides[{i}].id")));
        }
    }
    Ok(())
}
