fn main() {
    // ONNX Runtime is linked statically and uses __isPlatformVersionAtLeast from clang's runtime.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let out = std::process::Command::new("xcrun").args(["clang", "--print-resource-dir"]).output().expect("xcrun clang");
        let dir = String::from_utf8(out.stdout).expect("clang resource dir");
        println!("cargo:rustc-link-search={}/lib/darwin", dir.trim());
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
    tauri_build::build()
}
