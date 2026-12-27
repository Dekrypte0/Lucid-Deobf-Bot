//! Static, non-executing rewrites for Lua/Luau source bytes.
//!
//! Two semantics-preserving passes:
//!   1. Short string literals that use escapes (`\72`, `\x48`, `\u{48}`, `\z`, ...)
//!      are decoded and re-encoded with a canonical escape form. The byte value is
//!      unchanged.
//!   2. `string.char(<literal integers 0..=255>)` calls with literal arguments are
//!      folded into a parenthesized string literal. This assumes `string` is the
//!      standard library table (not shadowed); the report counts every fold so
//!      callers can see how many were applied.
//!
//! Comments and long brackets are copied verbatim. Anything the scanner cannot
//! decode is left byte-for-byte unchanged and counted in `unparsed_literals`.

use crate::error::EngineError;

/// Maximum number of arguments folded into one `string.char(...)` call.
pub const MAX_CHAR_ARGS: usize = 4096;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct RewriteStats {
    pub decoded_literals: usize,
    pub char_folds: usize,
    pub unparsed_literals: usize,
    pub long_brackets_untouched: usize,
}

enum Scanned {
    /// No escapes: the original bytes are kept as-is.
    Plain,
    /// Escapes decoded to these bytes.
    Decoded(Vec<u8>),
    /// Contains an escape we cannot decode: the original bytes are kept.
    Undecodable,
}

/// Rewrites `src`. Fails if the output would exceed `max_output` bytes or if the
/// source has an unterminated string or long bracket.
pub fn rewrite(src: &[u8], max_output: usize) -> Result<(Vec<u8>, RewriteStats), EngineError> {
    let n = src.len();
    let mut out: Vec<u8> = Vec::with_capacity(n);
    let mut st = RewriteStats::default();
    let mut i = 0usize;

    while i < n {
        if out.len() > max_output {
            return Err(EngineError::OutputTooLarge(out.len()));
        }
        let c = src[i];

        if c == b'-' && src.get(i + 1) == Some(&b'-') {
            // Comment: long (`--[==[ ... ]==]`) or line comment.
            let end = match long_bracket_level(src, i + 2) {
                Some(level) => {
                    st.long_brackets_untouched += 1;
                    find_long_close(src, i + 2 + level + 2, level)
                        .ok_or_else(|| EngineError::Malformed("unterminated long comment".into()))?
                }
                None => src[i..]
                    .iter()
                    .position(|&b| b == b'\n')
                    .map_or(n, |p| i + p),
            };
            out.extend_from_slice(&src[i..end]);
            i = end;
        } else if c == b'[' {
            if let Some(level) = long_bracket_level(src, i) {
                let end = find_long_close(src, i + level + 2, level)
                    .ok_or_else(|| EngineError::Malformed("unterminated long string".into()))?;
                st.long_brackets_untouched += 1;
                out.extend_from_slice(&src[i..end]);
                i = end;
            } else {
                out.push(c);
                i += 1;
            }
        } else if c == b'"' || c == b'\'' {
            let (end, scanned) = scan_short_string(src, i)?;
            match scanned {
                Scanned::Plain => out.extend_from_slice(&src[i..end]),
                Scanned::Decoded(bytes) => {
                    out.push(c);
                    encode_into(&mut out, &bytes, c);
                    out.push(c);
                    st.decoded_literals += 1;
                }
                Scanned::Undecodable => {
                    out.extend_from_slice(&src[i..end]);
                    st.unparsed_literals += 1;
                }
            }
            i = end;
        } else if c == b's' && is_string_char_start(src, i) {
            match try_fold_string_char(src, i) {
                Some((end, bytes)) => {
                    out.extend_from_slice(b"(\"");
                    encode_into(&mut out, &bytes, b'"');
                    out.extend_from_slice(b"\")");
                    st.char_folds += 1;
                    i = end;
                }
                None => {
                    out.push(c);
                    i += 1;
                }
            }
        } else {
            out.push(c);
            i += 1;
        }
    }

    if out.len() > max_output {
        return Err(EngineError::OutputTooLarge(out.len()));
    }
    Ok((out, st))
}

/// Scans a short string starting at the opening quote `start`.
/// Returns the index just past the closing quote.
fn scan_short_string(src: &[u8], start: usize) -> Result<(usize, Scanned), EngineError> {
    let q = src[start];
    let n = src.len();
    let mut i = start + 1;
    let mut buf: Vec<u8> = Vec::new();
    let mut escaped = false;
    let mut bad = false;

    while i < n {
        let c = src[i];
        if c == q {
            let scanned = if bad {
                Scanned::Undecodable
            } else if escaped {
                Scanned::Decoded(buf)
            } else {
                Scanned::Plain
            };
            return Ok((i + 1, scanned));
        }
        if c == b'\n' || c == b'\r' {
            return Err(EngineError::Malformed("unfinished string literal".into()));
        }
        if c != b'\\' {
            buf.push(c);
            i += 1;
            continue;
        }

        escaped = true;
        i += 1;
        let Some(&e) = src.get(i) else { break };
        if let Some(v) = simple_escape(e) {
            buf.push(v);
            i += 1;
            continue;
        }
        match e {
            b'\n' | b'\r' => {
                // Escaped newline: a single newline in the value (\r\n or \n\r count once).
                buf.push(b'\n');
                i += 1;
                if let Some(&f) = src.get(i) {
                    if (f == b'\n' || f == b'\r') && f != e {
                        i += 1;
                    }
                }
            }
            b'x' => match (
                src.get(i + 1).and_then(|&h| hex_val(h)),
                src.get(i + 2).and_then(|&h| hex_val(h)),
            ) {
                (Some(h), Some(l)) => {
                    buf.push(h * 16 + l);
                    i += 3;
                }
                _ => {
                    bad = true;
                    i += 1;
                }
            },
            b'z' => {
                i += 1;
                while i < n && matches!(src[i], b' ' | b'\t' | b'\n' | b'\r' | 11 | 12) {
                    i += 1;
                }
            }
            b'0'..=b'9' => {
                let mut v: u32 = 0;
                let mut k = 0;
                while k < 3 && i < n && src[i].is_ascii_digit() {
                    v = v * 10 + u32::from(src[i] - b'0');
                    i += 1;
                    k += 1;
                }
                if v > 255 {
                    bad = true;
                } else {
                    buf.push(v as u8);
                }
            }
            b'u' => {
                let mut ok = false;
                if src.get(i + 1) == Some(&b'{') {
                    let mut j = i + 2;
                    let mut v: u64 = 0;
                    let mut digits = 0;
                    while j < n && digits < 8 {
                        match hex_val(src[j]) {
                            Some(h) => {
                                v = v * 16 + u64::from(h);
                                digits += 1;
                                j += 1;
                            }
                            None => break,
                        }
                    }
                    if digits > 0 && src.get(j) == Some(&b'}') && v <= 0x7FFF_FFFF {
                        utf8_encode(v as u32, &mut buf);
                        i = j + 1;
                        ok = true;
                    }
                }
                if !ok {
                    bad = true;
                    i += 1;
                }
            }
            _ => {
                bad = true;
                i += 1;
            }
        }
    }
    Err(EngineError::Malformed("unfinished string literal".into()))
}

/// If `src[pos..]` starts a long bracket `[==[`, returns its level (number of `=`).
fn long_bracket_level(src: &[u8], pos: usize) -> Option<usize> {
    if src.get(pos) != Some(&b'[') {
        return None;
    }
    let mut k = 0;
    while src.get(pos + 1 + k) == Some(&b'=') {
        k += 1;
    }
    if src.get(pos + 1 + k) == Some(&b'[') {
        Some(k)
    } else {
        None
    }
}

/// Finds the closing `]==]` for a long bracket of `level`, searching from `from`.
/// Returns the index just past the closing bracket.
fn find_long_close(src: &[u8], from: usize, level: usize) -> Option<usize> {
    let n = src.len();
    let mut i = from;
    while i < n {
        if src[i] == b']' {
            let mut k = 0;
            while k < level && src.get(i + 1 + k) == Some(&b'=') {
                k += 1;
            }
            if k == level && src.get(i + 1 + level) == Some(&b']') {
                return Some(i + 2 + level);
            }
        }
        i += 1;
    }
    None
}

fn is_ident(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_string_char_start(src: &[u8], i: usize) -> bool {
    if !src[i..].starts_with(b"string.char") {
        return false;
    }
    match i.checked_sub(1).map(|p| src[p]) {
        None => true,
        Some(p) => !(is_ident(p) || p == b'.' || p == b':'),
    }
}

fn skip_ws(src: &[u8], mut p: usize) -> usize {
    while p < src.len() && matches!(src[p], b' ' | b'\t' | b'\r' | b'\n' | 11 | 12) {
        p += 1;
    }
    p
}

/// Parses one non-negative decimal, hex, or Luau binary byte literal.
/// Overflow and values outside `string.char`'s byte range are clean misses.
fn parse_char_byte(src: &[u8], start: usize) -> Option<(usize, u8)> {
    let (base, mut p) = if src.get(start) == Some(&b'0')
        && matches!(src.get(start + 1).copied(), Some(b'x' | b'X'))
    {
        (16u32, start + 2)
    } else if src.get(start) == Some(&b'0')
        && matches!(src.get(start + 1).copied(), Some(b'b' | b'B'))
    {
        (2u32, start + 2)
    } else {
        (10u32, start)
    };
    let digits_start = p;
    let mut value = 0u32;
    while p < src.len() {
        let digit = match src[p] {
            b'0'..=b'9' => u32::from(src[p] - b'0'),
            b'a'..=b'f' => u32::from(src[p] - b'a' + 10),
            b'A'..=b'F' => u32::from(src[p] - b'A' + 10),
            _ => break,
        };
        if digit >= base {
            break;
        }
        value = value.checked_mul(base)?.checked_add(digit)?;
        if value > 255 {
            return None;
        }
        p += 1;
    }
    if p == digits_start {
        return None;
    }
    Some((p, value as u8))
}

/// Parses `string.char(<integer literals>)` starting at `i`.
/// Returns (end index, bytes) on success.
fn try_fold_string_char(src: &[u8], i: usize) -> Option<(usize, Vec<u8>)> {
    let mut p = skip_ws(src, i + b"string.char".len());
    if src.get(p) != Some(&b'(') {
        return None;
    }
    p += 1;
    let mut bytes: Vec<u8> = Vec::new();
    p = skip_ws(src, p);
    if src.get(p) == Some(&b')') {
        return Some((p + 1, bytes));
    }
    loop {
        p = skip_ws(src, p);
        let (next, value) = parse_char_byte(src, p)?;
        p = next;
        bytes.push(value);
        if bytes.len() > MAX_CHAR_ARGS {
            return None;
        }
        p = skip_ws(src, p);
        match src.get(p) {
            Some(b',') => p += 1,
            Some(b')') => return Some((p + 1, bytes)),
            _ => return None,
        }
    }
}

/// Single-byte escapes that map to one value (`\n`, `\\`, `\"`, ...).
fn simple_escape(e: u8) -> Option<u8> {
    match e {
        b'a' => Some(7),
        b'b' => Some(8),
        b'f' => Some(12),
        b'n' => Some(b'\n'),
        b'r' => Some(b'\r'),
        b't' => Some(b'\t'),
        b'v' => Some(11),
        b'\\' | b'"' | b'\'' => Some(e),
        _ => None,
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Lua's extended UTF-8 encoder (`luaO_utf8esc`), up to 6 bytes.
fn utf8_encode(mut x: u32, out: &mut Vec<u8>) {
    if x < 0x80 {
        out.push(x as u8);
        return;
    }
    let mut rev: Vec<u8> = Vec::with_capacity(6);
    let mut mfb: u32 = 0x3f;
    loop {
        rev.push(0x80 | (x & 0x3f) as u8);
        x >>= 6;
        mfb >>= 1;
        if x <= mfb {
            break;
        }
    }
    rev.push((((!mfb) << 1) | x) as u8);
    out.extend(rev.iter().rev());
}

/// Writes `bytes` as the body of a literal delimited by `q`, using only printable
/// ASCII plus fixed-width `\ddd` escapes (so no escape can absorb a following digit).
fn encode_into(out: &mut Vec<u8>, bytes: &[u8], q: u8) {
    for &b in bytes {
        if b == b'\\' || b == q {
            out.push(b'\\');
            out.push(b);
        } else if (0x20..=0x7e).contains(&b) {
            out.push(b);
        } else {
            // Avoid one `format!` allocation per escaped byte. Large encrypted
            // string pools can contain millions of these; writing the three
            // fixed-width decimal digits directly is substantially cheaper.
            out.push(b'\\');
            out.push(b'0' + b / 100);
            out.push(b'0' + (b / 10) % 10);
            out.push(b'0' + b % 10);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(src: &str) -> (String, RewriteStats) {
        let (out, st) = rewrite(src.as_bytes(), 1 << 20).expect("rewrite");
        (String::from_utf8(out).expect("utf8"), st)
    }

    #[test]
    fn decodes_decimal_and_hex_escapes() {
        let (out, st) = run(r#"local s = "\72\101\x6c\108o""#);
        assert_eq!(out, r#"local s = "Hello""#);
        assert_eq!(st.decoded_literals, 1);
    }

    #[test]
    fn re_encodes_special_bytes_canonically() {
        let (out, _) = run(r#"local s = "a\"b\\c\n\0""#);
        assert_eq!(out, r#"local s = "a\"b\\c\010\000""#);
    }

    #[test]
    fn plain_literals_are_untouched() {
        let src = "local s = 'no escapes here'";
        let (out, st) = run(src);
        assert_eq!(out, src);
        assert_eq!(st.decoded_literals, 0);
    }

    #[test]
    fn folds_string_char_with_literal_args() {
        let (out, st) = run("local t = string.char(87,111, 114)");
        assert_eq!(out, "local t = (\"Wor\")");
        assert_eq!(st.char_folds, 1);
    }

    #[test]
    fn folds_empty_string_char() {
        let (out, _) = run("x = string.char()");
        assert_eq!(out, "x = (\"\")");
    }

    #[test]
    fn folds_decimal_hex_binary_and_leading_zero_byte_literals() {
        let (out, st) = run("local s = string.char(0x41, 0b1000010, 0065)");
        assert_eq!(out, "local s = (\"ABA\")");
        assert_eq!(st.char_folds, 1);
    }

    #[test]
    fn does_not_fold_out_of_range_or_non_literal_args() {
        for src in [
            "string.char(256)",
            "string.char(0x)",
            "string.char(0b102)",
            "string.char(a)",
            "string.char(65,)",
            "string.char(99999999999999999999999999999999999999999999999999)",
        ] {
            let (out, st) = run(src);
            assert_eq!(out, src, "should not fold {src}");
            assert_eq!(st.char_folds, 0);
        }
    }

    #[test]
    fn does_not_fold_shadowed_or_member_names() {
        for src in [
            "mystring.char(65)",
            "obj.string.char(65)",
            "x:string.char(65)",
        ] {
            let (out, st) = run(src);
            assert_eq!(out, src);
            assert_eq!(st.char_folds, 0);
        }
    }

    #[test]
    fn comments_and_long_strings_are_verbatim() {
        let src = "-- \"\\72\" not decoded\n--[==[ \"\\65\" ]==]\nlocal x = [[ \"\\66\" ]]";
        let (out, st) = run(src);
        assert_eq!(out, src);
        assert_eq!(st.decoded_literals, 0);
        assert_eq!(st.long_brackets_untouched, 2);
    }

    #[test]
    fn unknown_escape_is_left_unchanged_and_counted() {
        let src = r#"local s = "\q""#;
        let (out, st) = run(src);
        assert_eq!(out, src);
        assert_eq!(st.unparsed_literals, 1);
    }

    #[test]
    fn utf8_escape_matches_lua() {
        let (out, _) = run(r#"local s = "\u{E9}\u{20AC}""#);
        assert_eq!(out.as_bytes(), b"local s = \"\\195\\169\\226\\130\\172\"");
    }

    #[test]
    fn z_escape_skips_following_whitespace() {
        let (out, _) = run("local s = \"a\\z   \n   b\"");
        assert_eq!(out, "local s = \"ab\"");
    }

    #[test]
    fn unterminated_string_is_malformed() {
        assert!(matches!(
            rewrite(b"local s = \"abc", 1024),
            Err(EngineError::Malformed(_))
        ));
        assert!(matches!(
            rewrite(b"local s = [[abc", 1024),
            Err(EngineError::Malformed(_))
        ));
    }

    #[test]
    fn output_cap_is_enforced() {
        // 300 escaped bytes expand to 1200 bytes; cap at 100.
        let mut src = String::from("x = \"");
        for _ in 0..300 {
            src.push_str("\\65");
        }
        src.push('"');
        assert!(matches!(
            rewrite(src.as_bytes(), 100),
            Err(EngineError::OutputTooLarge(_))
        ));
    }
}
