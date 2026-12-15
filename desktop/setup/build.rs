// Packs the finished app (.exe) into the installer. CI sets VELO_APP_EXE to the built app.
// Without it (a quick local check) the installer is built with an empty payload.
use std::io::Write;
use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-env-changed=VELO_APP_EXE");
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("payload.bin");
    let mut payload: Vec<u8> = Vec::new();
    if let Ok(path) = env::var("VELO_APP_EXE") {
        println!("cargo:rerun-if-changed={}", path);
        let raw = fs::read(&path).unwrap_or_else(|e| panic!("cannot read VELO_APP_EXE ({}): {}", path, e));
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
        enc.write_all(&raw).expect("compress");
        let packed = enc.finish().expect("compress");
        payload.extend_from_slice(&(raw.len() as u64).to_le_bytes()); // first 8 bytes: size after unpacking
        payload.extend_from_slice(&packed);
        println!("cargo:warning=app {} bytes -> packed {} bytes", raw.len(), packed.len());
    }
    fs::write(&out, payload).expect("write payload");
    tauri_build::build();
}
