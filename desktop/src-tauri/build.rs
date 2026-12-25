fn main() {
    // ONNX Runtime is linked statically and uses __isPlatformVersionAtLeast from clang's runtime.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let out = std::process::Command::new("xcrun").args(["clang", "--print-resource-dir"]).output().expect("xcrun clang");
        let dir = String::from_utf8(out.stdout).expect("clang resource dir");
        println!("cargo:rustc-link-search={}/lib/darwin", dir.trim());
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
        capture_helper();
    }
    tauri_build::build()
}

/// Compiles the Swift capture helper into a static library linked into the app binary.
fn capture_helper() {
    let sources = ["SelectionResolver.swift", "OptionTap.swift", "PilotCore.swift", "PilotCapture.swift"]
        .map(|file| format!("../native/{file}"));
    for source in &sources {
        println!("cargo:rerun-if-changed={source}");
    }
    let out = std::env::var("OUT_DIR").expect("OUT_DIR");
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() { Ok("aarch64") => "arm64", _ => "x86_64" };
    let status = std::process::Command::new("xcrun")
        .args(["swiftc", "-O", "-swift-version", "5", "-emit-library", "-static", "-parse-as-library"])
        .args(["-module-name", "AtelierPilotCapture", "-target", &format!("{arch}-apple-macosx14.0"), "-o"])
        .arg(format!("{out}/libatelier_capture.a"))
        .args(&sources)
        .status()
        .expect("xcrun swiftc");
    assert!(status.success(), "Swift capture helper failed to compile");
    println!("cargo:rustc-link-search={out}");
    println!("cargo:rustc-link-lib=static=atelier_capture");
    // The Swift runtime ships with macOS; the SDK and toolchain hold its link stubs.
    let xcrun = |args: &[&str]| {
        let out = std::process::Command::new("xcrun").args(args).output().expect("xcrun");
        std::path::PathBuf::from(String::from_utf8(out.stdout).expect("path").trim())
    };
    println!("cargo:rustc-link-search={}/usr/lib/swift", xcrun(&["--show-sdk-path"]).display());
    let swiftc = xcrun(&["-f", "swiftc"]);
    let toolchain = swiftc.parent().and_then(std::path::Path::parent).expect("toolchain");
    println!("cargo:rustc-link-search={}/lib/swift/macosx", toolchain.display());
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}
