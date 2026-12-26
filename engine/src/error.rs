use std::fmt;

/// Errors the CLI can report. Each variant maps to a stable process exit code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    /// Bad arguments or unsafe paths requested by the caller (exit 2).
    Usage(String),
    /// Input rejected before processing: symlink, non-regular file, too large (exit 3).
    InputRejected(String),
    /// Input is malformed for the static passes (exit 4).
    Malformed(String),
    /// Output would exceed the output cap (exit 4).
    OutputTooLarge(usize),
    /// Filesystem failure while reading or writing (exit 5).
    Io(String),
}

impl EngineError {
    pub fn exit_code(&self) -> u8 {
        match self {
            EngineError::Usage(_) => 2,
            EngineError::InputRejected(_) => 3,
            EngineError::Malformed(_) | EngineError::OutputTooLarge(_) => 4,
            EngineError::Io(_) => 5,
        }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            EngineError::Usage(m) => write!(f, "usage: {m}"),
            EngineError::InputRejected(m) => write!(f, "input rejected: {m}"),
            EngineError::Malformed(m) => write!(f, "malformed input: {m}"),
            EngineError::OutputTooLarge(n) => write!(f, "output too large ({n} bytes)"),
            EngineError::Io(m) => write!(f, "I/O error: {m}"),
        }
    }
}

impl std::error::Error for EngineError {}
