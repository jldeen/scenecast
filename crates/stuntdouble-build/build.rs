// Every source file of this crate, embedded for build::algorithm_hash: a build made by older code is never taken as
// up to date. Listed from src/ itself, so a new module can't be left out.
use std::{env, fs, path::Path};

fn main() {
    let src = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("src");
    println!("cargo:rerun-if-changed={}", src.display());
    let mut names: Vec<String> = fs::read_dir(&src)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".rs"))
        .collect();
    names.sort();
    let mut out = String::from("pub(crate) const ALGORITHM_SOURCES: &[(&str, &[u8])] = &[\n");
    for n in &names {
        let path = src.join(n);
        println!("cargo:rerun-if-changed={}", path.display());
        out.push_str(&format!(
            "    ({n:?}, include_bytes!({:?})),\n",
            path.display().to_string()
        ));
    }
    out.push_str("];\n");
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("algorithm_sources.rs"),
        out,
    )
    .unwrap();
}
