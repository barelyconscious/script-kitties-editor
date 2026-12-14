fn main() {
    let mut attributes = tauri_build::Attributes::new();

    // On Windows MSVC, embed the app manifest through the linker instead of
    // tauri-build's resource file. tauri-build links its resource (manifest
    // included) into binaries only (`rustc-link-arg-bins`), so the lib's unit-test
    // executable had no manifest: it imports comctl32's TaskDialogIndirect, which
    // only Common Controls v6 provides, and failed to start with
    // STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139). `rustc-link-arg` reaches every
    // target, tests included. tauri-build's own manifest is turned off so the app
    // binary doesn't get two (a duplicate-resource link error). Other targets
    // keep tauri-build's default.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }

    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
