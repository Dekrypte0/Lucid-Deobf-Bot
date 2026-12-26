//! File-safety checks for untrusted inputs and engine outputs.

use crate::error::EngineError;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path};

/// Default input cap (8 MiB). The CLI may lower it, never raise it above `HARD_MAX_INPUT_BYTES`.
pub const DEFAULT_MAX_INPUT_BYTES: u64 = 8 * 1024 * 1024;
/// Absolute ceiling for `--max-bytes`.
pub const HARD_MAX_INPUT_BYTES: u64 = 64 * 1024 * 1024;
/// Output cap (32 MiB). Writes beyond this are refused.
pub const MAX_OUTPUT_BYTES: usize = 32 * 1024 * 1024;

/// Reads a regular, non-symlink file no larger than `max_bytes`.
pub fn read_input(path: &Path, max_bytes: u64) -> Result<Vec<u8>, EngineError> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| EngineError::InputRejected(format!("cannot stat input: {e}")))?;
    if meta.file_type().is_symlink() {
        return Err(EngineError::InputRejected(
            "input is a symbolic link; refusing to follow it".into(),
        ));
    }
    if !meta.is_file() {
        return Err(EngineError::InputRejected(
            "input is not a regular file".into(),
        ));
    }
    if meta.len() > max_bytes {
        return Err(EngineError::InputRejected(format!(
            "input is {} bytes, limit is {max_bytes}",
            meta.len()
        )));
    }
    let file = File::open(path).map_err(|e| EngineError::Io(format!("cannot open input: {e}")))?;
    // Read at most max_bytes + 1 so a file that grows after stat is still caught.
    let mut buf = Vec::new();
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|e| EngineError::Io(format!("cannot read input: {e}")))?;
    if buf.len() as u64 > max_bytes {
        return Err(EngineError::InputRejected(format!(
            "input grew beyond limit of {max_bytes} bytes while reading"
        )));
    }
    Ok(buf)
}

/// Rejects output paths that traverse upward, point at directories, or are symlinks.
pub fn check_output_path(path: &Path) -> Result<(), EngineError> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(EngineError::Usage(
            "output path must not contain '..' components".into(),
        ));
    }
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(EngineError::Usage(
                    "output path is a symbolic link; refusing to write through it".into(),
                ));
            }
            if meta.is_dir() {
                return Err(EngineError::Usage("output path is a directory".into()));
            }
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(EngineError::Io(format!("cannot inspect output path: {e}"))),
    }
}

/// Writes `data` atomically: a temp file in the same directory, then rename.
pub fn write_output(path: &Path, data: &[u8]) -> Result<(), EngineError> {
    check_output_path(path)?;
    if data.len() > MAX_OUTPUT_BYTES {
        return Err(EngineError::OutputTooLarge(data.len()));
    }
    let dir = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "out".to_string());
    let tmp = dir.join(format!(".{name}.tmp-{}", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| EngineError::Io(format!("cannot create temp output: {e}")))?;
    let written = file
        .write_all(data)
        .and_then(|_| file.sync_all())
        .map_err(|e| EngineError::Io(format!("cannot write output: {e}")));
    drop(file);
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        EngineError::Io(format!("cannot move output into place: {e}"))
    })
}
