//! Minimal JSON rendering (no dependencies).

use crate::detect::Detection;
use crate::lua_rewrite::RewriteStats;

pub fn json_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for ch in s.chars() {
        match ch {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

pub fn detection_json(d: &Detection) -> String {
    let primary = match d.primary {
        Some(p) => json_str(p),
        None => "null".to_string(),
    };
    let hits: Vec<String> = d
        .hits
        .iter()
        .map(|h| {
            let markers: Vec<String> = h.markers.iter().map(|m| json_str(m)).collect();
            format!(
                "{{\"family\":{},\"markers\":[{}]}}",
                json_str(h.family),
                markers.join(",")
            )
        })
        .collect();
    format!(
        "{{\"primary\":{},\"confidence\":\"hint\",\"hits\":[{}]}}",
        primary,
        hits.join(",")
    )
}

pub fn rewrite_json(
    input_bytes: usize,
    output_bytes: usize,
    d: &Detection,
    st: &RewriteStats,
) -> String {
    format!(
        "{{\"engine\":\"bypassx-deobf\",\"version\":{},\"mode\":\"static\",\
\"input_bytes\":{},\"output_bytes\":{},\"detection\":{},\
\"passes\":{{\"decoded_literals\":{},\"char_folds\":{},\"unparsed_literals\":{},\"long_brackets_untouched\":{}}},\
\"verified\":false,\"note\":\"static rewrite only; nothing was executed; output syntax and semantics are not verified\"}}",
        json_str(env!("CARGO_PKG_VERSION")),
        input_bytes,
        output_bytes,
        detection_json(d),
        st.decoded_literals,
        st.char_folds,
        st.unparsed_literals,
        st.long_brackets_untouched,
    )
}
