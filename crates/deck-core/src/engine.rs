//! The engine: a document plus its undo/redo history.
//!
//! - `apply(batch)` is atomic: if any op fails, the ones before it are rolled
//!   back and the document is unchanged.
//! - Each successful `apply` outside a transaction is one undo step.
//! - `begin()` … `commit()` groups many applies into one undo step. Inside a
//!   transaction, repeated move/resize/rotate ops on the same object coalesce
//!   (first inverse, last op), so a drag of any length stays small.

use serde::Serialize;

use crate::error::{DeckError, ErrorCode, Result};
use crate::json;
use crate::model::{Deck, Slide};
use crate::ops::{apply_op, Dirty, Op};
use crate::validate;

/// One undo step.
#[derive(Clone, Debug, Default)]
struct Entry {
    ops: Vec<Op>,
    /// `inverses[i]` undoes `ops[i]`.
    inverses: Vec<Vec<Op>>,
    dirty: Dirty,
}

/// What changed, returned by every mutating call.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSet {
    /// Document revision after the change (increments on every change).
    pub rev: u64,
    #[serde(flatten)]
    pub dirty: Dirty,
    /// The normalised ops that were applied (ids filled in etc.).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ops: Vec<Op>,
}

pub struct Engine {
    deck: Deck,
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    tx: Option<Entry>,
    rev: u64,
}

/// Ops that set absolute values on one object and can be merged in a transaction.
fn coalesce_key(op: &Op) -> Option<(u8, &str, &str)> {
    match op {
        Op::MoveObject { slide, id, .. } => Some((0, slide, id)),
        Op::ResizeObject { slide, id, .. } => Some((1, slide, id)),
        Op::RotateObject { slide, id, .. } => Some((2, slide, id)),
        _ => None,
    }
}

impl Engine {
    pub fn new(deck: Deck) -> Result<Engine> {
        validate::check_deck(&deck)?;
        Ok(Engine {
            deck,
            undo: vec![],
            redo: vec![],
            tx: None,
            rev: 0,
        })
    }

    /// Parses and validates a `deck.json` document.
    pub fn load(json: &str) -> Result<Engine> {
        let deck: Deck = serde_json::from_str(json).map_err(|e| DeckError::new(ErrorCode::Parse, e.to_string()))?;
        Engine::new(deck)
    }

    pub fn deck(&self) -> &Deck {
        &self.deck
    }

    pub fn slide(&self, id: &str) -> Option<&Slide> {
        self.deck.slides.iter().find(|s| s.id == id)
    }

    pub fn rev(&self) -> u64 {
        self.rev
    }

    /// Canonical, pretty-printed `deck.json`.
    pub fn to_json(&self) -> String {
        json::to_pretty(&self.deck)
    }

    /// Parses a JSON array of ops (or a single op) and applies them as one batch.
    pub fn apply_json(&mut self, ops: &str) -> Result<ChangeSet> {
        let value: serde_json::Value = serde_json::from_str(ops).map_err(|e| DeckError::new(ErrorCode::Parse, e.to_string()))?;
        let list = match value {
            serde_json::Value::Array(a) => a,
            v => vec![v],
        };
        let mut parsed = Vec::with_capacity(list.len());
        for (i, v) in list.into_iter().enumerate() {
            let op: Op = serde_json::from_value(v).map_err(|e| DeckError {
                code: ErrorCode::Parse,
                message: e.to_string(),
                op_index: Some(i),
                path: None,
            })?;
            parsed.push(op);
        }
        self.apply(parsed)
    }

    /// Applies a batch of ops atomically.
    pub fn apply(&mut self, ops: Vec<Op>) -> Result<ChangeSet> {
        let mut done_ops = Vec::with_capacity(ops.len());
        let mut done_inv = Vec::with_capacity(ops.len());
        let mut dirty = Dirty::default();
        for (i, op) in ops.into_iter().enumerate() {
            match apply_op(&mut self.deck, op, true) {
                Ok(a) => {
                    dirty.merge(&a.dirty);
                    done_ops.push(a.op);
                    done_inv.push(a.inverse);
                }
                Err(mut e) => {
                    // Roll back what this batch already did, newest first.
                    for inv in done_inv.iter().rev() {
                        self.replay(inv.clone());
                    }
                    e.op_index = Some(i);
                    return Err(e);
                }
            }
        }
        if done_ops.is_empty() {
            return Ok(ChangeSet {
                rev: self.rev,
                ..Default::default()
            });
        }
        self.rev += 1;
        self.redo.clear();
        let entry = Entry {
            ops: done_ops.clone(),
            inverses: done_inv,
            dirty: dirty.clone(),
        };
        match &mut self.tx {
            Some(tx) => Self::merge_into(tx, entry),
            None => self.undo.push(entry),
        }
        Ok(ChangeSet {
            rev: self.rev,
            dirty,
            ops: done_ops,
        })
    }

    fn merge_into(tx: &mut Entry, entry: Entry) {
        tx.dirty.merge(&entry.dirty);
        for (op, inv) in entry.ops.into_iter().zip(entry.inverses) {
            let existing = coalesce_key(&op).and_then(|k| tx.ops.iter().position(|o| coalesce_key(o) == Some(k)));
            match existing {
                // Keep the first inverse (the state before the gesture), take the latest op.
                Some(pos) => tx.ops[pos] = op,
                None => {
                    tx.ops.push(op);
                    tx.inverses.push(inv);
                }
            }
        }
    }

    /// Applies ops that are known to be valid (inverses, redo). A failure here is a bug.
    fn replay(&mut self, ops: Vec<Op>) -> Dirty {
        let mut dirty = Dirty::default();
        for op in ops {
            let desc = format!("{op:?}");
            let a = apply_op(&mut self.deck, op, false).unwrap_or_else(|e| panic!("replaying {desc} failed: {e}"));
            dirty.merge(&a.dirty);
        }
        dirty
    }

    /// Starts grouping applies into one undo step. Nested calls are ignored.
    pub fn begin(&mut self) {
        if self.tx.is_none() {
            self.tx = Some(Entry::default());
        }
    }

    /// Ends the transaction, recording it as one undo step (if it changed anything).
    pub fn commit(&mut self) {
        if let Some(tx) = self.tx.take() {
            if !tx.ops.is_empty() {
                self.undo.push(tx);
            }
        }
    }

    /// Ends the transaction and reverts everything it did (e.g. Esc during a drag).
    pub fn cancel(&mut self) -> ChangeSet {
        let Some(tx) = self.tx.take() else {
            return ChangeSet {
                rev: self.rev,
                ..Default::default()
            };
        };
        if tx.ops.is_empty() {
            return ChangeSet {
                rev: self.rev,
                ..Default::default()
            };
        }
        let dirty = self.undo_entry(&tx);
        self.rev += 1;
        ChangeSet {
            rev: self.rev,
            dirty,
            ops: vec![],
        }
    }

    pub fn in_transaction(&self) -> bool {
        self.tx.is_some()
    }

    fn undo_entry(&mut self, e: &Entry) -> Dirty {
        let mut dirty = e.dirty.clone();
        for inv in e.inverses.iter().rev() {
            dirty.merge(&self.replay(inv.clone()));
        }
        dirty
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty() || self.tx.as_ref().is_some_and(|t| !t.ops.is_empty())
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn undo(&mut self) -> Option<ChangeSet> {
        self.commit();
        let e = self.undo.pop()?;
        let dirty = self.undo_entry(&e);
        self.redo.push(e);
        self.rev += 1;
        Some(ChangeSet {
            rev: self.rev,
            dirty,
            ops: vec![],
        })
    }

    pub fn redo(&mut self) -> Option<ChangeSet> {
        self.commit();
        let e = self.redo.pop()?;
        let mut dirty = self.replay(e.ops.clone());
        dirty.merge(&e.dirty);
        self.undo.push(e);
        self.rev += 1;
        Some(ChangeSet {
            rev: self.rev,
            dirty,
            ops: vec![],
        })
    }
}
