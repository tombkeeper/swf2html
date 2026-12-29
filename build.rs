use std::{env, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=runtime");
    println!("cargo:rerun-if-changed=scripts/build-player.cjs");
    println!("cargo:rerun-if-changed=scripts/package.json");
    println!("cargo:rerun-if-changed=scripts/package-lock.json");
    println!("cargo:rerun-if-env-changed=NODE");
    let status = Command::new(env::var_os("NODE").unwrap_or_else(|| "node".into()))
        .args(["--no-warnings", "scripts/build-player.cjs"])
        .status()
        .expect("Install Node.js 24+ or set NODE to its executable path");
    assert!(
        status.success(),
        "Player build failed. Install build dependencies with npm ci --prefix scripts --include=dev --ignore-scripts"
    );
}
