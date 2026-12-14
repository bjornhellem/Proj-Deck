//! deck-core: document model, operations, undo/redo and geometry for the
//! `deck/0.1` presentation format. See `docs/ARCHITECTURE.md`.

pub mod easing;
pub mod engine;
pub mod error;
pub mod geometry;
pub mod json;
pub mod model;
pub mod morph;
pub mod ops;
pub mod ordered_map;
pub mod validate;

#[cfg(target_arch = "wasm32")]
mod wasm;

pub use engine::{ChangeSet, Engine};
pub use error::{DeckError, ErrorCode};
pub use model::*;
pub use ops::{AnimationSlot, Op};
