//! Detection and redaction of sensitive text in captured material.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::fingerprint::{FileHash, WalkError, sha256, walk};

/// What the scrub has already found in a file, by its content: the SHA-256 of its bytes with its extension, raw or
/// built, the allowlist and this scrubber's own source (so a change to any of them scans everything again). A raw
/// capture's findings are kept (kind and line only, never the text), since raw is only reported on. A built file is
/// kept only when it's clean: one with a finding is scanned and redacted every time. The cache is a text file, one
/// line per file content, written whole per line (a line cut short by a crash is ignored, never half-read).
/// `SCENECAST_SCRUB_CACHE=off` turns it off.
pub struct ScrubCache {
    path: Option<PathBuf>,
    salt: [u8; 32],
    known: HashMap<String, Vec<Finding>>,
    added: Vec<(String, Vec<Finding>)>,
    used: HashSet<String>,
    pub hits: usize,
    pub scanned: usize,
}

/// A cache file over this size is written again with only what the last build used.
const CACHE_COMPACT_BYTES: u64 = 4 << 20;

impl ScrubCache {
    /// The demo's cache (`.out/scrub-cache.txt`), or none when `SCENECAST_SCRUB_CACHE=off`.
    pub fn for_demo(dir: &Path, allowlist: &[String]) -> Option<Self> {
        if std::env::var_os("SCENECAST_SCRUB_CACHE").is_some_and(|v| v == "off") {
            return None;
        }
        Some(Self::at(
            Some(dir.join(".out").join("scrub-cache.txt")),
            allowlist,
        ))
    }

    /// A cache kept in `path` (`None`: in memory only).
    pub fn at(path: Option<PathBuf>, allowlist: &[String]) -> Self {
        let mut salt = Sha256::new();
        salt.update(include_bytes!("scrub.rs"));
        salt.update(include_bytes!("redact.rs"));
        for a in allowlist {
            salt.update((a.len() as u64).to_le_bytes());
            salt.update(a.as_bytes());
        }
        let known = path
            .as_ref()
            .and_then(|p| fs::read_to_string(p).ok())
            .map(|s| parse_cache(&s))
            .unwrap_or_default();
        Self {
            path,
            salt: salt.finalize().into(),
            known,
            added: Vec::new(),
            used: HashSet::new(),
            hits: 0,
            scanned: 0,
        }
    }

    /// `record`: the tree's record of values its scrubs made (MADE_FILE), which decides what's a credential.
    fn key(&self, source: &str, ext: &str, content: &[u8; 32], record: &[u8]) -> String {
        let mut h = Sha256::new();
        h.update(self.salt);
        h.update(sha256(record));
        h.update(source.as_bytes());
        h.update([0]);
        h.update(ext.to_ascii_lowercase().as_bytes());
        h.update([0]);
        h.update(content);
        format!("{:x}", h.finalize())
    }

    fn remember(&mut self, key: String, findings: Vec<Finding>) {
        self.used.insert(key.clone());
        if !self.known.contains_key(&key) {
            self.known.insert(key.clone(), findings.clone());
            self.added.push((key, findings));
        }
    }

    /// Writes what this build found that the cache didn't have.
    pub fn save(&mut self) -> std::io::Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if self.added.is_empty() {
            return Ok(());
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let big = fs::metadata(path).is_ok_and(|m| m.len() > CACHE_COMPACT_BYTES);
        if big {
            // Only what this build used: written aside, then put in place whole.
            let mut text = String::new();
            for (key, findings) in self.known.iter().filter(|(k, _)| self.used.contains(*k)) {
                text.push_str(&cache_line(key, findings));
            }
            let tmp = path.with_extension("txt.tmp");
            fs::write(&tmp, text)?;
            fs::rename(&tmp, path)?;
        } else {
            let mut text = String::new();
            for (key, findings) in &self.added {
                text.push_str(&cache_line(key, findings));
            }
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)?
                .write_all(text.as_bytes())?;
        }
        self.added.clear();
        Ok(())
    }
}

fn cache_line(key: &str, findings: &[Finding]) -> String {
    let list: Vec<String> = findings
        .iter()
        .map(|f| format!("{},{},{}", f.kind, f.line, u8::from(f.credential)))
        .collect();
    format!("{key}\t{}\t{}\n", findings.len(), list.join(";"))
}

fn parse_cache(text: &str) -> HashMap<String, Vec<Finding>> {
    let kind_of = |k: &str| {
        rules()
            .iter()
            .map(|r| r.kind)
            .chain(["script"])
            .find(|x| *x == k)
    };
    let mut out = HashMap::new();
    'lines: for line in text.lines() {
        let mut parts = line.split('\t');
        let (Some(key), Some(Ok(count)), Some(list), None) = (
            parts.next(),
            parts.next().map(str::parse::<usize>),
            parts.next(),
            parts.next(),
        ) else {
            continue;
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let mut findings = Vec::new();
        for item in list.split(';').filter(|x| !x.is_empty()) {
            let mut fields = item.split(',');
            let (Some(kind), Some(Ok(line)), Some(cred @ ("0" | "1")), None) = (
                fields.next().and_then(kind_of),
                fields.next().map(str::parse::<usize>),
                fields.next(),
                fields.next(),
            ) else {
                continue 'lines;
            };
            findings.push(Finding {
                kind,
                line,
                credential: cred == "1",
            });
        }
        if findings.len() == count {
            out.insert(key.to_owned(), findings);
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Finding {
    pub kind: &'static str,
    pub line: usize,
    pub credential: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileFinding {
    pub source: &'static str,
    pub file: String,
    #[serde(flatten)]
    pub finding: Finding,
}

#[derive(Debug, Default, Serialize)]
pub struct ScrubReport {
    pub findings: Vec<FileFinding>,
}

impl ScrubReport {
    pub fn has_credentials(&self) -> bool {
        self.findings.iter().any(|f| f.finding.credential)
    }
}

#[derive(Debug, Error)]
pub enum ScrubError {
    #[error("scrub: {path}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("scrub: symbolic link not allowed: {0}")]
    Symlink(PathBuf),
    #[error("scrub: capture text is not valid UTF-8: {0}")]
    InvalidText(PathBuf),
}

fn io_error(path: &Path, source: std::io::Error) -> ScrubError {
    ScrubError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// Inspect text in a tree, optionally replacing sensitive text in place.
/// Binary files are left untouched; symlinks are rejected rather than followed.
pub fn scrub_tree(
    root: &Path,
    source: &'static str,
    allowlist: &[String],
    redact: bool,
    report: &mut ScrubReport,
) -> Result<(), ScrubError> {
    scrub_tree_cached(root, source, allowlist, redact, report, None).map(|_| ())
}

/// One file scanned (or found in the cache).
struct Scanned {
    file: String,
    findings: Vec<Finding>,
    hash: FileHash,
    key: Option<String>,
    /// Remember these findings for this content.
    keep: bool,
    hit: bool,
}

/// [`scrub_tree`], files read and scanned on several threads, skipping content the cache has already scanned.
/// Returns each file's hash as it is now (after any redaction), in the tree's order, for its fingerprint.
pub fn scrub_tree_cached(
    root: &Path,
    source: &'static str,
    allowlist: &[String],
    redact: bool,
    report: &mut ScrubReport,
    mut cache: Option<&mut ScrubCache>,
) -> Result<Vec<FileHash>, ScrubError> {
    let paths = walk(root).map_err(|e| match e {
        WalkError::Io(path, source) => io_error(&path, source),
        WalkError::Symlink(path) => ScrubError::Symlink(path),
    })?;
    let lookup = cache.as_deref();
    let scanned = crate::par::map(&paths, |path| {
        scan_file(root, path, source, allowlist, redact, lookup)
    });
    let mut hashes = Vec::with_capacity(scanned.len());
    for result in scanned {
        let s = result?;
        if let Some(c) = cache.as_deref_mut() {
            if s.hit {
                c.hits += 1;
            } else if s.key.is_some() {
                c.scanned += 1;
            }
            if let Some(key) = s.key.clone().filter(|_| s.keep) {
                c.remember(key, s.findings.clone());
            }
        }
        report
            .findings
            .extend(s.findings.into_iter().map(|finding| FileFinding {
                source,
                file: s.file.clone(),
                finding,
            }));
        hashes.push(s.hash);
    }
    Ok(hashes)
}

fn scan_file(
    root: &Path,
    path: &Path,
    source: &'static str,
    allowlist: &[String],
    redact: bool,
    cache: Option<&ScrubCache>,
) -> Result<Scanned, ScrubError> {
    let bytes = fs::read(path).map_err(|e| io_error(path, e))?;
    let relative = path.strip_prefix(root).expect("walk stays under root");
    let relative = if relative.as_os_str().is_empty() {
        Path::new(path.file_name().unwrap_or_default())
    } else {
        relative
    };
    let file = relative.to_string_lossy().replace('\\', "/");
    let mut hash = FileHash {
        name: file.clone(),
        len: bytes.len() as u64,
        sha256: sha256(&bytes),
    };
    let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
    let text_capture = ["html", "htm", "svg", "json", "css", "js", "mjs"]
        .iter()
        .any(|candidate| ext.eq_ignore_ascii_case(candidate));
    let mut out = Scanned {
        file,
        findings: Vec::new(),
        hash: hash.clone(),
        key: None,
        keep: false,
        hit: false,
    };
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return if text_capture {
            Err(ScrubError::InvalidText(path.to_path_buf()))
        } else {
            Ok(out)
        };
    };
    if text.contains('\0') {
        return if text_capture {
            Err(ScrubError::InvalidText(path.to_path_buf()))
        } else {
            Ok(out)
        };
    }
    // The tree's record as it is now, for the check and the cache key alike.
    let record = fs::read(root.join(MADE_FILE)).unwrap_or_default();
    let keys = cache.map(|c| {
        (
            c.key(source, ext, &hash.sha256, &record),
            c.key(source, ext, &hash.sha256, &[]),
        )
    });
    if let (Some(c), Some((with_record, clean))) = (cache, &keys) {
        // A finding holds only with the record it was made with; a clean result that needed no recorded value holds
        // with any record.
        let found = c
            .known
            .get(with_record)
            .filter(|f| f.is_empty() || !redact)
            .map(|f| (f, with_record))
            .or_else(|| {
                c.known
                    .get(clean)
                    .filter(|f| f.is_empty())
                    .map(|f| (f, clean))
            });
        if let Some((found, key)) = found {
            out.findings = found.clone();
            out.hit = true;
            out.keep = true;
            out.key = Some(key.clone());
            return Ok(out);
        }
    }
    SCOPE.with(|s| {
        *s.borrow_mut() = Some(Scope {
            record: record_of(&record),
            own: source != "raw",
            hits: std::cell::Cell::new(0),
            mine: std::cell::RefCell::new(HashSet::new()),
        })
    });
    let scanned = scan_text(path, text, ext, source, allowlist, redact, &mut hash);
    let hits = SCOPE.with(|s| s.borrow_mut().take().map_or(0, |s| s.hits.get()));
    let (findings, keep, changed) = scanned?;
    if let Some((with_record, clean)) = keys {
        out.key = Some(if findings.is_empty() && hits == 0 {
            clean
        } else {
            with_record
        });
    }
    out.keep = keep;
    if changed {
        out.hash = hash;
    }
    out.findings = findings;
    Ok(out)
}

/// A file's text scanned (and redacted, for a built file): its findings, whether its cache entry is kept, and whether
/// it was rewritten.
fn scan_text(
    path: &Path,
    text: &str,
    ext: &str,
    source: &str,
    allowlist: &[String],
    redact: bool,
    hash: &mut FileHash,
) -> Result<(Vec<Finding>, bool, bool), ScrubError> {
    let mut decoded_findings = Vec::new();
    let mut decoded = None;
    if ext.eq_ignore_ascii_case("json")
        && let Ok(mut json) = serde_json::from_str::<serde_json::Value>(text)
    {
        scrub_json_strings(&mut json, None, allowlist, &mut decoded_findings);
        decoded = Some(serde_json::to_string(&json).expect("JSON value serializes"));
    }
    let (mut scrubbed, mut findings) = scrub_text(decoded.as_deref().unwrap_or(text), allowlist);
    findings.extend(decoded_findings);
    if findings.is_empty() {
        scrubbed = text.to_owned();
    }
    if source == "built" && contains_script(ext, text) {
        findings.push(Finding {
            kind: "script",
            line: 0,
            credential: true,
        });
    }
    // Raw is only reported on, so its findings are kept; a built file only when clean (else it's redacted again).
    let keep = findings.is_empty() || !redact;
    let mut changed = false;
    if redact && scrubbed != text {
        fs::write(path, &scrubbed).map_err(|e| io_error(path, e))?;
        hash.len = scrubbed.len() as u64;
        hash.sha256 = sha256(scrubbed.as_bytes());
        changed = true;
    }
    Ok((findings, keep, changed))
}

/// Captures scanned as they arrive (while recording), so the build after Stop finds them in the cache. Keeps what it
/// has seen by size and time; a file still being written (changed in the last second) waits for the next look. A file
/// it can't read yet is tried again next time. Never redacts: raw is only reported on.
pub struct Prescan {
    root: PathBuf,
    seen: HashMap<PathBuf, (u64, std::time::SystemTime)>,
}

/// What one look found.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PrescanReport {
    pub scanned: usize,
    pub from_cache: usize,
    pub credentials: usize,
}

impl Prescan {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            seen: HashMap::new(),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Scans what's new under the root on `threads` threads, into the cache `open` gives (saved). Nothing new:
    /// nothing is opened.
    pub fn look(
        &mut self,
        open: impl FnOnce() -> Option<(Vec<String>, ScrubCache)>,
        threads: usize,
    ) -> PrescanReport {
        let Ok(paths) = walk(&self.root) else {
            return PrescanReport::default();
        };
        let settled = std::time::SystemTime::now() - std::time::Duration::from_secs(1);
        let new: Vec<(PathBuf, (u64, std::time::SystemTime))> = paths
            .into_iter()
            .filter_map(|p| {
                let m = fs::metadata(&p).ok()?;
                let stamp = (m.len(), m.modified().ok()?);
                (self.seen.get(&p) != Some(&stamp) && stamp.1 <= settled).then_some((p, stamp))
            })
            .collect();
        if new.is_empty() {
            return PrescanReport::default();
        }
        let Some((allowlist, mut cache)) = open() else {
            return PrescanReport::default();
        };
        let lookup = &cache;
        let root = self.root.clone();
        let results = crate::par::map_on(threads, &new, |(path, _)| {
            scan_file(&root, path, "raw", &allowlist, false, Some(lookup))
        });
        let mut report = PrescanReport::default();
        for ((path, stamp), result) in new.into_iter().zip(results) {
            let Ok(s) = result else { continue };
            if s.hit {
                report.from_cache += 1;
            } else if s.key.is_some() {
                report.scanned += 1;
            }
            report.credentials += s.findings.iter().filter(|f| f.credential).count();
            if let Some(key) = s.key {
                cache.remember(key, s.findings);
            }
            self.seen.insert(path, stamp);
        }
        let _ = cache.save();
        report
    }
}

fn scrub_json_strings(
    value: &mut serde_json::Value,
    key: Option<&str>,
    allowlist: &[String],
    findings: &mut Vec<Finding>,
) {
    match value {
        serde_json::Value::String(text) => {
            let prefix = key
                .filter(|key| credential_key(key))
                .map(|key| format!("{key}="))
                .unwrap_or_default();
            let input = format!("{prefix}{text}");
            let at = (!prefix.is_empty()).then_some(prefix.len());
            JSON_VALUE_AT.with(|a| a.set(at));
            let (output, mut found) = scrub_text(&input, allowlist);
            JSON_VALUE_AT.with(|a| a.set(None));
            for finding in &mut found {
                finding.line = 0;
            }
            findings.extend(found);
            if output != input {
                *text = output.strip_prefix(&prefix).unwrap_or(&output).to_owned();
            }
        }
        serde_json::Value::Array(values) => {
            for item in values {
                scrub_json_strings(item, None, allowlist, findings);
            }
        }
        serde_json::Value::Object(values) => {
            for (key, item) in values {
                scrub_json_strings(item, Some(key), allowlist, findings);
            }
        }
        serde_json::Value::Number(_) | serde_json::Value::Bool(_) => {
            if let Some(key) = key.filter(|key| credential_key(key)) {
                let (_, mut found) = scrub_text(&format!("{key}={value}"), allowlist);
                if found.iter().any(|finding| finding.credential) {
                    for finding in &mut found {
                        finding.line = 0;
                    }
                    findings.extend(found);
                    *value = serde_json::Value::String(crate::redact::neutral(&value.to_string()));
                }
            }
        }
        _ => {}
    }
}

fn credential_key(key: &str) -> bool {
    let input = format!("{key}=x");
    let pattern = &rules()
        .iter()
        .find(|rule| rule.kind == "credential")
        .expect("credential rule exists")
        .pattern;
    pattern
        .find(&input)
        .is_some_and(|matched| matched.start() == 0 && matched.end() == input.len())
}

pub(crate) fn contains_script(ext: &str, text: &str) -> bool {
    static SCRIPT: OnceLock<Regex> = OnceLock::new();
    let pattern = SCRIPT.get_or_init(|| {
        Regex::new(
            r#"(?i)<script(?:\s|/|>)|<[a-z][^>]*\s+on[a-z0-9_-]+\s*=|<[a-z][^>]*\s+(?:href|src|action|formaction|xlink:href)\s*=\s*['"]?\s*javascript\s*:"#,
        )
        .unwrap()
    });
    if ext.eq_ignore_ascii_case("js") || ext.eq_ignore_ascii_case("mjs") || pattern.is_match(text) {
        return true;
    }
    fn strings_contain_script(value: &serde_json::Value, pattern: &Regex) -> bool {
        match value {
            serde_json::Value::String(value) => pattern.is_match(value),
            serde_json::Value::Array(values) => {
                values.iter().any(|v| strings_contain_script(v, pattern))
            }
            serde_json::Value::Object(values) => {
                values.values().any(|v| strings_contain_script(v, pattern))
            }
            _ => false,
        }
    }
    ext.eq_ignore_ascii_case("json")
        && serde_json::from_str(text).is_ok_and(|value| strings_contain_script(&value, pattern))
}

struct Rule {
    kind: &'static str,
    pattern: Regex,
    credential: bool,
}

fn rules() -> &'static [Rule] {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        [
            ("jwt", r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b", true),
            ("bearer-token", r"(?i)\bbearer\s+[a-z0-9._~+/\-]+", true),
            ("credential", r#"(?i)\b(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|client[_-]?secret|secret|secret[_-]?key|access[_-]?key|private[_-]?key|password|passwd|accountkey|sharedaccesskey|sharedaccesssignature|authorization|set-cookie|cookie)\b["'\\]*\s*[:=]\s*["'\\]*(?P<value>[a-z0-9%._~+/\-=]+)"#, true),
            // An environment variable named like a credential (SUPABASE_ACCESS_TOKEN, MY_SERVICE_KEY): its value, when it
            // has letters and digits (checked below; a lowercase id field such as revision_token isn't one).
            ("env-credential", r#"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PAT|CREDENTIALS?)\b["'\\]*\s*[:=]\s*["'\\]*(?P<value>[A-Za-z0-9%._~+/\-=]{12,})"#, true),
            ("supabase-token", r"\bsbp_[0-9a-f]{40}\b", true),
            ("sas-signature", r"(?i)[?&;](?:sig|signature)=(?P<value>[a-z0-9%._~+/\-=]+)", true),
            ("private-key", r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----", true),
            ("github-token", r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b", true),
            ("aws-access-key", r"\bAKIA[0-9A-Z]{16}\b", true),
            ("email", r"(?i)\b[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b", false),
            ("tenant-id", r#"(?i)\b(?:tenant[_-]?id|tenantid|tid)\b[\s"'\\:=]+(?P<value>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b"#, false),
            ("tenant-id", r"(?i)\b(?:login\.microsoftonline\.com|login\.windows\.net)/(?P<value>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b", false),
        ]
        .into_iter()
        .map(|(kind, pattern, credential)| Rule {
            kind,
            pattern: Regex::new(pattern).expect("static scrub pattern"),
            credential,
        })
        .collect()
    })
}

/// Look-alikes that aren't personal data: a Teams or Skype conversation ID (`19:…@thread.v2`, `@thread.tacv2`,
/// `@unq.gbl.spaces`) and a package version (`name@1.0.0`) aren't emails, and Fluent's `data-tid` (a test ID) isn't a tenant ID. Redacting them broke
/// the controls they name (the recorded clicks find Teams' chat list by them) and changed nothing a person could read.
fn not_personal(kind: &str, text: &str, key_start: usize, matched: &str) -> bool {
    match kind {
        "email" => {
            let domain = matched
                .rsplit_once('@')
                .map_or("", |(_, d)| d)
                .to_ascii_lowercase();
            // A package and its version (npm's `> ticketbooth@1.0.0 test`): a domain's last label has a letter.
            let tld = domain.rsplit('.').next().unwrap_or("");
            domain.starts_with("thread.")
                || domain == "unq.gbl.spaces"
                || !tld.bytes().any(|b| b.is_ascii_alphabetic())
        }
        "tenant-id" => text[..key_start].to_ascii_lowercase().ends_with("data-"),
        _ => false,
    }
}

/// A `token: …` that isn't one: a CSS selector (`.pl-token:hover {`, `.access-token::before`), whose "value" is a
/// pseudo-class, or a placeholder in a code sample (`Authorization: Bearer $GITHUB_TOKEN`). GitHub's pages are full of
/// both, and the build refused every capture of them.
fn not_a_secret(text: &str, end: usize, value: &str) -> bool {
    const PSEUDO: &[&str] = &[
        "hover",
        "focus",
        "focus-visible",
        "focus-within",
        "active",
        "visited",
        "link",
        "before",
        "after",
        "not",
        "is",
        "where",
        "has",
        "first-child",
        "last-child",
        "nth-child",
        "nth-of-type",
        "first-of-type",
        "last-of-type",
        "only-child",
        "disabled",
        "enabled",
        "checked",
        "empty",
        "root",
        "placeholder",
        "selection",
        "marker",
        "target",
        "hover:not",
        "focus:not",
    ];
    let v = value.to_ascii_lowercase();
    let rest = &text[end..];
    let selector_follows = rest
        .trim_start_matches([' ', '\t'])
        .starts_with(['{', ',', '(', ':', ')', '.', '[', '>', '+', '~']);
    if PSEUDO.contains(&v.as_str()) && selector_follows {
        return true;
    }
    let next = rest.trim_start_matches([' ', '\t']);
    // The scheme of a value that follows: a placeholder in a code sample, or a value a scrub made (the bearer rule
    // reads the value itself).
    (v == "bearer" || v == "basic" || v == "token")
        && (next.starts_with(['$', '<', '{', '%']) || made(whole_at(next, 0)))
}

/// Finds sensitive text: credentials are replaced (neutral text of the same shape), personal data is only reported and
/// left as it is. Allowlisted values apply to PII only, never credentials.
/// Findings deliberately contain neither the matched value nor a preview.
pub fn scrub_text(text: &str, allowlist: &[String]) -> (String, Vec<Finding>) {
    scrub_text_with(text, allowlist, false)
}

/// Only credentials (tokens, keys, secrets) redacted; names, emails and IDs are left as they are.
pub fn scrub_credentials(text: &str) -> (String, Vec<Finding>) {
    scrub_text_with(text, &[], true)
}

/// Credentials redacted in place in every text file of a tree (raw captures from a recorder that left sign-in tokens
/// in the markup), as plain text: nothing else in a file changes, not even a JSON file's layout. Returns how many
/// files changed and how many credentials were redacted.
pub fn redact_credentials(root: &Path) -> Result<(usize, usize), ScrubError> {
    let paths = walk(root).map_err(|e| match e {
        WalkError::Io(path, source) => io_error(&path, source),
        WalkError::Symlink(path) => ScrubError::Symlink(path),
    })?;
    let (mut files, mut found) = (0, 0);
    for path in paths {
        let bytes = fs::read(&path).map_err(|e| io_error(&path, e))?;
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if text.contains('\0') {
            continue;
        }
        let (out, findings) = scrub_credentials(text);
        if out != text {
            fs::write(&path, out).map_err(|e| io_error(&path, e))?;
            files += 1;
            found += findings.len();
        }
    }
    if files > 0 {
        save_made(root)?;
    }
    Ok((files, found))
}

/// The values the scrubs made in this process (the JavaScript build's, read from `.out/replacements-js.json`, a raw
/// tree's `MADE_FILE`, the asset scrub's and this scan's), each neutral text that took a secret's place. A credential match is passed over only
/// when it's one of these: a value that merely looks neutral (`password=1002` has a valid check) is reported.
static MADE: std::sync::RwLock<Option<HashSet<String>>> = std::sync::RwLock::new(None);

/// A neutral value a scrub put in place of a secret (only when it changed it).
pub fn remember_made(original: &str, made: &str) {
    if !made.is_empty() && made != original {
        SCOPE.with(|s| {
            if let Some(s) = s.borrow().as_ref() {
                s.mine.borrow_mut().insert(made.to_owned());
            }
        });
        let mut set = MADE.write().unwrap_or_else(|e| e.into_inner());
        set.get_or_insert_with(HashSet::new).insert(made.to_owned());
    }
}

/// Where a tree keeps the values the scrubs made in it (raw captures and data/ are scanned again, by later builds,
/// exports and other processes).
pub const MADE_FILE: &str = ".scrub-made.json";

/// Adds the values a tree's own record says the scrub made there.
pub fn load_made(root: &Path) {
    let values: Vec<String> = fs::read(root.join(MADE_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    for v in values {
        remember_made("", &v);
    }
}

/// Writes the record into a tree, with what it had.
pub fn save_made(root: &Path) -> Result<(), ScrubError> {
    load_made(root);
    let mut values: Vec<String> = MADE
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .flatten()
        .cloned()
        .collect();
    if values.is_empty() {
        return Ok(());
    }
    values.sort();
    let path = root.join(MADE_FILE);
    let text = serde_json::to_string_pretty(&values).expect("values serialize");
    fs::write(&path, format!("{text}\n")).map_err(|e| io_error(&path, e))
}

/// Clears what this process remembers: a build starts with only its own demo's values (another demo's, from an
/// earlier build or prescan in the same app, are never trusted here).
pub fn reset_made() {
    // Not in unit tests: they share one process and run side by side, and a build test's reset would clear another
    // test's values mid-check.
    #[cfg(not(test))]
    {
        *MADE.write().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// The record of the tree a file is being scanned in, read with the file (the same bytes key its cache entry, so a
/// finding and its key never disagree), and whether this process's own values count too (not for raw captures: only
/// their own record). `hits` counts the values it let through, so a clean result that needed none is kept whatever
/// the record becomes.
struct Scope {
    record: std::sync::Arc<HashSet<String>>,
    own: bool,
    hits: std::cell::Cell<usize>,
    /// What this scan of the file made itself (its JSON pass, before its text pass).
    mine: std::cell::RefCell<HashSet<String>>,
}
thread_local! {
    static SCOPE: std::cell::RefCell<Option<Scope>> = const { std::cell::RefCell::new(None) };
}
type Records = HashMap<[u8; 32], std::sync::Arc<HashSet<String>>>;
/// Parsed records, by their bytes' hash (a record is read for every file).
static RECORDS: std::sync::Mutex<Option<Records>> = std::sync::Mutex::new(None);
fn record_of(bytes: &[u8]) -> std::sync::Arc<HashSet<String>> {
    let key = sha256(bytes);
    let mut all = RECORDS.lock().unwrap_or_else(|e| e.into_inner());
    let all = all.get_or_insert_with(HashMap::new);
    if all.len() > 64 {
        all.clear();
    }
    all.entry(key)
        .or_insert_with(|| {
            std::sync::Arc::new(
                serde_json::from_slice::<Vec<String>>(bytes)
                    .unwrap_or_default()
                    .into_iter()
                    .collect(),
            )
        })
        .clone()
}

/// A whole value recorded (`whole`): this tree's record, what this scan of the file made, and (for built output) what
/// this process's scrubs made. Never a part of one: a different credential that starts like a value made is reported.
fn made(full: &str) -> bool {
    SCOPE.with(|s| {
        let s = s.borrow();
        let in_record = s
            .as_ref()
            .is_some_and(|s| s.record.contains(full) || s.mine.borrow().contains(full));
        let own = s.as_ref().is_none_or(|s| s.own);
        let hit = in_record
            || (own
                && MADE
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                    .is_some_and(|m| m.contains(full)));
        if hit && let Some(s) = s.as_ref() {
            s.hits.set(s.hits.get() + 1);
        }
        hit
    })
}

thread_local! {
    /// Where a JSON string's own value starts in the text being scanned (after `key=`): it runs to the end.
    static JSON_VALUE_AT: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
}

/// The whole value that starts at `start`, the same rule as scrub-secrets.mjs `wholeAt`: in quotes, up to the closing
/// quote, escaped characters in it; otherwise also up to a quote, `&`, `#`, `@`, `,`, `;` or a closing bracket, and a
/// backslash ends it unless it escapes a slash (`\/`). Never past a space, `<`, `>` or `&quot;`.
pub fn whole_at(text: &str, start: usize) -> &str {
    let before = &text[..start];
    let quoted = before.ends_with('"') || before.ends_with("&quot;");
    let b = text.as_bytes();
    let mut j = start;
    while j < b.len() {
        let c = b[j];
        if c == b'\\' {
            // Up to eight backslashes and the character they escape: in quotes any but a quote or a space (the
            // character may be more than one byte); otherwise only a slash.
            let n = b[j..].iter().take(9).take_while(|&&x| x == b'\\').count();
            let next = text[j + n..].chars().next();
            match next {
                Some(e) if n <= 8 && e != '"' && !e.is_whitespace() && (quoted || e == '/') => {
                    j += n + e.len_utf8();
                    continue;
                }
                _ => break,
            }
        }
        if c.is_ascii_whitespace()
            || c == b'"'
            || c == b'<'
            || c == b'>'
            || b[j..].starts_with(b"&quot;")
        {
            break;
        }
        if !quoted && b",;)]}'&#@".contains(&c) {
            break;
        }
        j += 1;
    }
    &text[start..j]
}

/// The whole value at `start` of the text being scanned: a JSON string's value is the whole string.
fn whole(text: &str, start: usize) -> &str {
    if JSON_VALUE_AT.with(|a| a.get()) == Some(start) {
        &text[start..]
    } else {
        whole_at(text, start)
    }
}

fn scrub_text_with(
    text: &str,
    allowlist: &[String],
    only_credentials: bool,
) -> (String, Vec<Finding>) {
    let mut output = text.to_owned();
    let mut findings = Vec::new();
    for rule in rules().iter().filter(|r| r.credential || !only_credentials) {
        let current = output.clone();
        let mut next = String::with_capacity(current.len());
        let mut start = 0;
        // Line numbers counted as the matches go (from the top for each match was quadratic on a big capture).
        let (mut line, mut counted) = (1, 0);
        for captures in rule.pattern.captures_iter(&current) {
            let m = captures
                .name("value")
                .unwrap_or_else(|| captures.get(0).unwrap());
            if (rule.kind == "credential" || rule.kind == "env-credential")
                && not_a_secret(&current, captures.get(0).unwrap().end(), m.as_str())
            {
                continue;
            }
            if rule.kind == "env-credential"
                && !(m.as_str().bytes().any(|b| b.is_ascii_digit())
                    && m.as_str().bytes().any(|b| b.is_ascii_alphabetic()))
            {
                continue;
            }
            if !rule.credential
                && (allowlist
                    .iter()
                    .any(|value| m.as_str().eq_ignore_ascii_case(value))
                    || not_personal(
                        rule.kind,
                        &current,
                        captures.get(0).unwrap().start(),
                        m.as_str(),
                    ))
            {
                continue;
            }
            // A value this build's own scrub put there (never one that only looks neutral). A bearer token's value is
            // what follows the scheme, as it's recorded.
            let value_of = |v: &str| -> String {
                if rule.kind == "bearer-token" {
                    v.split_once(char::is_whitespace)
                        .map(|(_, t)| t.trim_start().to_owned())
                        .unwrap_or_default()
                } else {
                    v.to_owned()
                }
            };
            let value = value_of(m.as_str());
            if rule.credential && made(whole(&current, m.end() - value.len())) {
                continue;
            }
            next.push_str(&current[start..m.start()]);
            // Personal data (an email, a tenant ID) is only reported, never changed: nothing on screen is replaced
            // unless the presenter marked it (redact.json). A credential is replaced (and stops the build): in raw
            // captures (only_credentials) a JWT goes entirely, an empty attribute, as the recorder leaves it since
            // Scenecast 0.4.5; anything else becomes neutral text of the same shape, never a marker (a hover shows an
            // href in the status bar). "Bearer" stays itself.
            if !rule.credential {
                next.push_str(m.as_str());
            } else if !(only_credentials && rule.kind == "jwt") {
                let value = m.as_str();
                let keep = if rule.kind == "bearer-token" {
                    value
                        .find(char::is_whitespace)
                        .map(|i| i + value[i..].len() - value[i..].trim_start().len())
                        .unwrap_or(0)
                } else {
                    0
                };
                next.push_str(&value[..keep]);
                let n = crate::redact::neutral(&value[keep..]);
                for v in json_levels(&n) {
                    remember_made(&value[keep..], &v);
                }
                next.push_str(&n);
            }
            start = m.end();
            line += current[counted..m.start()]
                .bytes()
                .filter(|b| *b == b'\n')
                .count();
            counted = m.start();
            findings.push(Finding {
                kind: rule.kind,
                line,
                credential: rule.credential,
            });
        }
        next.push_str(&current[start..]);
        output = next;
    }
    (output, findings)
}

/// A value at each level of decoding it as a JSON string (`\\\\/` → `\\/` → `/`): what a scan reads in a JSON string
/// at each depth. scrub-secrets.mjs `jsonLevels` is the same.
fn json_levels(v: &str) -> Vec<String> {
    let mut out = vec![v.to_owned()];
    let mut cur = v.to_owned();
    while cur.contains('\\') {
        match serde_json::from_str::<String>(&format!("\"{cur}\"")) {
            Ok(d) if d != cur => {
                cur = d;
                out.push(cur.clone());
            }
            _ => break,
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_credential_that_only_looks_neutral_is_reported() {
        assert!(crate::redact::is_neutral("1002"));
        let (_, found) = scrub_text("password=1002", &[]);
        assert!(found.iter().any(|f| f.credential), "{found:?}");
    }

    #[test]
    fn raw_values_the_scrub_made_are_passed_over_by_their_record() {
        let dir = tempfile::tempdir().unwrap();
        let token = "4f8a2c9e7b1d3a6f5e0c";
        fs::write(
            dir.path().join("a.html"),
            format!("<a href=\"?token={token}\">"),
        )
        .unwrap();
        assert_eq!(redact_credentials(dir.path()).unwrap().0, 1);
        let made: Vec<String> =
            serde_json::from_slice(&fs::read(dir.path().join(MADE_FILE)).unwrap()).unwrap();
        // The tree keeps its own record (a later build, another process, reads it): what's in the file now.
        let now = fs::read_to_string(dir.path().join("a.html")).unwrap();
        assert!(
            !now.contains(token) && made.iter().any(|v| now.contains(&format!("token={v}"))),
            "{now} {made:?}"
        );
        load_made(dir.path());
        let mut r = ScrubReport::default();
        scrub_tree(dir.path(), "raw", &[], false, &mut r).unwrap();
        assert!(!r.has_credentials(), "{made:?} {:?}", r.findings);
    }

    #[test]
    fn a_bearer_token_the_scrub_made_is_passed_over_and_a_real_one_is_not() {
        let dir = tempfile::tempdir().unwrap();
        // Put together here, so this file holds no token-shaped text.
        let header = format!(
            "Authorization: Bearer {}.{}",
            "9b4e1f7a2c8d0e3b6a5f", "4c2e9d1b7a3f"
        );
        fs::write(dir.path().join("a.json"), &header).unwrap();
        assert!(redact_credentials(dir.path()).unwrap().0 >= 1);
        let now = fs::read_to_string(dir.path().join("a.json")).unwrap();
        assert!(
            now.starts_with("Authorization: Bearer ") && !now.contains("9b4e1f7a2c8d0e3b6a5f"),
            "{now}"
        );
        load_made(dir.path());
        let mut r = ScrubReport::default();
        scrub_tree(dir.path(), "raw", &[], false, &mut r).unwrap();
        assert!(!r.has_credentials(), "{:?}", r.findings);
        // A record kept whole by a recorder's scrub: a rule here may read less of the value (no `=`, stops at `!`).
        let padded = format!("Authorization: Bearer {}==", "Q2xpZW50SWQ6MTIzNDU2Nzg5MA");
        let field = format!("{{\"password\":\"{}!{}\"}}", "Summer2024", "Rain");
        let made_padded = crate::redact::neutral(&padded["Authorization: Bearer ".len()..]);
        let made_field = crate::redact::neutral("Summer2024!Rain");
        // With the parts the rules here read, as scrub-secrets.mjs records them.
        for v in [
            made_padded.as_str(),
            made_padded.trim_end_matches('='),
            made_field.as_str(),
            made_field.split('!').next().unwrap(),
        ] {
            remember_made("", v);
        }
        let recorded =
            format!("Authorization: Bearer {made_padded}\n{{\"password\":\"{made_field}\"}}");
        assert_ne!(recorded, format!("{padded}\n{field}"));
        let (_, found) = scrub_credentials(&recorded);
        assert!(!found.iter().any(|f| f.credential), "{found:?}");
        // A part of a value made isn't a different value: a real one that only starts the same way still stops it.
        let (_, found) = scrub_credentials(&format!("{{\"password\":\"{}\"}}", &made_field[..6]));
        assert!(found.iter().any(|f| f.credential), "{found:?}");
        // One no scrub made stops it, whatever its shape.
        let real = format!(
            "Authorization: Bearer {}.{}",
            "7c1d9e4b2a6f8e0c3b5a", "1e7d4c9b2f6a"
        );
        let (_, found) = scrub_text(&real, &[]);
        assert!(found.iter().any(|f| f.credential), "{found:?}");
    }

    #[test]
    fn a_finding_cached_before_the_record_lists_its_value_is_not_reused() {
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("raw");
        fs::create_dir_all(raw.join("snaps")).unwrap();
        let made = crate::redact::neutral(&["4f8a2c9e7b1d", "3a6f5e0c9d2b"].concat());
        let path = raw.join("snaps/a.json");
        fs::write(
            &path,
            format!(r#"{{"html":"Authorization: Bearer {made}"}}"#),
        )
        .unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(5))
            .unwrap();
        let cache_file = dir.path().join(".out/scrub-cache.txt");
        let open = || Some((vec![], ScrubCache::at(Some(cache_file.clone()), &[])));
        assert!(Prescan::new(&raw).look(open, 1).credentials > 0);
        // The recorder's scrub lists the value it made; the build doesn't reuse the finding made without it.
        fs::write(
            raw.join(MADE_FILE),
            serde_json::to_string(&[&made]).unwrap(),
        )
        .unwrap();
        load_made(&raw);
        let mut cache = ScrubCache::at(Some(cache_file), &[]);
        let mut report = ScrubReport::default();
        scrub_tree_cached(&raw, "raw", &[], false, &mut report, Some(&mut cache)).unwrap();
        assert!(!report.has_credentials(), "{:?}", report.findings);
    }

    fn settled(path: &Path) {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(5))
            .unwrap();
    }

    #[test]
    fn a_raw_tree_trusts_only_its_own_record_and_whole_values() {
        // Demo A's record holds a value; demo B has the same text as a password and no record: B is stopped, even
        // after A was prescanned in this process.
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        let pw = crate::redact::neutral(&["Abc", "!!!!!!", "Rain7"].concat());
        for t in [&a, &b] {
            fs::create_dir_all(t.join("snaps")).unwrap();
            let f = t.join("snaps/s.json");
            fs::write(&f, format!(r#"{{"password":"{pw}"}}"#)).unwrap();
            settled(&f);
        }
        // Recorded whole, as scrub-secrets.mjs records it (no part under 8 characters).
        fs::write(a.join(MADE_FILE), serde_json::to_string(&[&pw]).unwrap()).unwrap();
        let open = || Some((vec![], ScrubCache::at(None, &[])));
        assert_eq!(
            Prescan::new(&a).look(open, 1).credentials,
            0,
            "A: its own whole value passes"
        );
        let mut rb = ScrubReport::default();
        scrub_tree(&b, "raw", &[], false, &mut rb).unwrap();
        assert!(rb.has_credentials(), "B doesn't take A's record");
        // And in A, a different value that only starts the same way is still stopped.
        fs::write(
            a.join("snaps/s.json"),
            format!(r#"{{"password":"{}!!!!!!Zz9"}}"#, &pw[..3]),
        )
        .unwrap();
        let mut ra = ScrubReport::default();
        scrub_tree(&a, "raw", &[], false, &mut ra).unwrap();
        assert!(ra.has_credentials());
    }

    #[test]
    fn a_recorded_value_excuses_only_itself_read_whole() {
        // The record holds whole values made; a credential that runs on past one (a different password that starts
        // with it, unquoted or past a backslash in a JSON string) is reported, and a quoted value with an apostrophe
        // in it is read to its closing quote.
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("raw");
        fs::create_dir_all(raw.join("snaps")).unwrap();
        let w = crate::redact::neutral("Summer2024Rain7x");
        let q = crate::redact::neutral("Qx'Wplm8472abcd");
        // Written with an escaped slash two levels deep: recorded at each level, as scrub-secrets.mjs records it.
        let e = crate::redact::neutral(r"Ab3Xk9Qz7L\\/Zk4Wq8Ny2");
        let mut record = vec![w.clone(), q.clone()];
        record.extend(json_levels(&e));
        fs::write(raw.join(MADE_FILE), serde_json::to_string(&record).unwrap()).unwrap();
        let scan = |name: &str, body: String| {
            let f = raw.join("snaps").join(name);
            fs::write(&f, body).unwrap();
            settled(&f);
            let mut r = ScrubReport::default();
            scrub_tree(&raw, "raw", &[], false, &mut r).unwrap();
            fs::remove_file(&f).unwrap();
            r.has_credentials()
        };
        assert!(
            !scan("a.json", format!(r#"{{"password":"{w}"}}"#)),
            "the value made passes"
        );
        assert!(
            !scan("b.json", format!(r#"{{"password":"{q}"}}"#)),
            "read to its closing quote"
        );
        assert!(
            !scan("e.json", format!(r#"{{"api_key":"{e}"}}"#)),
            "an escaped slash, decoded or not"
        );
        assert!(
            !scan(
                "f.html",
                format!(r#"<img src="https://cdn.example/a.png?sv=1&sig={w}#icon">"#)
            ),
            "a URL's fragment isn't part of it"
        );
        assert!(
            scan("g.html", format!("<p>password = {w}\u{1F600}</p>")),
            "read on into a character of several bytes, without a panic"
        );
        assert!(
            scan(
                "h.html",
                format!(r#"<pre>{{"password":"{w}\\q7Zp9Kk"}}</pre>"#)
            ),
            "in quoted page text, past an escaped backslash"
        );
        assert!(
            !scan(
                "i.txt",
                format!("PIP_INDEX_URL=https://jessica:{w}@pypi.example.com/simple")
            ),
            "a URL's password ends at its @"
        );
        assert!(
            scan("c.html", format!("<p>password = {w}!q7Zp9Kk</p>")),
            "runs on past it"
        );
        assert!(
            scan("d.json", format!(r#"{{"password":"{w}\\q7Zp9Kk"}}"#)),
            "past a backslash"
        );
    }

    #[test]
    fn a_credential_under_an_environment_variable_name_is_reported() {
        let hex = "0123456789abcdef".repeat(3);
        let sb = format!("s{}{}", "bp_", &hex[..40]);
        let pw = "Ab3Xk9Qz7Lm2Pw5R".repeat(3)[..43].to_owned();
        for text in [
            format!(r#"{{"env":{{"SUPABASE_ACCESS_TOKEN":"{sb}"}}}}"#),
            format!(r#"{{"env":{{"PLAYWRIGHT_MCP_EXTENSION_TOKEN":"{pw}"}}}}"#),
            format!("MY_SERVICE_KEY={pw}\n"),
        ] {
            let (_, found) = scrub_credentials(&text);
            assert!(
                found.iter().any(|f| f.credential),
                "reported: {}",
                &text[..20]
            );
        }
        let (_, found) = scrub_credentials(&format!(r#"{{"revision_token":"{}"}}"#, &hex[..16]));
        assert!(
            !found.iter().any(|f| f.credential),
            "a lowercase id field is not one"
        );
    }

    #[test]
    fn a_secret_field_in_an_old_capture_is_reported() {
        let v = "Ab3Xk9Qz7Lm2Pw5R".repeat(2);
        for key in [
            "secret",
            "secret_key",
            "access_key",
            "private_key",
            "passwd",
        ] {
            let (_, found) = scrub_credentials(&format!(r#"{{"{key}":"{v}"}}"#));
            assert!(found.iter().any(|f| f.credential), "{key}");
        }
    }

    #[test]
    fn a_clean_capture_stays_cached_when_the_record_grows() {
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("raw");
        fs::create_dir_all(raw.join("snaps")).unwrap();
        let f = raw.join("snaps/a.json");
        fs::write(&f, r#"{"html":"<p>hello</p>"}"#).unwrap();
        settled(&f);
        let cache_file = dir.path().join(".out/scrub-cache.txt");
        let open = || Some((vec![], ScrubCache::at(Some(cache_file.clone()), &[])));
        assert_eq!(Prescan::new(&raw).look(open, 1).scanned, 1);
        // Another capture adds a value to the record; the clean one isn't scanned again at build.
        fs::write(
            raw.join(MADE_FILE),
            serde_json::to_string(&["Qx7Lm2Pw5RAb"]).unwrap(),
        )
        .unwrap();
        let mut cache = ScrubCache::at(Some(cache_file), &[]);
        let mut report = ScrubReport::default();
        scrub_tree_cached(&raw, "raw", &[], false, &mut report, Some(&mut cache)).unwrap();
        // The snap from the cache; only the new record file itself is scanned.
        assert_eq!((cache.hits, cache.scanned), (1, 1));
        assert!(!report.has_credentials());
    }

    #[test]
    fn css_selectors_and_placeholders_are_not_credentials() {
        let css = ".pl-token:hover { color: red }\n.access-token::before{content:\"\"}\n.x-token:not(.y), .z {}";
        assert_eq!(scrub_text(css, &[]), (css.to_owned(), vec![]));
        let doc = r#"curl -H "Authorization: Bearer $GITHUB_TOKEN" -H 'Authorization: token <your-token>'"#;
        assert!(
            scrub_text(doc, &[]).1.is_empty(),
            "{:?}",
            scrub_text(doc, &[])
        );
        let real = r#"{"access_token":"gho16charsecretvalue","cookie":"session=abc123def"}"#;
        assert_eq!(
            scrub_text(real, &[])
                .1
                .iter()
                .filter(|f| f.credential)
                .count(),
            2
        );
        assert!(!scrub_text("?token=hover-but-real", &[]).1.is_empty());
    }

    #[test]
    fn conversation_ids_and_fluent_test_ids_are_not_personal_data() {
        let guid = "6c1f3a2e-8d4b-4e7a-9f10-2b3c4d5e6f70";
        let html = format!(
            r#"<li data-tid="{guid}" id="chat_19:abc@thread.v2" data-x="19:a_b@unq.gbl.spaces">&gt; ticketbooth@1.0.0 test tenantId: {guid} seth@example.com</li>"#
        );
        let (out, findings) = scrub_text(&html, &[]);
        assert!(out.contains(&format!(r#"data-tid="{guid}""#)), "{out}");
        assert!(
            out.contains("19:abc@thread.v2")
                && out.contains("19:a_b@unq.gbl.spaces")
                && out.contains("ticketbooth@1.0.0"),
            "{out}"
        );
        // Personal data is reported, never changed: the tenant ID and the email stay as captured, no marker.
        assert!(
            out.contains(&format!("tenantId: {guid} seth@example.com</li>"))
                && !out.contains("REDACTED"),
            "{out}"
        );
        assert_eq!(out, html);
        assert_eq!(findings.len(), 2);
        // A credential is replaced by neutral text of the same shape, known again by a later scan.
        let (out, found) = scrub_text(
            "<a href=\"?x=1&amp;access_token=q8ZtR2mVx0LkP4nYw7Hs\">",
            &[],
        );
        assert!(found.iter().all(|f| f.credential) && !found.is_empty());
        assert!(
            out.contains(&crate::redact::neutral("q8ZtR2mVx0LkP4nYw7Hs")),
            "{out}"
        );
        assert_eq!(scrub_text(&out, &[]), (out.clone(), vec![]));
    }

    #[test]
    fn redacting_raw_removes_a_jwt_and_leaves_personal_data() {
        let jwt = ["ey", "Jabcdefghij.", "abcdefghijk.", "abcdefghijk"].concat();
        let (out, _) = scrub_credentials(&format!(
            r#"<x powerbi-access-token="{jwt}">seth@example.com</x>"#
        ));
        assert_eq!(out, r#"<x powerbi-access-token="">seth@example.com</x>"#);
    }

    #[test]
    fn the_cache_catches_the_same_planted_tokens_and_always_redacts_built_files() {
        // A planted token in a raw capture is reported whether it's scanned or remembered; a built file with one is
        // scanned and redacted every time; a clean file isn't scanned twice; a new file is always scanned.
        let dir = tempfile::tempdir().unwrap();
        let tree = dir.path().join("t");
        fs::create_dir(&tree).unwrap();
        let token = ["ghp", "_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
        fs::write(tree.join("clean.html"), "<p>hello</p>").unwrap();
        fs::write(tree.join("leak.html"), format!("<p>a\n{token}</p>")).unwrap();
        fs::write(
            tree.join("leak.json"),
            r#"{"client_secret":"abcdefghijklmnop12345"}"#,
        )
        .unwrap();
        let file = dir.path().join("cache.txt");
        let found = |report: &ScrubReport| {
            let mut v: Vec<_> = report
                .findings
                .iter()
                .map(|f| {
                    (
                        f.file.clone(),
                        f.finding.kind,
                        f.finding.line,
                        f.finding.credential,
                    )
                })
                .collect();
            v.sort();
            v
        };
        let mut uncached = ScrubReport::default();
        scrub_tree(&tree, "raw", &[], false, &mut uncached).unwrap();
        let mut c = ScrubCache::at(Some(file.clone()), &[]);
        let mut first = ScrubReport::default();
        scrub_tree_cached(&tree, "raw", &[], false, &mut first, Some(&mut c)).unwrap();
        c.save().unwrap();
        assert_eq!((c.hits, c.scanned), (0, 3));
        let mut c = ScrubCache::at(Some(file.clone()), &[]);
        let mut second = ScrubReport::default();
        scrub_tree_cached(&tree, "raw", &[], false, &mut second, Some(&mut c)).unwrap();
        assert_eq!(
            (c.hits, c.scanned),
            (3, 0),
            "raw: findings are remembered too"
        );
        assert_eq!(found(&uncached), found(&first));
        assert_eq!(found(&first), found(&second));
        assert_eq!(
            second
                .findings
                .iter()
                .filter(|f| f.finding.credential)
                .count(),
            2
        );
        // Another allowlist: scanned again.
        let mut c = ScrubCache::at(Some(file.clone()), &["x@example.test".into()]);
        scrub_tree_cached(
            &tree,
            "raw",
            &[],
            false,
            &mut ScrubReport::default(),
            Some(&mut c),
        )
        .unwrap();
        assert_eq!(c.hits, 0);
        // A new capture with a token, next to remembered ones: scanned.
        fs::write(tree.join("new.html"), format!("<i>{token}</i>")).unwrap();
        let mut c = ScrubCache::at(Some(file.clone()), &[]);
        let mut third = ScrubReport::default();
        scrub_tree_cached(&tree, "raw", &[], false, &mut third, Some(&mut c)).unwrap();
        assert_eq!((c.hits, c.scanned), (3, 1));
        assert!(
            third
                .findings
                .iter()
                .any(|f| f.file == "new.html" && f.finding.credential)
        );
        // Built: the clean file from the cache once known, the leaks redacted every time.
        let mut c = ScrubCache::at(Some(file.clone()), &[]);
        let mut built = ScrubReport::default();
        let hashes =
            scrub_tree_cached(&tree, "built", &[], true, &mut built, Some(&mut c)).unwrap();
        c.save().unwrap();
        assert!(
            !fs::read_to_string(tree.join("leak.html"))
                .unwrap()
                .contains(&token)
        );
        assert!(built.has_credentials());
        let leak = hashes.iter().find(|h| h.name == "leak.html").unwrap();
        assert_eq!(
            leak.sha256,
            sha256(&fs::read(tree.join("leak.html")).unwrap()),
            "hash after redaction"
        );
        fs::write(tree.join("leak.html"), format!("<p>{token}</p>")).unwrap();
        let mut c = ScrubCache::at(Some(file.clone()), &[]);
        let mut again = ScrubReport::default();
        scrub_tree_cached(&tree, "built", &[], true, &mut again, Some(&mut c)).unwrap();
        assert!(
            !fs::read_to_string(tree.join("leak.html"))
                .unwrap()
                .contains(&token)
        );
        assert!(
            again
                .findings
                .iter()
                .any(|f| f.file == "leak.html" && f.finding.credential)
        );
        assert!(c.hits >= 1, "the clean file came from the cache");
    }

    #[test]
    fn captures_scanned_as_they_arrive_are_not_scanned_again_at_build() {
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("raw");
        fs::create_dir_all(raw.join("snaps")).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(5);
        let put = |name: &str, text: &str, settled: bool| {
            let path = raw.join(name);
            fs::write(&path, text).unwrap();
            if settled {
                fs::File::options()
                    .write(true)
                    .open(&path)
                    .unwrap()
                    .set_modified(old)
                    .unwrap();
            }
        };
        let token = ["ghp", "_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
        put("snaps/a.json", r#"{"html":"<p>a</p>"}"#, true);
        put("snaps/b.json", &format!(r#"{{"html":"{token}"}}"#), true);
        put("snaps/c.json", r#"{"html":"<p>still being writ"#, false);
        let cache_file = dir.path().join(".out/scrub-cache.txt");
        let open = || Some((vec![], ScrubCache::at(Some(cache_file.clone()), &[])));
        let mut scan = Prescan::new(&raw);
        let first = scan.look(open, 2);
        assert_eq!(
            (first.scanned, first.credentials),
            (2, 1),
            "c.json isn't settled yet"
        );
        assert_eq!(scan.look(open, 2), PrescanReport::default(), "nothing new");
        put("snaps/c.json", r#"{"html":"<p>c</p>"}"#, true);
        assert_eq!(scan.look(open, 2).scanned, 1);
        // The build: every capture from the cache, the planted token still reported.
        let mut cache = ScrubCache::at(Some(cache_file.clone()), &[]);
        let mut report = ScrubReport::default();
        scrub_tree_cached(&raw, "raw", &[], false, &mut report, Some(&mut cache)).unwrap();
        assert_eq!((cache.hits, cache.scanned), (3, 0));
        assert!(report.has_credentials());
        let mut uncached = ScrubReport::default();
        scrub_tree(&raw, "raw", &[], false, &mut uncached).unwrap();
        assert_eq!(report.findings.len(), uncached.findings.len());
    }

    #[test]
    fn a_cache_line_cut_short_is_ignored() {
        let key = "a".repeat(64);
        let whole = cache_line(
            &key,
            &[
                Finding {
                    kind: "email",
                    line: 3,
                    credential: false,
                },
                Finding {
                    kind: "jwt",
                    line: 0,
                    credential: true,
                },
            ],
        );
        assert_eq!(parse_cache(&whole)[&key].len(), 2);
        let cut = &whole[..whole.find(';').unwrap()];
        assert!(parse_cache(cut).is_empty(), "{cut}");
        assert!(parse_cache(&whole[..40]).is_empty());
    }

    #[test]
    fn replaces_credentials_reports_personal_data_and_shows_neither() {
        let text = concat!(
            "email: person@example.test\n",
            "client_secret=abcdefghijklmnop12345\n",
            "tenant_id=12345678-1234-1234-1234-123456789abc"
        );
        let (output, findings) = scrub_text(text, &[]);
        assert_eq!(findings.len(), 3);
        assert!(
            findings
                .iter()
                .any(|f| f.kind == "credential" && f.credential)
        );
        // Personal data is only reported; the credential is replaced, with no marker.
        assert!(output.contains("person@example.test") && output.contains("12345678-1234"));
        assert!(!output.contains("abcdefghijklmnop12345") && !output.contains("REDACTED"));
        assert!(
            !serde_json::to_string(&findings)
                .unwrap()
                .contains("abcdefghijklmnop12345")
        );
    }

    #[test]
    fn allowlist_never_allows_credentials() {
        let input = "person@example.test client_secret=abcdefghijklmnop12345";
        let (output, findings) = scrub_text(
            input,
            &[
                "person@example.test".into(),
                "client_secret=abcdefghijklmnop12345".into(),
            ],
        );
        assert!(output.contains("person@example.test"));
        assert!(!output.contains("abcdefghijklmnop12345"));
        assert_eq!(findings.len(), 1);
        assert!(findings[0].credential);
    }

    #[test]
    fn catches_cookie_sas_and_connection_key_without_flagging_cookie_prose() {
        let (_, prose) = scrub_text("A cookie preference controls this banner.", &[]);
        assert!(prose.is_empty());
        for value in [
            "Cookie: session=abcdefghijklmnop".to_owned(),
            "Cookie: a=1".to_owned(),
            "client_secret=x".to_owned(),
            "Authorization: Basic eA==".to_owned(),
            "token=abc".to_owned(),
            "SharedAccessKey=x".to_owned(),
            "Bearer abc".to_owned(),
            format!("https://example.test/?{}={}", "sig", "abcdefghijklmnop"),
            "AccountKey=abcdefghijklmnop12345".to_owned(),
        ] {
            let (_, findings) = scrub_text(&value, &[]);
            assert!(findings.iter().any(|f| f.credential), "{value}");
        }
    }

    #[test]
    fn reports_a_tenant_id_in_identity_urls_and_leaves_it() {
        let id = "12345678-1234-1234-1234-123456789abc";
        let input = format!("https://login.microsoftonline.com/{id}/oauth2");
        let (output, findings) = scrub_text(&input, &[]);
        assert_eq!(output, input);
        assert!(
            findings
                .iter()
                .any(|f| f.kind == "tenant-id" && !f.credential)
        );
        assert_eq!(scrub_text(&input, &[id.into()]).0, input);
    }

    #[test]
    fn tree_report_flags_credentials_and_scripts_and_leaves_pii() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("page.html"),
            "<p>person@example.test</p><script>doSomething()</script>",
        )
        .unwrap();
        fs::write(
            dir.path().join("capture.json"),
            r#"{"client_secret":"abcdefghijklmnop12345"}"#,
        )
        .unwrap();
        let mut report = ScrubReport::default();
        scrub_tree(dir.path(), "built", &[], true, &mut report).unwrap();
        assert!(report.has_credentials());
        assert!(report.findings.iter().any(|f| f.finding.kind == "script"));
        assert!(
            report
                .findings
                .iter()
                .any(|f| f.finding.kind == "credential")
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("page.html")).unwrap(),
            "<p>person@example.test</p><script>doSomething()</script>"
        );
        assert!(report.findings.iter().any(|f| f.finding.kind == "email"));
        let json = fs::read_to_string(dir.path().join("capture.json")).unwrap();
        assert!(serde_json::from_str::<serde_json::Value>(&json).is_ok());
        assert!(
            !serde_json::to_string(&report)
                .unwrap()
                .contains("abcdefghijklmnop12345")
        );
    }

    #[test]
    fn detects_scripts_in_svg_and_json_and_rejects_invalid_capture_text() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("page.svg"), "<svg><script/></svg>").unwrap();
        fs::write(
            dir.path().join("capture.json"),
            r#"{"html":"\u003cscript\u003ealert(1)\u003c/script\u003e"}"#,
        )
        .unwrap();
        let mut report = ScrubReport::default();
        scrub_tree(dir.path(), "built", &[], false, &mut report).unwrap();
        assert_eq!(
            report
                .findings
                .iter()
                .filter(|f| f.finding.kind == "script")
                .count(),
            2
        );
        fs::write(dir.path().join("bad.html"), [0xff]).unwrap();
        assert!(matches!(
            scrub_tree(dir.path(), "built", &[], false, &mut report),
            Err(ScrubError::InvalidText(_))
        ));
    }

    #[test]
    fn detects_inline_event_handlers_and_script_urls_in_captures() {
        for html in [
            r#"<img src="local.png" onerror="run()">"#,
            r#"<a href="javascript:run()">link</a>"#,
            r#"<svg><a xlink:href='JaVaScRiPt:run()'></a></svg>"#,
        ] {
            assert!(contains_script("html", html), "{html}");
            let json = serde_json::json!({ "html": html }).to_string();
            assert!(contains_script("json", &json), "{json}");
        }
        assert!(!contains_script("html", "<p>Use the onclick event.</p>"));
    }

    #[test]
    fn detects_and_redacts_escaped_json_values() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("capture.json");
        fs::write(
            &path,
            r#"{"client_secr\u0065t":"synthetic","person":"pers\u006fn@example.test"}"#,
        )
        .unwrap();
        let mut report = ScrubReport::default();
        scrub_tree(dir.path(), "raw", &[], false, &mut report).unwrap();
        assert!(report.has_credentials());
        assert!(credential_key("client_secret"));
        assert!(!credential_key("Bearer token"));
        assert!(report.findings.iter().any(|f| f.finding.kind == "email"));
        let mut report = ScrubReport::default();
        scrub_tree(dir.path(), "built", &[], true, &mut report).unwrap();
        let result: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(result["client_secret"], crate::redact::neutral("synthetic"));
        assert_eq!(result["person"], "person@example.test");
        assert!(report.has_credentials());

        fs::write(
            dir.path().join("allowlisted.json"),
            r#"{"person":"pers\u006fn@example.test","tok\u0065n":12345}"#,
        )
        .unwrap();
        let mut report = ScrubReport::default();
        scrub_tree(
            dir.path(),
            "built",
            &["person@example.test".to_owned()],
            true,
            &mut report,
        )
        .unwrap();
        let result: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.path().join("allowlisted.json")).unwrap())
                .unwrap();
        assert_eq!(result["person"], "person@example.test");
        assert_eq!(result["token"], crate::redact::neutral("12345"));
        assert!(report.has_credentials());
    }
}
