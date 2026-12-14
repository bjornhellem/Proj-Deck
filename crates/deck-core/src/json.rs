//! Canonical JSON output: 2-space pretty printing, and whole numbers written
//! without a trailing ".0" (serde_json writes `1000.0` for an f64 by default,
//! which makes files noisier to read and diff).

use serde::Serialize;
use serde_json::ser::{Formatter, PrettyFormatter};
use std::io::{self, Write};

struct DeckFormatter<'a>(PrettyFormatter<'a>);

impl Formatter for DeckFormatter<'_> {
    fn write_f64<W: ?Sized + Write>(&mut self, w: &mut W, value: f64) -> io::Result<()> {
        // Integral values that fit exactly in an i64 are written as integers.
        if value.fract() == 0.0 && value.abs() < 9.0e15 {
            write!(w, "{}", value as i64)
        } else {
            self.0.write_f64(w, value)
        }
    }

    // Everything below just delegates to the pretty printer.
    fn begin_array<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.begin_array(w)
    }
    fn end_array<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.end_array(w)
    }
    fn begin_array_value<W: ?Sized + Write>(&mut self, w: &mut W, first: bool) -> io::Result<()> {
        self.0.begin_array_value(w, first)
    }
    fn end_array_value<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.end_array_value(w)
    }
    fn begin_object<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.begin_object(w)
    }
    fn end_object<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.end_object(w)
    }
    fn begin_object_key<W: ?Sized + Write>(&mut self, w: &mut W, first: bool) -> io::Result<()> {
        self.0.begin_object_key(w, first)
    }
    fn begin_object_value<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.begin_object_value(w)
    }
    fn end_object_value<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.0.end_object_value(w)
    }
}

/// Serialise in the canonical, human-friendly format (ends with a newline).
pub fn to_pretty<T: Serialize>(value: &T) -> String {
    let mut out = Vec::new();
    let mut ser = serde_json::Serializer::with_formatter(&mut out, DeckFormatter(PrettyFormatter::with_indent(b"  ")));
    value.serialize(&mut ser).expect("model types always serialise");
    out.push(b'\n');
    String::from_utf8(out).expect("serde_json writes UTF-8")
}

/// Compact serialisation (for the WASM boundary). Also integer-friendly.
pub fn to_compact<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).expect("model types always serialise")
}
