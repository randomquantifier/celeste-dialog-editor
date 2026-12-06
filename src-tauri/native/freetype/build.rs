use sha2::{Digest, Sha256};
use std::{env, fs, path::Path, process::Command};

fn run(command: &mut Command) {
    let status = command.status().unwrap_or_else(|error| {
        panic!("Could not run {command:?}: {error}. Install CMake and the target C compiler.")
    });
    assert!(status.success(), "{command:?} failed with {status}");
}

pub fn build() {
    let pin: serde_json::Value = serde_json::from_str(include_str!("source.json")).unwrap();
    let version = pin["version"].as_str().unwrap();
    let checksum = pin["sha256"].as_str().unwrap();
    let archive = format!("native-cache/freetype-{version}.tar.gz");
    println!("cargo:rerun-if-changed={archive}");
    for file in ["build.rs", "source.json", "bridge.c", "CMakeLists.txt"] {
        println!("cargo:rerun-if-changed=native/freetype/{file}");
    }
    for variable in [
        "CC",
        "CFLAGS",
        "CMAKE_GENERATOR",
        "SDKROOT",
        "STATIC_VCRUNTIME",
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
    }

    let root = env::var_os("CARGO_MANIFEST_DIR").unwrap();
    let archive = Path::new(&root).join(&archive);
    let output = env::var_os("OUT_DIR").unwrap();
    let output = Path::new(&output);
    let bytes = fs::read(&archive)
        .expect("FreeType source archive is missing. Run npm run prepare:freetype first.");
    assert_eq!(
        format!("{:x}", Sha256::digest(&bytes)),
        checksum,
        "FreeType source archive SHA-256 mismatch"
    );
    let source = output.join(pin["directory"].as_str().unwrap());
    let extracted = source.join(".verified-source");
    if fs::read_to_string(&extracted).as_deref().ok() != Some(checksum) {
        // Extract exactly the bytes that were verified above.
        let checked_archive = output.join("freetype-source.tar.gz");
        fs::write(&checked_archive, bytes).unwrap();
        run(Command::new("cmake")
            .current_dir(output)
            .args(["-E", "tar", "xzf"])
            .arg(&checked_archive));
        fs::remove_file(checked_archive).unwrap();
        fs::write(extracted, checksum).unwrap();
    }

    let target = env::var("TARGET").unwrap();
    let build = output.join("freetype-build");
    let mut configure = Command::new("cmake");
    configure
        .arg("-S")
        .arg(Path::new(&root).join("native/freetype"))
        .arg("-B")
        .arg(&build)
        .arg(format!("-DFREETYPE_SOURCE_DIR={}", source.display()))
        .arg("-DCMAKE_BUILD_TYPE=Release");
    match target.as_str() {
        "aarch64-apple-darwin" | "x86_64-apple-darwin" => {
            let arch = if target.starts_with("aarch64") {
                "arm64"
            } else {
                "x86_64"
            };
            configure
                .arg(format!("-DCMAKE_OSX_ARCHITECTURES={arch}"))
                .arg("-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0");
        }
        "x86_64-pc-windows-msvc" => {
            let features = env::var("CARGO_CFG_TARGET_FEATURE").unwrap_or_default();
            // Tauri's current Windows configuration defaults to a static VC runtime.
            let tauri_static = env::var_os("STATIC_VCRUNTIME").is_none_or(|value| value != "false");
            let runtime =
                if tauri_static || features.split(',').any(|feature| feature == "crt-static") {
                    "MultiThreaded"
                } else {
                    "MultiThreadedDLL"
                };
            configure
                .args(["-A", "x64"])
                .arg(format!("-DCMAKE_MSVC_RUNTIME_LIBRARY={runtime}"));
        }
        "x86_64-unknown-linux-gnu" if env::var("HOST").unwrap() == target => {}
        _ => panic!("No FreeType build configuration for {target}"),
    }
    run(&mut configure);
    let compiler = fs::read_to_string(build.join("compiler.txt")).unwrap();
    println!("cargo:warning=Building pinned FreeType {version} ({checksum}) for {target} with {compiler}");
    run(Command::new("cmake").arg("--build").arg(&build).args([
        "--config",
        "Release",
        "--target",
        "celeste_freetype",
        "--parallel",
    ]));
    println!(
        "cargo:rustc-link-search=native={}",
        build.join("lib").display()
    );
    println!("cargo:rustc-link-lib=static=celeste_freetype");
    println!("cargo:rustc-link-lib=static=freetype");
}
