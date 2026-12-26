//! BypassX deobfuscation engine core.
//!
//! Everything here is static: input bytes are parsed and rewritten, never
//! executed. There are no dependencies outside the Rust standard library.

pub mod detect;
pub mod error;
pub mod io_guard;
pub mod lua_rewrite;
pub mod obfuscators;
pub mod report;
