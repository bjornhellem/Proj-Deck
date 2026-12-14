//! Structured errors returned by loading and by operations.

use serde::Serialize;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    /// The input is not valid JSON or doesn't match the expected shape.
    Parse,
    /// A slide or object id doesn't exist.
    NotFound,
    /// An id is already in use.
    DuplicateId,
    /// A value is out of range or malformed.
    InvalidValue,
    /// The operation makes no sense in the current state (e.g. deleting the last slide).
    InvalidOp,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckError {
    pub code: ErrorCode,
    pub message: String,
    /// Index of the failing op inside a batch.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub op_index: Option<usize>,
    /// Where the problem is, e.g. `slides[0].objects[2].fill` or `props.opacity`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl DeckError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        DeckError {
            code,
            message: message.into(),
            op_index: None,
            path: None,
        }
    }
    pub fn at(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }
    pub fn not_found(what: &str, id: &str) -> Self {
        Self::new(ErrorCode::NotFound, format!("{what} '{id}' not found"))
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidValue, message)
    }
}

impl fmt::Display for DeckError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)?;
        if let Some(p) = &self.path {
            write!(f, " (at {p})")?;
        }
        if let Some(i) = self.op_index {
            write!(f, " [op {i}]")?;
        }
        Ok(())
    }
}

impl std::error::Error for DeckError {}

pub type Result<T> = std::result::Result<T, DeckError>;
