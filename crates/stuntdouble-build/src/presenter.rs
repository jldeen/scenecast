//! Who's presenting: the demo's `presenter.json` (packages/core/lib/presenter.mjs fills `recorded` at build; the
//! replica swaps it for `now` as it loads, so a change needs no rebuild). The CLI (`stunt presenter`) and the desktop
//! app write `now` and `keep` here, the one writer for both.

use std::fs;
use std::io;
use std::path::Path;

use base64::Engine as _;
use serde_json::{Map, Value, json};

pub const PRESENTER_FILE: &str = "presenter.json";

/// The demo's presenter.json as it is, or an empty object when there's none (or it can't be read).
pub fn read(dir: &Path) -> Value {
    fs::read_to_string(dir.join(PRESENTER_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| Value::Object(Map::new()))
}

fn write(dir: &Path, value: &Value) -> io::Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(io::Error::other)? + "\n";
    let tmp = dir.join(".presenter.json.tmp");
    fs::write(&tmp, text)?;
    fs::rename(&tmp, dir.join(PRESENTER_FILE))
}

/// A picture as a data: URL, so presenter.json carries it (and an export with it).
fn photo_url(file: &Path) -> io::Result<String> {
    let bytes = fs::read(file)?;
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "{}: use a .png, .jpg, .gif, .webp or .svg picture",
                    file.display()
                ),
            ));
        }
    };
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Sets who presents now (`name`, and `photo` when given). An empty name goes back to the recorded presenter.
pub fn set_now(dir: &Path, name: &str, photo: Option<&Path>) -> io::Result<Value> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return clear_now(dir);
    }
    let mut value = read(dir);
    let photo = photo.map(photo_url).transpose()?;
    value["now"] = json!({ "name": name, "photo": photo });
    write(dir, &value)?;
    Ok(value)
}

/// Back to the recorded presenter.
pub fn clear_now(dir: &Path) -> io::Result<Value> {
    let mut value = read(dir);
    value["now"] = Value::Null;
    write(dir, &value)?;
    Ok(value)
}

/// Adds story characters that must never be swapped.
pub fn add_keep(dir: &Path, names: &[String]) -> io::Result<Value> {
    let mut value = read(dir);
    let mut keep: Vec<String> = value["keep"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    for n in names {
        let n = n.split_whitespace().collect::<Vec<_>>().join(" ");
        if !n.is_empty() && !keep.contains(&n) {
            keep.push(n);
        }
    }
    value["keep"] = json!(keep);
    write(dir, &value)?;
    Ok(value)
}

/// The recorded presenter's name and who presents now (None: the recorded one).
pub fn names(value: &Value) -> (Option<String>, Option<String>) {
    let s = |v: &Value| v.as_str().map(str::to_owned);
    (s(&value["recorded"]["name"]), s(&value["now"]["name"]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sets_and_clears_now_keeping_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(PRESENTER_FILE),
            r#"{"recorded":{"name":"Jessica Deen"},"keep":["Jessica Park"]}"#,
        )
        .unwrap();
        let v = set_now(dir.path(), "  Anne   Krupke ", None).unwrap();
        assert_eq!(v["now"]["name"], "Anne Krupke");
        assert_eq!(read(dir.path())["recorded"]["name"], "Jessica Deen");
        fs::write(dir.path().join("me.png"), [1u8, 2, 3]).unwrap();
        let v = set_now(dir.path(), "Anne", Some(&dir.path().join("me.png"))).unwrap();
        assert_eq!(v["now"]["photo"], "data:image/png;base64,AQID");
        let v = add_keep(dir.path(), &["Jessica Park".into(), "Pat Doe".into()]).unwrap();
        assert_eq!(v["keep"], json!(["Jessica Park", "Pat Doe"]));
        let v = set_now(dir.path(), " ", None).unwrap();
        assert!(v["now"].is_null());
        assert_eq!(
            names(&read(dir.path())),
            (Some("Jessica Deen".into()), None)
        );
    }
}
