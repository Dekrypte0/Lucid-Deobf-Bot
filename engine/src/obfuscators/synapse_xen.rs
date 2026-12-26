//! synapse_xen deobfuscation module (static, non-executing).

pub fn detect(src: &str) -> bool {
    let low = src.to_lowercase();
    ["Synapse Xen", "synapse xen", "Xen"]
        .iter()
        .any(|k| low.contains(&k.to_lowercase()))
}

pub fn deobfuscate(src: &str) -> String {
    let mut out = src.to_string();
    while out.contains("  ") {
        out = out.replace("  ", " ");
    }
    out
}
