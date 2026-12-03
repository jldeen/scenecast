//! Build orchestration and structured progress for CLI and desktop callers.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::assets::{AssetError, AssetResolver};
use crate::engine::{Engine, EngineError, Progress, with_demo};
use crate::fingerprint::{FingerprintError, fingerprint_of, fingerprint_tree};
use crate::flow::{FlowError, compile_recording};
use crate::publish::{PublishError, PublishMode, publish};
use crate::redact::{Marks, RedactError, RedactReport};
use crate::scrub::{ScrubCache, ScrubError, ScrubReport, scrub_tree_cached};
use crate::sync::{SyncError, SyncReport, sync_manifest};

#[derive(Debug, Error)]
pub enum BuildError {
    #[error("build I/O: {0}")]
    Io(#[from] std::io::Error),
    #[error("build JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Scrub(#[from] ScrubError),
    #[error(transparent)]
    Fingerprint(#[from] FingerprintError),
    #[error(transparent)]
    Engine(#[from] EngineError),
    #[error(transparent)]
    Sync(#[from] SyncError),
    #[error(transparent)]
    Flow(#[from] FlowError),
    #[error(transparent)]
    Publish(#[from] PublishError),
    #[error(transparent)]
    Asset(#[from] AssetError),
    #[error(transparent)]
    Redact(#[from] RedactError),
    #[error("cannot resolve raw capture folder: HOME and USERPROFILE are unset")]
    MissingHome,
    #[error("raw capture folder is not UTF-8")]
    NonUtf8Raw,
    #[error("no recording: {} (record the demo first: scenecast record start)", .0.display())]
    MissingRecording(PathBuf),
    #[error("the --compiled-flow flag is reserved for the build")]
    ReservedFlag,
}

#[derive(Debug, Clone)]
pub enum BuildProgress {
    Stage(&'static str),
    Fingerprint { tree: &'static str, path: PathBuf },
    Engine(Progress),
}

#[derive(Debug)]
pub struct BuildResult {
    pub exit_code: i32,
    pub credentials_in: Option<&'static str>,
    pub scrub: ScrubReport,
    pub sync: Option<SyncReport>,
    /// The redaction check (`redact.json`): none when the demo marks nothing.
    pub redact: Option<RedactReport>,
}

#[derive(Serialize, Deserialize)]
struct BuildFingerprint {
    raw: String,
    output: String,
    #[serde(default)]
    algorithm: String,
}

include!(concat!(env!("OUT_DIR"), "/algorithm_sources.rs"));

/// Every source file of this crate (build.rs at the crate root lists them), so a change to any module, the scrub
/// included, builds again instead of keeping stale output.
fn algorithm_hash() -> String {
    let mut hash = Sha256::new();
    for (name, source) in ALGORITHM_SOURCES {
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        hash.update((source.len() as u64).to_le_bytes());
        hash.update(source);
    }
    format!("{:x}", hash.finalize())
}

fn compile_base(
    dir: &Path,
    raw: &Path,
    config: &serde_json::Value,
    from_raw: bool,
    kit_version: &str,
) -> Result<Option<tempfile::TempPath>, BuildError> {
    let recording_file = dir.join("recording.json");
    let raw_recording = raw.join("recording.json");
    if !from_raw
        && !recording_file.exists()
        && !raw_recording.exists()
        && dir.join("flow.json").exists()
    {
        return Ok(None);
    }
    // A newer take (Record again) replaces the demo's copy; hand edits live in flow.overrides.mjs, not in it.
    let modified = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    let newer_take = raw_recording.is_file()
        && matches!((modified(&raw_recording), modified(&recording_file)), (Some(r), Some(c)) if r > c);
    if from_raw || newer_take || !recording_file.exists() {
        if !raw_recording.is_file() {
            return Err(BuildError::MissingRecording(raw_recording));
        }
        let mut recording: serde_json::Value = serde_json::from_slice(&fs::read(&raw_recording)?)?;
        if let Some(fields) = recording.as_object_mut() {
            fields.remove("log");
        }
        if let Some(apps) = recording
            .get_mut("apps")
            .and_then(serde_json::Value::as_array_mut)
        {
            for app in apps {
                if let Some(fields) = app.as_object_mut() {
                    fields.remove("url");
                }
            }
        }
        fs::write(
            &recording_file,
            format!("{}\n", serde_json::to_string_pretty(&recording)?),
        )?;
    }
    let recording = serde_json::from_slice(&fs::read(&recording_file)?)?;
    let flow = compile_recording(config, &recording, kit_version)?;
    let path = tempfile::NamedTempFile::new()?.into_temp_path();
    fs::write(&path, serde_json::to_vec(&flow)?)?;
    Ok(Some(path))
}

fn write_report(dir: &Path, report: &ScrubReport) -> Result<(), BuildError> {
    let out = dir.join(".out");
    fs::create_dir_all(&out)?;
    fs::write(
        out.join("scrub.json"),
        format!("{}\n", serde_json::to_string_pretty(report)?),
    )?;
    Ok(())
}

/// `.out/replacements.json`: every automatic replacement this build made. Shown text is never replaced automatically
/// (personal data is only reported); a secret value in a URL or a header is swapped for one of the same shape. What
/// the presenter marked (redact.json) is listed apart.
fn write_replacements(dir: &Path, scrub: &ScrubReport, marks: &Marks) -> Result<(), BuildError> {
    let js: serde_json::Value = fs::read(dir.join(".out").join("replacements-js.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let secret_values = crate::assets::SECRET_VALUES.load(std::sync::atomic::Ordering::Relaxed)
        + js["secretValues"].as_u64().unwrap_or(0) as usize;
    let built = |credential: bool| {
        scrub
            .findings
            .iter()
            .filter(|f| f.source == "built" && f.finding.credential == credential)
            .count()
    };
    let value = serde_json::json!({
        "automatic": {
            "shownText": 0,
            "secretValues": secret_values,
            "credentialsInBuiltFiles": built(true),
        },
        "reportedOnly": { "personalData": built(false) },
        "marked": {
            "texts": marks.originals().len(),
            "imageRegions": marks.regions.iter().map(|r| r.images.len()).sum::<usize>(),
        },
    });
    let out = dir.join(".out");
    fs::create_dir_all(&out)?;
    fs::write(
        out.join("replacements.json"),
        format!("{}\n", serde_json::to_string_pretty(&value)?),
    )?;
    Ok(())
}

/// Synchronize the bundle and persist the development-override baseline after a valid sync.
pub fn sync_with_baseline(dir: &Path) -> Result<SyncReport, BuildError> {
    let report = sync_manifest(dir)?;
    if report.is_valid() {
        let out = dir.join(".out");
        fs::create_dir_all(&out)?;
        fs::copy(dir.join("flow.json"), out.join("live-base.json"))?;
    }
    Ok(report)
}

/// Build a project, emitting structured stages, per-file fingerprint progress, and engine output.
pub fn build(
    dir: &Path,
    args: &[OsString],
    on: impl FnMut(BuildProgress),
) -> Result<BuildResult, BuildError> {
    build_with_raw(
        dir,
        args,
        std::env::var_os("REPLICA_RAW").map(PathBuf::from),
        on,
    )
}

/// The demo's raw capture folder (`demo.json` `raw`, else `~/.scenecast/<name>/raw`; `REPLICA_RAW` wins), resolved
/// the way the build resolves it. It may not exist yet.
pub fn raw_dir(dir: &Path) -> Result<PathBuf, BuildError> {
    if let Some(raw) = std::env::var_os("REPLICA_RAW") {
        return resolve_raw(dir, PathBuf::from(raw));
    }
    let config: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("demo.json"))?)?;
    raw_dir_from(dir, &config)
}

/// The window the demo was recorded in (`raw/viewport.json`, else the recording's `viewport`): what its captures are,
/// so it wins over demo.json's `viewport` (the app writes 1920 x 1080 @2 there when it makes a demo; a real Chrome
/// window is rarely that).
pub fn recorded_viewport(dir: &Path) -> Option<serde_json::Value> {
    let raw = raw_dir(dir).ok()?;
    let read = |p: PathBuf| -> Option<serde_json::Value> {
        serde_json::from_slice(&fs::read(p).ok()?).ok()
    };
    let v = read(raw.join("viewport.json"))
        .or_else(|| read(raw.join("recording.json")).map(|r| r["viewport"].clone()))?;
    (v["width"].as_f64()? > 0.0 && v["height"].as_f64()? > 0.0).then_some(v)
}

/// The demo's scrub allowlist (`demo.json` `scrub.allowlist`): PII it may keep, never credentials.
pub fn scrub_allowlist(dir: &Path) -> Result<Vec<String>, BuildError> {
    let config: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("demo.json"))?)?;
    Ok(allowlist_of(&config)?)
}

fn allowlist_of(config: &serde_json::Value) -> Result<Vec<String>, serde_json::Error> {
    Ok(config
        .pointer("/scrub/allowlist")
        .map(|v| serde_json::from_value::<Vec<String>>(v.clone()))
        .transpose()?
        .unwrap_or_default())
}

fn raw_dir_from(dir: &Path, config: &serde_json::Value) -> Result<PathBuf, BuildError> {
    let raw = config["raw"]
        .as_str()
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(format!(
                "~/.scenecast/{}/raw",
                config["name"].as_str().unwrap_or("demo")
            ))
        });
    resolve_raw(dir, raw)
}

fn resolve_raw(dir: &Path, raw: PathBuf) -> Result<PathBuf, BuildError> {
    let raw_text = raw.to_str().ok_or(BuildError::NonUtf8Raw)?;
    Ok(if raw_text.starts_with("~/") {
        let rest = raw.strip_prefix("~").expect("checked raw path prefix");
        let home = if cfg!(windows) {
            std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
        } else {
            std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
        }
        .ok_or(BuildError::MissingHome)?;
        PathBuf::from(home).join(rest)
    } else if raw.is_absolute() {
        raw
    } else {
        dir.join(raw)
    })
}

fn build_with_raw(
    dir: &Path,
    args: &[OsString],
    raw_override: Option<PathBuf>,
    mut on: impl FnMut(BuildProgress),
) -> Result<BuildResult, BuildError> {
    let dir = &crate::engine::dunce(fs::canonicalize(dir)?);
    let config: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("demo.json"))?)?;
    let raw = match raw_override {
        Some(raw) => resolve_raw(dir, raw)?,
        None => raw_dir_from(dir, &config)?,
    };
    let allowlist = allowlist_of(&config)?;
    let mut report = ScrubReport::default();
    // Captures already scanned (while recording, or by an earlier build) aren't scanned again: see ScrubCache.
    let mut cache = ScrubCache::for_demo(dir, &allowlist);
    on(BuildProgress::Stage("scrub-raw"));
    // A credential-shaped value is passed over only when this build's scrubs made it (crate::scrub::remember_made):
    // in raw captures, what `stunt scrub --redact` recorded there.
    crate::scrub::load_made(&raw);
    let raw_files = if raw.exists() {
        Some(scrub_tree_cached(
            &raw,
            "raw",
            &allowlist,
            false,
            &mut report,
            cache.as_mut(),
        )?)
    } else {
        None
    };
    if let Some(c) = cache.as_mut() {
        let _ = c.save();
    }
    if report.has_credentials() {
        write_report(dir, &report)?;
        return Ok(BuildResult {
            exit_code: 1,
            credentials_in: Some("raw"),
            scrub: report,
            sync: None,
            redact: None,
        });
    }
    on(BuildProgress::Stage("fingerprint"));
    // The raw tree's fingerprint from the hashes the scrub just took (each file read once).
    let raw_hash = match &raw_files {
        Some(files) if raw.is_dir() => {
            for f in files {
                on(BuildProgress::Fingerprint {
                    tree: "raw",
                    path: PathBuf::from(&f.name),
                });
            }
            Some(fingerprint_of(files))
        }
        _ => None,
    };
    let cache_path = dir.join(".out/build-fingerprint.json");
    let previous: Option<BuildFingerprint> = match fs::read(&cache_path) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let data = dir.join("data");
    let output_hash = if data.is_dir() {
        Some(fingerprint_tree(&data, |path| {
            on(BuildProgress::Fingerprint {
                tree: "output",
                path: path.to_owned(),
            })
        })?)
    } else {
        None
    };
    let algorithm = algorithm_hash();
    let unchanged = previous.as_ref().is_some_and(|p| {
        raw_hash.as_ref() == Some(&p.raw)
            && output_hash.as_ref() == Some(&p.output)
            && p.algorithm == algorithm
    });
    let mut args = args.to_vec();
    if args.iter().any(|a| a == "--compiled-flow") {
        return Err(BuildError::ReservedFlag);
    }
    // --no-cache: every captured page resolved again (the engine's per-screen cache left out), as a release builds.
    let no_cache = args.iter().any(|a| a == "--no-cache");
    args.retain(|a| a != "--no-cache");
    if !unchanged && !args.iter().any(|a| a == "--force") {
        args.push("--force".into());
    }
    on(BuildProgress::Stage("compile-flow"));
    let engine = Engine::locate()?;
    let kit: serde_json::Value =
        serde_json::from_slice(&fs::read(engine.packages.join("core/package.json"))?)?;
    let kit_version = kit
        .get("version")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| FlowError::Invalid("kit version must be a string".into()))?;
    let base = compile_base(
        dir,
        &raw,
        &config,
        args.iter().any(|a| a == "--from-raw"),
        kit_version,
    )?;
    if base.is_some() {
        args.push("--compiled-flow".into());
    }
    on(BuildProgress::Stage("process"));
    crate::assets::SECRET_VALUES.store(0, std::sync::atomic::Ordering::Relaxed);
    let _ = fs::remove_file(dir.join(".out").join("replacements-js.json"));
    let mut env = vec![
        (OsString::from("REPLICA_RAW"), raw.as_os_str().to_owned()),
        (
            OsString::from("SCENECAST_RUST_PUBLISH"),
            OsString::from("1"),
        ),
        (OsString::from("SCENECAST_RUST_ASSETS"), OsString::from("1")),
        // The engine's per-screen cache keys on the build code too.
        (
            OsString::from("SCENECAST_ENGINE_HASH"),
            OsString::from(&algorithm),
        ),
    ];
    if no_cache {
        env.push((
            OsString::from("SCENECAST_BUILD_CACHE"),
            OsString::from("off"),
        ));
    }
    if let Some(path) = &base {
        env.push((
            OsString::from("SCENECAST_FLOW_BASE"),
            path.as_os_str().to_owned(),
        ));
    }
    let mut publication_error = None;
    let mut asset_error = None;
    let mut resolver = None;
    let mut published = false;
    let mut control = |line: &str| {
        if let Some(request) = line.strip_prefix("SCENECAST_ASSET_V1 ") {
            #[derive(Deserialize)]
            struct Request {
                op: String,
                value: String,
                inline: Option<String>,
            }
            let response = (|| {
                let request: Request = serde_json::from_str(request)?;
                if resolver.is_none() {
                    resolver = Some(AssetResolver::new(&raw, &data.join(".next/assets"))?);
                }
                resolver.as_mut().expect("resolver initialized").resolve(
                    &request.op,
                    &request.value,
                    request.inline.as_deref(),
                )
            })();
            return Some(match response {
                Ok(result) => serde_json::to_string(&result).expect("resolution serializes"),
                Err(error) => {
                    let message = error.to_string();
                    asset_error = Some(error);
                    serde_json::json!({"error": message}).to_string()
                }
            });
        }
        let mode = match line {
            "SCENECAST_PUBLISH_V1" => PublishMode::Captures,
            "SCENECAST_PUBLISH_V2" => PublishMode::Assets,
            "SCENECAST_PUBLISH_V3" => PublishMode::AssetsAndPrune,
            _ => return None,
        };
        if published {
            return Some(
                serde_json::json!({"error": "capture output already published"}).to_string(),
            );
        }
        published = true;
        Some(match publish(&data, mode) {
            Ok(result) => serde_json::json!({
                "changed": result.changed, "files": result.files, "prunedAssets": result.pruned_assets
            }).to_string(),
            Err(error) => {
                let message = error.to_string();
                publication_error = Some(error);
                serde_json::json!({"error": message}).to_string()
            }
        })
    };
    let code = engine.run_with_progress_control(
        with_demo("build", &args, dir),
        env,
        |p| on(BuildProgress::Engine(p)),
        Some(&mut control),
    );
    drop(base);
    // What the presenter marked as sensitive (redact.json): images painted, then every form of each text swapped in
    // every built file, after the engine's own swaps and before the scrub (so the fingerprint is of data/ as kept).
    let marks = Marks::for_demo(dir)?;
    if !marks.is_empty() && data.is_dir() {
        on(BuildProgress::Stage("redact"));
        crate::redact::paint_images(&data, &marks)?;
        crate::redact::redact_tree(&data, &marks.originals())?;
        crate::redact::redact_names(&data, &marks.originals())?;
    }
    on(BuildProgress::Stage("scrub-built"));
    // What the JavaScript build swapped secrets for: the only neutral-looking values the scan may pass over.
    let js: serde_json::Value = fs::read(dir.join(".out").join("replacements-js.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    for v in js["madeValues"].as_array().into_iter().flatten() {
        if let Some(v) = v.as_str() {
            crate::scrub::remember_made("", v);
        }
    }
    // Kept with data/, so a later export or another computer's scan passes over the same values.
    if data.is_dir() {
        crate::scrub::save_made(&data)?;
    }
    // data/ as it is after the scrub (its files' hashes, redactions included): the output fingerprint, with no
    // second read.
    let mut data_files = None;
    for path in [
        dir.join("data"),
        dir.join("recording.json"),
        dir.join("flow.json"),
    ] {
        if path.exists() {
            let files = scrub_tree_cached(
                &path,
                "built",
                &allowlist,
                true,
                &mut report,
                cache.as_mut(),
            )?;
            if path == data && data.is_dir() {
                data_files = Some(files);
            }
        }
    }
    if let Some(c) = cache.as_mut() {
        let _ = c.save();
        if std::env::var_os("SCENECAST_SCRUB_CACHE_STATS").is_some() {
            eprintln!(
                "scrub cache: {} from the cache, {} scanned",
                c.hits, c.scanned
            );
        }
    }
    write_report(dir, &report)?;
    if let Some(error) = publication_error {
        return Err(error.into());
    }
    if let Some(error) = asset_error {
        return Err(error.into());
    }
    let code = code?;
    if report.has_credentials() {
        return Ok(BuildResult {
            exit_code: 1,
            credentials_in: Some("built"),
            scrub: report,
            sync: None,
            redact: None,
        });
    }
    if code != 0 {
        return Ok(BuildResult {
            exit_code: code,
            credentials_in: None,
            scrub: report,
            sync: None,
            redact: None,
        });
    }
    on(BuildProgress::Stage("sync"));
    let synced = sync_with_baseline(dir)?;
    let mut code = if synced.is_valid() { 0 } else { 1 };
    write_replacements(dir, &report, &marks)?;
    // The proof: no form of any mark, and no redaction marker ("[REDACTED]"), in anything the build wrote (data/ and
    // the manifest; the sync swapped the manifest's, as it does on every write).
    on(BuildProgress::Stage("redact-check"));
    let checked = crate::redact::check(dir, &[data.clone(), dir.join("manifest.json")])?;
    if !checked.pass() {
        code = 1;
    }
    let redact = Some(checked);
    if code == 0
        && let Some(raw) = raw_hash
        && let Some(files) = data_files
    {
        // (The sync writes manifest.json and .out/, never data/: the scrub's hashes are still data/ as it is.)
        let output = fingerprint_of(&files);
        let same = previous
            .as_ref()
            .is_some_and(|p| p.raw == raw && p.output == output && p.algorithm == algorithm);
        if !same {
            fs::write(
                cache_path,
                format!(
                    "{}\n",
                    serde_json::to_string_pretty(&BuildFingerprint {
                        raw,
                        output,
                        algorithm
                    })?
                ),
            )?;
        }
    }
    Ok(BuildResult {
        exit_code: code,
        credentials_in: None,
        scrub: report,
        sync: Some(synced),
        redact,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_algorithm_hash_covers_every_source_file() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut on_disk: Vec<String> = fs::read_dir(&src)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".rs"))
            .collect();
        on_disk.sort();
        let hashed: Vec<String> = ALGORITHM_SOURCES
            .iter()
            .map(|(n, _)| n.to_string())
            .collect();
        assert_eq!(hashed, on_disk);
        for (name, bytes) in ALGORITHM_SOURCES {
            assert_eq!(
                *bytes,
                fs::read(src.join(name)).unwrap().as_slice(),
                "{name}"
            );
        }
        assert!(hashed.iter().any(|n| n == "scrub.rs"));
    }

    #[test]
    fn reports_raw_scrub_failure_and_progress_before_running_engine() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let raw = dir.join("raw");
        fs::create_dir_all(&raw).unwrap();
        fs::write(dir.join("demo.json"), r#"{"name":"fixture"}"#).unwrap();
        fs::write(raw.join("capture.json"), r#"{"client_secret":"synthetic"}"#).unwrap();
        let mut events = Vec::new();
        let result = build_with_raw(dir, &[], Some(raw), |event| events.push(event)).unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.credentials_in, Some("raw"));
        assert!(matches!(
            events.as_slice(),
            [BuildProgress::Stage("scrub-raw")]
        ));
        let report = fs::read_to_string(dir.join(".out/scrub.json")).unwrap();
        assert!(!report.contains("synthetic"));
        assert!(report.contains("credential"));
    }

    #[test]
    fn a_newer_take_replaces_the_demos_copy_of_the_recording() {
        // Record again, then Build: the second take is the one built, not the copy from the first build.
        let temp = tempfile::tempdir().unwrap();
        let (dir, raw) = (temp.path(), temp.path().join("raw"));
        fs::create_dir_all(&raw).unwrap();
        let take = |id: &str| {
            format!(
                r#"{{"states":{{"{id}":{{"app":"a","snap":"{id}"}}}},"beats":[{{"active":"a","states":{{"a":"{id}"}}}}]}}"#
            )
        };
        fs::write(dir.join("recording.json"), take("first")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        fs::write(raw.join("recording.json"), take("second")).unwrap();
        let config = serde_json::json!({ "name": "fixture", "apps": [{ "id": "a", "key": "A" }] });
        compile_base(dir, &raw, &config, false, "test").unwrap();
        let copy = fs::read_to_string(dir.join("recording.json")).unwrap();
        assert!(copy.contains("second") && !copy.contains("first"), "{copy}");
    }
}
