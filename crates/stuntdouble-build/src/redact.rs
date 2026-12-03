//! Redaction that can't be undone: what the presenter marked as sensitive (the demo's `redact.json`) is replaced in
//! every built file, painted out of images, and then searched for in every byte the build or an export wrote, in
//! each form it could take (as typed, any case, HTML entities, URL-encoded, JSON-escaped, base64). A build or an
//! export with any of it left fails. Nothing here ever prints or writes an original: a mark is named by its first
//! character, its length and a hash.
//!
//! `redact.json` (in the demo folder, never in the bundle):
//! `{ "text": [{ "from": "Contoso 4471", "as": "shape" | "block" }],
//!    "elements": [{ "snap", "selector", "nth", "w", "h", "texts": [...] }],
//!    "regions": [{ "snap", "rect", "elements": [...], "texts": [...], "images": [{ "src", "x", "y", "w", "h" }] }] }`
//! The build's JavaScript half (`@stuntdouble/core/lib/redact.mjs`) swaps text where it's written and blocks the
//! marked elements; this half is the last pass over what was written, and the proof.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::fingerprint::{WalkError, walk};

/// The marks file in a demo folder.
pub const REDACT_JSON: &str = "redact.json";
/// The check's report, in the demo's `.out` (labels, files and offsets only).
pub const REPORT_JSON: &str = "redact-report.json";

/// The shortest text a mark may hold: shorter would match inside ordinary words.
pub const MIN_LEN: usize = 3;

#[derive(Debug, Error)]
pub enum RedactError {
    #[error("redact: {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("redact: {0} is not valid: {1}")]
    Json(PathBuf, serde_json::Error),
    #[error("redact: symbolic link not allowed: {0}")]
    Symlink(PathBuf),
    #[error("redact: {0}")]
    Image(String),
}

fn io(path: &Path, source: std::io::Error) -> RedactError {
    RedactError::Io {
        path: path.to_path_buf(),
        source,
    }
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
pub struct TextMark {
    pub from: String,
    #[serde(default, rename = "as", skip_serializing_if = "Option::is_none")]
    pub as_: Option<String>,
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
pub struct ImagePaint {
    pub src: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
pub struct ElementMark {
    #[serde(default)]
    pub texts: Vec<String>,
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
pub struct RegionMark {
    #[serde(default)]
    pub texts: Vec<String>,
    #[serde(default)]
    pub images: Vec<ImagePaint>,
}

/// What `redact.json` holds, as far as the Rust passes need it.
#[derive(Debug, Default, Clone, Deserialize, Serialize)]
pub struct Marks {
    #[serde(default)]
    pub text: Vec<TextMark>,
    #[serde(default)]
    pub elements: Vec<ElementMark>,
    #[serde(default)]
    pub regions: Vec<RegionMark>,
}

impl Marks {
    /// The demo's marks (none when it has no `redact.json`).
    pub fn for_demo(dir: &Path) -> Result<Self, RedactError> {
        let path = dir.join(REDACT_JSON);
        match fs::read(&path) {
            Ok(bytes) => {
                let text = String::from_utf8_lossy(&bytes);
                serde_json::from_str(text.trim_start_matches('\u{feff}'))
                    .map_err(|e| RedactError::Json(path, e))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(io(&path, e)),
        }
    }

    /// Every original text, once each, longest first (so a longer mark wins over one inside it).
    pub fn originals(&self) -> Vec<String> {
        let mut all: Vec<String> = self
            .text
            .iter()
            .map(|t| t.from.clone())
            .chain(self.elements.iter().flat_map(|e| e.texts.iter().cloned()))
            .chain(self.regions.iter().flat_map(|r| r.texts.iter().cloned()))
            .map(|t| t.trim().to_owned())
            .filter(|t| t.chars().count() >= MIN_LEN)
            .collect();
        all.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        all.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        all
    }

    pub fn is_empty(&self) -> bool {
        self.originals().is_empty() && self.regions.iter().all(|r| r.images.is_empty())
    }
}

const CONSONANTS: &[u8] = b"bcdfghjklmnprstvwz";
const VOWELS: &[u8] = b"aeiou";

fn shape_with(original: &str, seed: &[u8; 32]) -> String {
    let mut out = String::with_capacity(original.len());
    let mut in_word = 0usize;
    for (i, ch) in original.chars().enumerate() {
        let b = seed[i % 32].wrapping_add(((i / 32) as u8).wrapping_mul(7));
        if ch.is_ascii_digit() {
            in_word = 0;
            out.push((b'0' + b % 10) as char);
        } else if ch.is_alphabetic() {
            let set = if in_word.is_multiple_of(2) {
                CONSONANTS
            } else {
                VOWELS
            };
            let c = set[b as usize % set.len()] as char;
            out.push(if ch.is_uppercase() {
                c.to_ascii_uppercase()
            } else {
                c
            });
            in_word += 1;
        } else {
            in_word = 0;
            out.push(ch);
        }
    }
    out
}

/// Neutral text of the same shape: letters stay letters (and keep their case), digits stay digits, everything else
/// stays as it is; the same original always gives the same text, and never the original itself. The same function
/// as `shape()` in `@stuntdouble/core/lib/redact.mjs`.
pub fn shape(original: &str) -> String {
    let mut seed: [u8; 32] = Sha256::digest(original.as_bytes()).into();
    for _ in 0..8 {
        let out = shape_with(original, &seed);
        if !out.eq_ignore_ascii_case(original) {
            return out;
        }
        seed = Sha256::digest(seed).into();
    }
    original.chars().map(|_| '#').collect()
}

/// What a character is, for [`neutral`]: kept as is, or swapped within its class.
#[derive(Clone, Copy, PartialEq)]
enum Class {
    Keep,
    Digit,
    Upper,
    Lower,
}

fn classes(chars: &[char]) -> Vec<Class> {
    let mut out: Vec<Class> = chars
        .iter()
        .map(|&c| {
            if c.is_ascii_digit() {
                Class::Digit
            } else if c.is_ascii_uppercase() {
                Class::Upper
            } else if c.is_ascii_lowercase() || (!c.is_ascii() && c.is_alphabetic()) {
                Class::Lower
            } else {
                Class::Keep
            }
        })
        .collect();
    // A %HH escape stays as it is (an encoded "=" or "/" in a URL is not the secret, and must stay valid).
    for i in 0..chars.len() {
        if chars[i] == '%'
            && i + 2 < chars.len()
            && chars[i + 1].is_ascii_hexdigit()
            && chars[i + 2].is_ascii_hexdigit()
        {
            out[i + 1] = Class::Keep;
            out[i + 2] = Class::Keep;
        }
    }
    out
}

const HEX: &[u8] = b"0123456789abcdef";
const DIGITS: &[u8] = b"0123456789";
const UPPER: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER: &[u8] = b"abcdefghijklmnopqrstuvwxyz";

fn alphabet(class: Class) -> &'static [u8] {
    match class {
        Class::Digit => DIGITS,
        Class::Upper => UPPER,
        _ => LOWER,
    }
}

/// Hex mode: 8 or more letters and digits, all hex (a GUID, a hash): the new value is hex too, in the same case.
fn hex_case(chars: &[char], cls: &[Class]) -> Option<bool> {
    let alnum: Vec<char> = chars
        .iter()
        .zip(cls)
        .filter(|(_, c)| **c != Class::Keep)
        .map(|(c, _)| *c)
        .collect();
    if alnum.len() < 8 || !alnum.iter().all(char::is_ascii_hexdigit) {
        return None;
    }
    let upper = alnum.iter().any(|c| matches!(c, 'A'..='F'));
    let lower = alnum.iter().any(|c| matches!(c, 'a'..='f'));
    Some(upper && !lower)
}

/// How many of the last letters and digits are a check over the rest, so a neutral value is known as one later.
fn check_len(n: usize) -> usize {
    match n {
        16.. => 6,
        8..=15 => 4,
        4..=7 => 2,
        _ => 0,
    }
}

/// Over the letters and digits only (the check's own as `*`), so a scan that takes a few more or fewer dots or
/// slashes around a value still knows it.
fn check_digest(chars: &[char], cls: &[Class], positions: &[usize]) -> [u8; 32] {
    let masked: String = chars
        .iter()
        .enumerate()
        .filter(|(i, _)| cls[*i] != Class::Keep)
        .map(|(i, c)| if positions.contains(&i) { '*' } else { *c })
        .collect();
    let mut h = Sha256::new();
    h.update(b"scenecast-neutral-check\0");
    h.update(masked.as_bytes());
    h.finalize().into()
}

fn pick(set: &[u8], b: u8, upper: bool) -> char {
    let c = set[b as usize % set.len()] as char;
    if upper { c.to_ascii_uppercase() } else { c }
}

/// Neutral text of the same shape for a value the scrub found (a token, a GUID, an email): digits stay digits,
/// letters stay letters in their case, a hex value stays hex, everything else (dots, dashes, @, %HH) stays as it is.
/// The same value always gives the same text; its last letters and digits are a check, so [`is_neutral`] knows it
/// again and a later scan doesn't take it for a secret. Never a visible marker. The same function as `neutral()` in
/// `@stuntdouble/core/lib/redact.mjs`.
pub fn neutral(original: &str) -> String {
    if is_neutral(original) {
        return original.to_owned();
    }
    let chars: Vec<char> = original.chars().collect();
    let cls = classes(&chars);
    let hex = hex_case(&chars, &cls);
    let alnum: Vec<usize> = (0..chars.len())
        .filter(|&i| cls[i] != Class::Keep)
        .collect();
    let k = check_len(alnum.len());
    let mut seed: [u8; 32] = {
        let mut h = Sha256::new();
        h.update(b"scenecast-neutral-v1\0");
        h.update(original.as_bytes());
        h.finalize().into()
    };
    for _ in 0..8 {
        let mut stream = Vec::with_capacity(alnum.len() + 32);
        let mut block = seed;
        while stream.len() < alnum.len() {
            stream.extend_from_slice(&block);
            block = Sha256::digest(block).into();
        }
        let mut out = chars.clone();
        for (j, &i) in alnum.iter().enumerate() {
            out[i] = match hex {
                Some(up) => pick(HEX, stream[j], up),
                None => pick(alphabet(cls[i]), stream[j], false),
            };
        }
        let check = &alnum[alnum.len() - k..];
        let d = check_digest(&out, &cls, check);
        for (t, &i) in check.iter().enumerate() {
            out[i] = match hex {
                Some(up) => pick(HEX, d[t], up),
                None => pick(alphabet(cls[i]), d[t], false),
            };
        }
        let out: String = out.into_iter().collect();
        if !out.eq_ignore_ascii_case(original) {
            return out;
        }
        seed = Sha256::digest(seed).into();
    }
    chars
        .iter()
        .zip(&cls)
        .map(|(c, k)| if *k == Class::Keep { *c } else { '0' })
        .collect()
}

/// A value [`neutral`] made (its check holds).
pub fn is_neutral(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let cls = classes(&chars);
    let alnum: Vec<usize> = (0..chars.len())
        .filter(|&i| cls[i] != Class::Keep)
        .collect();
    let k = check_len(alnum.len());
    if k == 0 {
        return false;
    }
    let check = &alnum[alnum.len() - k..];
    let d = check_digest(&chars, &cls, check);
    let by_class = check
        .iter()
        .enumerate()
        .all(|(t, &i)| pick(alphabet(cls[i]), d[t], false) == chars[i]);
    by_class
        || hex_case(&chars, &cls).is_some_and(|up| {
            check
                .iter()
                .enumerate()
                .all(|(t, &i)| pick(HEX, d[t], up) == chars[i])
        })
}

/// A redaction marker ("[REDACTED]", "%5Bredacted%5D", …): never in a replica, where a hover shows it.
fn markers() -> &'static regex::bytes::Regex {
    static RE: std::sync::OnceLock<regex::bytes::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::bytes::Regex::new(
            r"(?i)(?:\[|%5b|<|&lt;|&#0*60;|\(|\{|\*\*\*)\s*redacted\s*(?:\]|%5d|>|&gt;|&#0*62;|\)|\}|\*\*\*)",
        )
        .expect("marker pattern")
    })
}

/// How a mark is named in a report: its first character, its length and a short hash; never the text.
pub fn label(original: &str) -> String {
    let hash = Sha256::digest(original.as_bytes());
    let first = original.chars().next().unwrap_or('?');
    format!(
        "{first}… ({} chars, #{:02x}{:02x}{:02x}{:02x})",
        original.chars().count(),
        hash[0],
        hash[1],
        hash[2],
        hash[3]
    )
}

fn html_escape(s: &str, apos: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str(apos),
            '\u{a0}' => out.push_str("&nbsp;"),
            _ => out.push(c),
        }
    }
    out
}

fn url_encode(s: &str, plus: bool) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => out.push(b as char),
            b' ' if plus => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn json_escape(s: &str, ascii: bool) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '/' if ascii => out.push_str("\\/"),
            c if (c as u32) < 0x20 || (ascii && !c.is_ascii()) => {
                let mut buf = [0u16; 2];
                for u in c.encode_utf16(&mut buf) {
                    out.push_str(&format!("\\u{u:04x}"));
                }
            }
            _ => out.push(c),
        }
    }
    out
}

/// Each written form of a text: as is, HTML entities (both apostrophes), URL-encoded (%20 and +), JSON-escaped (as is
/// and all-ASCII). The same encoding is applied to the original and to its replacement, so a swap stays well formed.
fn encodings(s: &str) -> Vec<String> {
    vec![
        s.to_owned(),
        html_escape(s, "&#39;"),
        html_escape(s, "&#x27;"),
        html_escape(s, "&apos;"),
        url_encode(s, false),
        url_encode(s, true),
        url_encode(s, false)
            .replace('\'', "%27")
            .replace('(', "%28")
            .replace(')', "%29"),
        json_escape(s, false),
        json_escape(s, true),
        s.replace(' ', "\u{a0}"),
    ]
}

/// A form of a mark to look for, and what replaces it.
struct Needle {
    find: Vec<u8>,
    to: String,
    /// Matched in any (ASCII) case; base64 is matched exactly.
    fold: bool,
    mark: usize,
    /// Its first and last characters are letters or digits: a match must not have one right before or after it
    /// ("Max" is not in "Maximize").
    word: (bool, bool),
}

fn word_edges(s: &str) -> (bool, bool) {
    (
        s.chars().next().is_some_and(char::is_alphanumeric),
        s.chars().last().is_some_and(char::is_alphanumeric),
    )
}

/// The character just before `at` and the one at `at` in bytes that may be UTF-8.
fn char_before(hay: &[u8], at: usize) -> Option<char> {
    (1..=4.min(at)).find_map(|k| {
        std::str::from_utf8(&hay[at - k..at])
            .ok()
            .and_then(|t| t.chars().next().filter(|_| t.chars().count() == 1))
    })
}
fn char_at(hay: &[u8], at: usize) -> Option<char> {
    (1..=4.min(hay.len().saturating_sub(at))).find_map(|k| {
        std::str::from_utf8(&hay[at..at + k])
            .ok()
            .and_then(|t| t.chars().next().filter(|_| t.chars().count() == 1))
    })
}

/// A match at `s..e` stands alone: no letter or digit against an edge of it that is a letter or digit.
fn at_word(hay: &[u8], s: usize, e: usize, word: (bool, bool)) -> bool {
    !(word.0 && char_before(hay, s).is_some_and(char::is_alphanumeric))
        && !(word.1 && char_at(hay, e).is_some_and(char::is_alphanumeric))
}

/// Where a mark is never swapped or looked for: CSS itself (property names, values, selectors: "Max" must not touch
/// `max-width`) and class names. CSS strings and `url(…)` are text like any other. `css`: the whole text is CSS.
fn protected(text: &str, css: bool) -> Vec<(usize, usize)> {
    fn css_code(t: &str, base: usize, out: &mut Vec<(usize, usize)>) {
        let b = t.as_bytes();
        let (mut i, mut from) = (0, 0);
        while i < b.len() {
            let open = match b[i] {
                b'"' | b'\'' => Some(b[i]),
                _ => None,
            };
            if let Some(q) = open {
                out.push((base + from, base + i + 1));
                let mut j = i + 1;
                while j < b.len() && b[j] != q {
                    j += if b[j] == b'\\' { 2 } else { 1 };
                }
                i = j.min(b.len());
                from = i;
                i += 1;
                continue;
            }
            if b[i..].len() >= 4 && b[i..i + 4].eq_ignore_ascii_case(b"url(") {
                out.push((base + from, base + i + 4));
                let mut j = i + 4;
                while j < b.len() && b[j] == b' ' {
                    j += 1;
                }
                if j < b.len() && (b[j] == b'"' || b[j] == b'\'') {
                    i = j;
                    from = j;
                    continue;
                }
                while j < b.len() && b[j] != b')' {
                    j += 1;
                }
                i = j;
                from = j;
                continue;
            }
            i += 1;
        }
        out.push((base + from, base + b.len()));
    }
    let mut out = Vec::new();
    if css {
        css_code(text, 0, &mut out);
        return out;
    }
    let lower = text.to_ascii_lowercase();
    let mut at = 0;
    while let Some(p) = lower[at..].find("<style") {
        let start = at + p;
        let Some(gt) = lower[start..].find('>') else {
            break;
        };
        let body = start + gt + 1;
        let end = lower[body..]
            .find("</style")
            .map_or(lower.len(), |e| body + e);
        css_code(&text[body..end], body, &mut out);
        at = end.max(body);
        if at >= lower.len() {
            break;
        }
    }
    for attr in [" style=\"", " class=\"", " style='", " class='"] {
        let q = attr.as_bytes()[attr.len() - 1] as char;
        let mut at = 0;
        while let Some(p) = lower[at..].find(attr) {
            let v = at + p + attr.len();
            let end = lower[v..].find(q).map_or(lower.len(), |e| v + e);
            if attr.contains("class") {
                out.push((v, end));
            } else {
                css_code(&text[v..end], v, &mut out);
            }
            at = end;
        }
    }
    out
}

fn is_css(name: &str) -> bool {
    name.rsplit('.')
        .next()
        .is_some_and(|e| e.eq_ignore_ascii_case("css"))
}

fn in_zone(zones: &[(usize, usize)], s: usize, e: usize) -> bool {
    zones.iter().any(|&(a, b)| s < b && e > a)
}

fn base64_cores(bytes: &[u8]) -> Vec<String> {
    // The part of the base64 that's the same wherever the text starts in the encoded stream (three alignments), in
    // both alphabets. Too short to say anything on its own (under 6 characters): left out.
    let mut out = Vec::new();
    for pad in 0..3 {
        let mut buf = vec![0u8; pad];
        buf.extend_from_slice(bytes);
        let tail = (pad + bytes.len()) % 3;
        for engine in [&STANDARD, &URL_SAFE] {
            let enc = engine.encode(&buf);
            let enc = enc.trim_end_matches('=');
            let start = if pad == 0 { 0 } else { 4 };
            let end = enc
                .len()
                .saturating_sub(if tail == 0 { 0 } else { tail + 1 });
            if end > start + 5 {
                out.push(enc[start..end].to_owned());
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn needles(originals: &[String], with_base64: bool) -> Vec<Needle> {
    let mut list = Vec::new();
    for (mark, original) in originals.iter().enumerate() {
        let to = shape(original);
        let mut seen: Vec<Vec<u8>> = Vec::new();
        // As marked, all small and all capitals (an ASCII fold doesn't reach "Ü"), each in every encoding.
        for (o, t) in [
            (original.clone(), to.clone()),
            (original.to_lowercase(), to.to_lowercase()),
            (original.to_uppercase(), to.to_uppercase()),
        ] {
            for (find, rep) in encodings(&o).into_iter().zip(encodings(&t)) {
                let word = word_edges(&find);
                let find = find.to_ascii_lowercase().into_bytes();
                if seen.contains(&find) {
                    continue;
                }
                seen.push(find.clone());
                list.push(Needle {
                    find,
                    to: rep,
                    fold: true,
                    mark,
                    word,
                });
            }
        }
        if with_base64 {
            for v in [
                original.clone(),
                original.to_lowercase(),
                original.to_uppercase(),
            ] {
                for core in base64_cores(v.as_bytes()) {
                    list.push(Needle {
                        find: core.into_bytes(),
                        to: String::new(),
                        fold: false,
                        mark,
                        word: (false, false),
                    });
                }
            }
        }
    }
    list
}

fn find_all(hay: &[u8], needle: &[u8]) -> Vec<usize> {
    let mut at = Vec::new();
    if needle.is_empty() || hay.len() < needle.len() {
        return at;
    }
    let first = needle[0];
    let mut i = 0;
    while i + needle.len() <= hay.len() {
        match hay[i..=hay.len() - needle.len()]
            .iter()
            .position(|&b| b == first)
        {
            Some(p) => {
                let s = i + p;
                if &hay[s..s + needle.len()] == needle {
                    at.push(s);
                    i = s + needle.len();
                } else {
                    i = s + 1;
                }
            }
            None => break,
        }
    }
    at
}

/// The replacement in the case the match was written in (all capitals, all small, or as marked).
fn in_case(matched: &str, to: &str) -> String {
    let letters = || matched.chars().filter(|c| c.is_alphabetic());
    if letters().count() > 1 && letters().all(char::is_uppercase) {
        to.to_uppercase()
    } else if letters().count() > 1 && letters().all(char::is_lowercase) {
        to.to_lowercase()
    } else {
        to.to_owned()
    }
}

/// Every form of every mark in `text` replaced by the same form of its neutral text. Returns the text and how many
/// were replaced.
/// `css`: the text is a stylesheet (only its strings and `url()`s are text). Whole words only, and never in CSS code or
/// class names ([`protected`]).
pub fn redact_text(text: &str, originals: &[String], css: bool) -> (String, usize) {
    let mut out = text.to_owned();
    let mut n = 0;
    for needle in needles(originals, false) {
        let lower = out.to_ascii_lowercase();
        let hits = find_all(lower.as_bytes(), &needle.find);
        if hits.is_empty() {
            continue;
        }
        let zones = protected(&out, css);
        let mut next = String::with_capacity(out.len());
        let mut last = 0;
        for s in hits {
            let e = s + needle.find.len();
            if !out.is_char_boundary(s)
                || !out.is_char_boundary(e)
                || !at_word(lower.as_bytes(), s, e, needle.word)
                || in_zone(&zones, s, e)
            {
                continue;
            }
            next.push_str(&out[last..s]);
            next.push_str(&in_case(&out[s..e], &needle.to));
            last = e;
            n += 1;
        }
        next.push_str(&out[last..]);
        out = next;
    }
    (out, n)
}

fn walk_files(root: &Path) -> Result<Vec<PathBuf>, RedactError> {
    if root.is_file() {
        return Ok(vec![root.to_path_buf()]);
    }
    walk(root).map_err(|e| match e {
        WalkError::Io(path, source) => io(&path, source),
        WalkError::Symlink(path) => RedactError::Symlink(path),
    })
}

/// The last pass over a built tree: every text file with a mark left in it written again without. Binary files are
/// left as they are (the check finds anything in them). Returns how many files changed and how many swaps.
pub fn redact_tree(root: &Path, originals: &[String]) -> Result<(usize, usize), RedactError> {
    if originals.is_empty() || !root.exists() {
        return Ok((0, 0));
    }
    let (mut files, mut swaps) = (0, 0);
    for path in walk_files(root)? {
        let bytes = fs::read(&path).map_err(|e| io(&path, e))?;
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if text.contains('\0') {
            continue;
        }
        let (out, n) = redact_text(text, originals, is_css(&path.to_string_lossy()));
        if n > 0 {
            fs::write(&path, out).map_err(|e| io(&path, e))?;
            files += 1;
            swaps += n;
        }
    }
    Ok((files, swaps))
}

/// Every file and folder under a built tree whose name has a mark, renamed to the same name redacted (the deepest
/// first), as [`redact_text`] swaps the references to it in the manifest and in other files. Never for raw captures.
/// Returns how many were renamed.
pub fn redact_names(root: &Path, originals: &[String]) -> Result<usize, RedactError> {
    if originals.is_empty() || !root.is_dir() {
        return Ok(0);
    }
    let mut all = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).map_err(|e| io(&dir, e))? {
            let path = entry.map_err(|e| io(&dir, e))?.path();
            if path.is_dir() && !path.is_symlink() {
                stack.push(path.clone());
            }
            all.push(path);
        }
    }
    all.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    let mut n = 0;
    for path in all {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let (to, swaps) = redact_text(&name, originals, false);
        if swaps == 0 {
            continue;
        }
        let dest = path.with_file_name(to);
        if dest.exists() {
            return Err(RedactError::Image(format!(
                "a redacted file name is taken already: {}",
                label_path(root, &dest)
            )));
        }
        fs::rename(&path, &dest).map_err(|e| io(&path, e))?;
        n += 1;
    }
    Ok(n)
}

fn label_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// A mark found where it must not be: the file (`a.zip!inner/file` inside a zip), the byte offset, and the mark's
/// label. Never the text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Leak {
    pub file: String,
    pub offset: usize,
    pub mark: String,
    pub form: &'static str,
}

impl std::fmt::Display for Leak {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}:{} {} ({})",
            self.file, self.offset, self.mark, self.form
        )
    }
}

fn scan_bytes(
    name: &str,
    bytes: &[u8],
    list: &[Needle],
    originals: &[String],
    out: &mut Vec<Leak>,
) {
    for m in markers().find_iter(bytes) {
        out.push(Leak {
            file: name.to_owned(),
            offset: m.start(),
            mark: "a redaction marker".to_owned(),
            form: "marker",
        });
    }
    scan_marks(name, bytes, list, originals, out);
}

/// The same places the swap looks (whole words, not CSS code or class names), so the check and the swap agree.
fn scan_marks(
    name: &str,
    bytes: &[u8],
    list: &[Needle],
    originals: &[String],
    out: &mut Vec<Leak>,
) {
    let lower = bytes.to_ascii_lowercase();
    let zones = std::str::from_utf8(bytes)
        .map(|t| protected(t, is_css(name)))
        .unwrap_or_default();
    for n in list {
        let hay = if n.fold { &lower[..] } else { bytes };
        for offset in find_all(hay, &n.find) {
            let end = offset + n.find.len();
            if n.fold && (!at_word(hay, offset, end, n.word) || in_zone(&zones, offset, end)) {
                continue;
            }
            out.push(Leak {
                file: name.to_owned(),
                offset,
                mark: label(&originals[n.mark]),
                form: if n.fold { "text" } else { "base64" },
            });
        }
    }
}

fn scan_zip(
    name: &str,
    bytes: &[u8],
    list: &[Needle],
    originals: &[String],
    out: &mut Vec<Leak>,
) -> Result<(), RedactError> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| RedactError::Image(format!("{name}: not a zip: {e}")))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| RedactError::Image(format!("{name}: {e}")))?;
        if entry.is_dir() {
            continue;
        }
        let inner = format!("{name}!{}", entry.name());
        let mut data = Vec::new();
        entry
            .read_to_end(&mut data)
            .map_err(|e| io(Path::new(&inner), e))?;
        scan_bytes(&inner, &data, list, originals, out);
    }
    Ok(())
}

/// Every place any form of any mark, or a redaction marker such as "[REDACTED]", is in `roots` (folders or files; a zip is opened and each file in it searched):
/// as is, in any case, HTML-escaped, URL-encoded, JSON-escaped, and its base64. Empty: none of it is there.
pub fn find_leaks(roots: &[PathBuf], originals: &[String]) -> Result<Vec<Leak>, RedactError> {
    let mut out = Vec::new();
    let list = needles(originals, true);
    for root in roots {
        if !root.exists() {
            continue;
        }
        let base = if root.is_file() {
            root.parent().unwrap_or(root).to_path_buf()
        } else {
            root.clone()
        };
        for path in walk_files(root)? {
            let bytes = fs::read(&path).map_err(|e| io(&path, e))?;
            let rel = path
                .strip_prefix(&base)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let name = if root.is_file() {
                rel
            } else {
                format!(
                    "{}/{rel}",
                    root.file_name().unwrap_or_default().to_string_lossy()
                )
            };
            if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
            {
                scan_zip(&name, &bytes, &list, originals, &mut out)?;
            }
            scan_bytes(&name, &bytes, &list, originals, &mut out);
            // Its path too (a snap named for what was redacted): reported without the name.
            let mut in_name = Vec::new();
            scan_bytes(&name, name.as_bytes(), &list, originals, &mut in_name);
            let root_name = root.file_name().unwrap_or_default().to_string_lossy();
            out.extend(in_name.into_iter().map(|l| Leak {
                file: format!("{root_name}: a file name"),
                ..l
            }));
        }
    }
    Ok(out)
}

/// Each place any form of any mark is in one file's bytes (`name` names it in the report), as [`find_leaks`] looks,
/// but not for markers: for files that aren't a build (a shared demo's own files).
pub fn marks_in(name: &str, bytes: &[u8], originals: &[String]) -> Vec<Leak> {
    let mut out = Vec::new();
    if !originals.is_empty() {
        scan_marks(name, bytes, &needles(originals, true), originals, &mut out);
    }
    out
}

/// Adds a text mark to the demo's `redact.json` (made if there's none). False when it was already there.
pub fn add_text(dir: &Path, from: &str, block: bool) -> Result<bool, RedactError> {
    let path = dir.join(REDACT_JSON);
    let mut v: serde_json::Value = match fs::read(&path) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| RedactError::Json(path.clone(), e))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::json!({ "version": 1 }),
        Err(e) => return Err(io(&path, e)),
    };
    let from = from.trim();
    if from.chars().count() < MIN_LEN {
        return Err(RedactError::Image(format!(
            "a mark needs at least {MIN_LEN} characters"
        )));
    }
    let list = v
        .as_object_mut()
        .ok_or_else(|| RedactError::Image(format!("{} isn't an object", path.display())))?
        .entry("text")
        .or_insert_with(|| serde_json::json!([]));
    let list = list
        .as_array_mut()
        .ok_or_else(|| RedactError::Image("redact.json text isn't a list".into()))?;
    if list.iter().any(|t| t["from"].as_str() == Some(from)) {
        return Ok(false);
    }
    let mut mark = serde_json::json!({ "from": from });
    if block {
        mark["as"] = "block".into();
    }
    list.push(mark);
    let text = serde_json::to_string_pretty(&v).expect("marks serialize");
    ignore_redact(dir)?;
    fs::write(&path, format!("{text}\n")).map_err(|e| io(&path, e))?;
    Ok(true)
}

/// `redact.json` holds the originals: whatever writes it makes sure the demo's `.gitignore` keeps it out (a demo made
/// before the template listed it too).
pub fn ignore_redact(dir: &Path) -> Result<(), RedactError> {
    let path = dir.join(".gitignore");
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(io(&path, e)),
    };
    if text
        .lines()
        .any(|l| matches!(l.trim(), "redact.json" | "/redact.json"))
    {
        return Ok(());
    }
    let sep = if text.is_empty() || text.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    let add = format!(
        "{text}{sep}# What was redacted (it holds the originals): kept on this computer only.\n{REDACT_JSON}\n"
    );
    fs::write(&path, add).map_err(|e| io(&path, e))
}

/// The check's report (`.out/redact-report.json`): how many marks, where any were found, by label.
#[derive(Debug, Default, Serialize)]
pub struct RedactReport {
    pub marks: usize,
    pub images: usize,
    pub searched: Vec<String>,
    pub leaks: Vec<Leak>,
}

impl RedactReport {
    pub fn pass(&self) -> bool {
        self.leaks.is_empty()
    }
    /// One line per leak (at most `max`), for a terminal.
    pub fn lines(&self, max: usize) -> Vec<String> {
        let mut v: Vec<String> = self.leaks.iter().take(max).map(Leak::to_string).collect();
        if self.leaks.len() > max {
            v.push(format!("… and {} more", self.leaks.len() - max));
        }
        v
    }
}

/// Checks `roots` against the demo's marks and writes the report to the demo's `.out`.
pub fn check(dir: &Path, roots: &[PathBuf]) -> Result<RedactReport, RedactError> {
    let marks = Marks::for_demo(dir)?;
    let originals = marks.originals();
    let report = RedactReport {
        marks: originals.len(),
        images: marks.regions.iter().map(|r| r.images.len()).sum(),
        searched: roots
            .iter()
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .collect(),
        leaks: find_leaks(roots, &originals)?,
    };
    let out = dir.join(".out");
    fs::create_dir_all(&out).map_err(|e| io(&out, e))?;
    let path = out.join(REPORT_JSON);
    let text = serde_json::to_string_pretty(&report).expect("report serializes");
    fs::write(&path, format!("{text}\n")).map_err(|e| io(&path, e))?;
    Ok(report)
}

// ---- images --------------------------------------------------------------------------------------------------------

const FILL: [u8; 4] = [0x1b, 0x1b, 0x1b, 0xff];

/// x, y, width, height, in the image's own pixels.
type Rect = (f64, f64, f64, f64);

fn solid_png(w: u32, h: u32) -> Result<Vec<u8>, RedactError> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w.max(1), h.max(1));
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc
            .write_header()
            .map_err(|e| RedactError::Image(e.to_string()))?;
        let data: Vec<u8> = FILL
            .iter()
            .copied()
            .cycle()
            .take(w.max(1) as usize * h.max(1) as usize * 4)
            .collect();
        writer
            .write_image_data(&data)
            .map_err(|e| RedactError::Image(e.to_string()))?;
    }
    Ok(out)
}

/// A PNG with the rectangles painted solid: decoded, painted pixel by pixel, encoded again (RGBA, 8 bits).
pub fn paint_png(bytes: &[u8], rects: &[Rect]) -> Result<Vec<u8>, RedactError> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec
        .read_info()
        .map_err(|e| RedactError::Image(e.to_string()))?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| RedactError::Image("image too large".into()))?;
    let mut buf = vec![0; size];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| RedactError::Image(e.to_string()))?;
    let (w, h) = (info.width as usize, info.height as usize);
    let channels = match info.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return solid_png(w as u32, h as u32),
    };
    let mut rgba = Vec::with_capacity(w * h * 4);
    for px in buf[..w * h * channels].chunks(channels) {
        rgba.extend_from_slice(&match channels {
            1 => [px[0], px[0], px[0], 255],
            2 => [px[0], px[0], px[0], px[1]],
            3 => [px[0], px[1], px[2], 255],
            _ => [px[0], px[1], px[2], px[3]],
        });
    }
    for &(x, y, rw, rh) in rects {
        let x0 = x.floor().max(0.0) as usize;
        let y0 = y.floor().max(0.0) as usize;
        let x1 = ((x + rw).ceil().max(0.0) as usize).min(w);
        let y1 = ((y + rh).ceil().max(0.0) as usize).min(h);
        for row in y0..y1 {
            for col in x0..x1 {
                let i = (row * w + col) * 4;
                rgba[i..i + 4].copy_from_slice(&FILL);
            }
        }
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w as u32, h as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc
            .write_header()
            .map_err(|e| RedactError::Image(e.to_string()))?;
        writer
            .write_image_data(&rgba)
            .map_err(|e| RedactError::Image(e.to_string()))?;
    }
    Ok(out)
}

/// Width and height of a JPEG, GIF or PNG from its header.
fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.starts_with(b"\x89PNG") && bytes.len() >= 24 {
        let be = |i: usize| u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap());
        return Some((be(16), be(20)));
    }
    if bytes.starts_with(b"GIF8") && bytes.len() >= 10 {
        let le = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]) as u32;
        return Some((le(6), le(8)));
    }
    if bytes.starts_with(&[0xff, 0xd8]) {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            let m = bytes[i + 1];
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if (0xc0..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

/// Paints each region's images in the built assets (`data/assets`): a PNG's pixels under the region solid; any other
/// image (JPEG, GIF, WebP, SVG) replaced whole by a solid image of the same size. Returns how many files changed.
pub fn paint_images(data: &Path, marks: &Marks) -> Result<usize, RedactError> {
    let mut by_file: Vec<(PathBuf, Vec<Rect>)> = Vec::new();
    for paint in marks.regions.iter().flat_map(|r| r.images.iter()) {
        let path = paint.src.split(['?', '#']).next().unwrap_or("");
        let Some(name) = path.strip_prefix("/assets/") else {
            continue;
        };
        if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
            continue;
        }
        let file = data.join("assets").join(name);
        let rect = (paint.x, paint.y, paint.w, paint.h);
        match by_file.iter_mut().find(|(f, _)| *f == file) {
            Some((_, rects)) => rects.push(rect),
            None => by_file.push((file, vec![rect])),
        }
    }
    let mut changed = 0;
    for (file, rects) in by_file {
        let Ok(bytes) = fs::read(&file) else {
            continue;
        };
        let ext = file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let out = if bytes.starts_with(b"\x89PNG") {
            paint_png(&bytes, &rects)?
        } else if ext == "svg" || bytes.starts_with(b"<") {
            let (w, h) = rects.iter().fold((1.0f64, 1.0f64), |(w, h), r| {
                (w.max(r.0 + r.2), h.max(r.1 + r.3))
            });
            format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\"><rect width=\"{w}\" height=\"{h}\" fill=\"#1b1b1b\"/></svg>"
            )
            .into_bytes()
        } else {
            let (w, h) = dimensions(&bytes).unwrap_or_else(|| {
                rects.iter().fold((1, 1), |(w, h), r| {
                    (
                        w.max((r.0 + r.2).ceil() as u32),
                        h.max((r.1 + r.3).ceil() as u32),
                    )
                })
            });
            solid_png(w, h)?
        };
        if out != bytes {
            let mut f = fs::File::create(&file).map_err(|e| io(&file, e))?;
            f.write_all(&out).map_err(|e| io(&file, e))?;
            changed += 1;
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adding_a_mark_keeps_redact_json_out_of_git() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(".gitignore"), ".out/").unwrap();
        add_text(dir.path(), "Contoso 4471", false).unwrap();
        add_text(dir.path(), "Fabrikam 12", false).unwrap();
        let ignore = fs::read_to_string(dir.path().join(".gitignore")).unwrap();
        assert!(ignore.starts_with(".out/\n#"), "{ignore}");
        assert_eq!(ignore.lines().filter(|l| *l == "redact.json").count(), 1);
    }

    #[test]
    fn shape_keeps_letters_digits_case_and_punctuation() {
        let s = shape("Contoso 4471-B, Jessica");
        assert_eq!(s.chars().count(), "Contoso 4471-B, Jessica".chars().count());
        for (a, b) in "Contoso 4471-B, Jessica".chars().zip(s.chars()) {
            assert_eq!(a.is_ascii_digit(), b.is_ascii_digit());
            assert_eq!(a.is_alphabetic(), b.is_alphabetic());
            assert_eq!(a.is_uppercase(), b.is_uppercase());
            if !a.is_alphanumeric() {
                assert_eq!(a, b);
            }
        }
        assert_eq!(s, shape("Contoso 4471-B, Jessica"));
        assert_ne!(s.to_lowercase(), "contoso 4471-b, jessica");
        // The same function as the JavaScript half: one fixed value both test.
        assert_eq!(shape("Contoso 4471"), "Vefewof 4863");
    }

    #[test]
    fn every_form_is_swapped_and_found() {
        let originals = vec!["Jessica's Contoso".to_owned()];
        let text = "a Jessica's Contoso b JESSICA'S CONTOSO c Jessica&#39;s Contoso d Jessica%27s%20Contoso e Jessica's+Contoso";
        let (out, n) = redact_text(text, &originals, false);
        assert_eq!(n, 5, "{out}");
        assert!(!out.to_lowercase().contains("contoso"), "{out}");
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("clean.html"), &out).unwrap();
        fs::write(
            tmp.path().join("b64.js"),
            format!("x{}y", STANDARD.encode("--Jessica's Contoso--")),
        )
        .unwrap();
        let leaks = find_leaks(&[tmp.path().to_path_buf()], &originals).unwrap();
        assert_eq!(leaks.len(), 1, "{leaks:?}");
        assert!(leaks[0].file.ends_with("b64.js") && leaks[0].form == "base64");
        let shown = leaks[0].to_string();
        assert!(!shown.to_lowercase().contains("contoso") && shown.contains("J…"));
    }

    #[test]
    fn neutral_keeps_the_shape_and_is_known_again() {
        let guid = "72f988bf-86f1-41af-91ab-2d7cd011db47";
        let n = neutral(guid);
        assert_ne!(n, guid);
        assert!(
            n.chars()
                .zip(guid.chars())
                .all(|(a, b)| (a == '-') == (b == '-') && (a.is_ascii_hexdigit() || a == '-'))
        );
        assert!(is_neutral(&n) && !is_neutral(guid));
        assert_eq!(neutral(&n), n, "neutral twice is the same");
        let tok = "4l4JyRSjQx6bchkWNEKU0w%3D%3D";
        let t = neutral(tok);
        assert!(
            t.ends_with("%3D%3D") && t.len() == tok.len() && is_neutral(&t),
            "{t}"
        );
        for (a, b) in tok.chars().zip(t.chars()) {
            assert_eq!(a.is_ascii_digit(), b.is_ascii_digit());
            assert_eq!(a.is_ascii_uppercase(), b.is_ascii_uppercase());
        }
        // The same function as the JavaScript half: one fixed value both test.
        assert_eq!(neutral("seth@example.com"), "vdkv@hjtiyyz.zbw");
        assert_eq!(neutral(guid), "d2f77096-6764-10b5-0682-38230b4b3d1c");
        assert_eq!(t, "5a2QcJLcLw3jjqfGNMEZ4e%3D%3D");
    }

    #[test]
    fn whole_words_only_and_never_css_code_or_class_names() {
        let originals = vec!["Max".to_owned()];
        let html = r#"<style>.x{max-width:9px;content:"Max"}</style><p class="Max max-w" style="max-width:3px;background:url(/Max.png)">Max Maximize max</p>"#;
        let (out, n) = redact_text(html, &originals, false);
        let to = shape("Max");
        assert_eq!(n, 4, "{out}");
        assert!(
            out.contains("max-width:9px")
                && out.contains("max-width:3px")
                && out.contains(r#"class="Max max-w""#)
                && out.contains("Maximize")
                && out.contains(&format!(r#"content:"{to}""#))
                && out.contains(&format!("url(/{to}.png)"))
                && out.contains(&format!(">{to} Maximize {}<", to.to_lowercase())),
            "{out}"
        );
        let (css, _) = redact_text(".a{max-height:1px}", &originals, true);
        assert_eq!(css, ".a{max-height:1px}");
        // The check looks the same way: what's left (CSS, class names, "Maximize") isn't a leak.
        assert!(marks_in("a.html", out.as_bytes(), &originals).is_empty());
        assert_eq!(marks_in("a.html", b"<b>Max</b>", &originals).len(), 1);
    }

    #[test]
    fn capitals_beyond_ascii_are_found_and_swapped() {
        let originals = vec!["Jürgen Müller".to_owned()];
        let (out, n) = redact_text("<p>JÜRGEN MÜLLER, jürgen müller</p>", &originals, false);
        assert_eq!(n, 2, "{out}");
        assert!(!out.to_lowercase().contains("müller"), "{out}");
        assert_eq!(
            marks_in("a.txt", "x JÜRGEN MÜLLER".as_bytes(), &originals).len(),
            1
        );
    }

    #[test]
    fn a_marker_fails_the_check() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(
            tmp.path().join("a.html"),
            "<a href=\"/x?tid=%5BREDACTED%5D\">x</a> [Redacted] &lt;redacted&gt; (removed) data-sc-redacted",
        )
        .unwrap();
        let leaks = find_leaks(&[tmp.path().to_path_buf()], &[]).unwrap();
        assert_eq!(
            leaks.iter().filter(|l| l.form == "marker").count(),
            3,
            "{leaks:?}"
        );
    }

    #[test]
    fn a_zip_is_opened_and_each_file_searched() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("export.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        z.start_file("demo/snaps/a.html", opts).unwrap();
        z.write_all(b"<p>Supplier CONTOSO 4471</p>").unwrap();
        z.finish().unwrap();
        let leaks = find_leaks(&[path], &["Contoso 4471".to_owned()]).unwrap();
        assert_eq!(leaks.len(), 1, "{leaks:?}");
        assert_eq!(leaks[0].file, "export.zip!demo/snaps/a.html");
        assert_eq!(leaks[0].offset, 12);
    }

    #[test]
    fn a_png_region_is_painted_solid() {
        let mut src = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut src, 4, 4);
            enc.set_color(png::ColorType::Rgb);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[200u8; 48]).unwrap();
        }
        let out = paint_png(&src, &[(1.0, 1.0, 2.0, 2.0)]).unwrap();
        let mut r = png::Decoder::new(std::io::Cursor::new(out))
            .read_info()
            .unwrap();
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        r.next_frame(&mut buf).unwrap();
        let px = |x: usize, y: usize| &buf[(y * 4 + x) * 4..(y * 4 + x) * 4 + 4];
        assert_eq!(px(1, 1), FILL);
        assert_eq!(px(2, 2), FILL);
        assert_eq!(px(0, 0), [200, 200, 200, 255]);
        assert_eq!(px(3, 3), [200, 200, 200, 255]);
    }
}
