//! Family detection by marker strings. Detection is a *hint* for routing and
//! reporting only; it never proves that an obfuscator was recovered.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FamilyHit {
    pub family: &'static str,
    pub markers: Vec<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detection {
    pub primary: Option<&'static str>,
    pub hits: Vec<FamilyHit>,
}

/// (family, case-insensitive marker). Markers are lowercase.
const MARKERS: &[(&str, &str)] = &[
    ("luraph", "luraph"),
    ("luraph", "lph_"),
    ("moonsec", "moonsec"),
    ("moonveil", "moonveil"),
    ("ironbrew", "ironbrew"),
    ("prometheus", "prometheus"),
    ("ironveil", "ironveil"),
    ("77fuscator", "77fuscator"),
    ("psu", "psu 4"),
];

const ESCAPE_DENSITY_MIN_LEN: usize = 1024;

pub fn detect(src: &[u8]) -> Detection {
    let lower: Vec<u8> = src.iter().map(|b| b.to_ascii_lowercase()).collect();
    let mut hits: Vec<FamilyHit> = Vec::new();

    for &(family, marker) in MARKERS {
        if contains(&lower, marker.as_bytes()) {
            if let Some(idx) = hits.iter().position(|h| h.family == family) {
                hits[idx].markers.push(marker);
            } else {
                hits.push(FamilyHit {
                    family,
                    markers: vec![marker],
                });
            }
        }
    }

    let backslashes = src.iter().filter(|&&b| b == b'\\').count();
    if src.len() >= ESCAPE_DENSITY_MIN_LEN && backslashes * 4 >= src.len() {
        hits.push(FamilyHit {
            family: "generic-escaped-payload",
            markers: vec!["backslash-density>=25%"],
        });
    }

    hits.sort_by(|a, b| {
        b.markers
            .len()
            .cmp(&a.markers.len())
            .then(a.family.cmp(b.family))
    });
    let primary = hits.first().map(|h| h.family);
    Detection { primary, hits }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_marker_case_insensitively() {
        let d = detect(b"-- Obfuscated with MOONSEC v3\nprint(1)");
        assert_eq!(d.primary, Some("moonsec"));
    }

    #[test]
    fn unknown_input_has_no_family() {
        let d = detect(b"print('hello')");
        assert_eq!(d.primary, None);
        assert!(d.hits.is_empty());
    }

    #[test]
    fn escape_density_flags_generic_payload() {
        let src = "\\65".repeat(400);
        let d = detect(src.as_bytes());
        assert_eq!(d.primary, Some("generic-escaped-payload"));
    }
}
