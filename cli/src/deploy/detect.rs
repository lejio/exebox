//! Detect Node / Next.js project layout for deploy.

use anyhow::{bail, Context, Result};
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectKind {
    Next,
    Node,
}

#[derive(Debug, Clone)]
pub struct DetectedRuntime {
    pub kind: ProjectKind,
    pub has_build_script: bool,
    pub has_start_script: bool,
    /// For Next: whether next.config has `output: "standalone"`
    pub next_standalone: bool,
}

pub fn detect_project(dir: &Path) -> Result<DetectedRuntime> {
    let pkg_path = dir.join("package.json");
    if !pkg_path.is_file() {
        bail!(
            "no package.json in {} — v1 deploy supports Node/Next only; \
             add exebox.toml [start] or open a Node project",
            dir.display()
        );
    }
    let raw = std::fs::read_to_string(&pkg_path)
        .with_context(|| format!("read {}", pkg_path.display()))?;
    let pkg: Value = serde_json::from_str(&raw)
        .with_context(|| format!("parse {}", pkg_path.display()))?;

    let deps = pkg.get("dependencies").cloned().unwrap_or(Value::Null);
    let dev = pkg.get("devDependencies").cloned().unwrap_or(Value::Null);
    let has_next = deps.get("next").is_some() || dev.get("next").is_some();

    let scripts = pkg.get("scripts").cloned().unwrap_or(Value::Null);
    let has_build_script = scripts.get("build").is_some();
    let has_start_script = scripts.get("start").is_some();

    if has_next {
        let standalone = next_has_standalone(dir)?;
        if !standalone {
            bail!(
                "Next.js project detected but output: \"standalone\" is not set in next.config. \
                 Add `output: \"standalone\"` to next.config.ts/js/mjs so deploy can run on :80 \
                 (see Next.js standalone output docs)"
            );
        }
        return Ok(DetectedRuntime {
            kind: ProjectKind::Next,
            has_build_script,
            has_start_script,
            next_standalone: true,
        });
    }

    Ok(DetectedRuntime {
        kind: ProjectKind::Node,
        has_build_script,
        has_start_script,
        next_standalone: false,
    })
}

fn next_has_standalone(dir: &Path) -> Result<bool> {
    for name in [
        "next.config.ts",
        "next.config.js",
        "next.config.mjs",
        "next.config.cjs",
    ] {
        let p = dir.join(name);
        if p.is_file() {
            let text = std::fs::read_to_string(&p)
                .with_context(|| format!("read {}", p.display()))?;
            // Lightweight check — avoid executing JS.
            if text.contains("standalone") {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_next_standalone() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            r#"{"dependencies":{"next":"16.0.0"},"scripts":{"build":"next build","start":"next start"}}"#,
        )
        .unwrap();
        std::fs::write(
            dir.path().join("next.config.ts"),
            r#"const nextConfig = { output: "standalone" }; export default nextConfig;"#,
        )
        .unwrap();
        let d = detect_project(dir.path()).unwrap();
        assert_eq!(d.kind, ProjectKind::Next);
        assert!(d.next_standalone);
    }

    #[test]
    fn rejects_next_without_standalone() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            r#"{"dependencies":{"next":"16.0.0"}}"#,
        )
        .unwrap();
        std::fs::write(dir.path().join("next.config.ts"), "export default {};").unwrap();
        assert!(detect_project(dir.path()).is_err());
    }

    #[test]
    fn detects_plain_node() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            r#"{"scripts":{"build":"tsc","start":"node dist/index.js"}}"#,
        )
        .unwrap();
        let d = detect_project(dir.path()).unwrap();
        assert_eq!(d.kind, ProjectKind::Node);
        assert!(d.has_build_script);
        assert!(d.has_start_script);
    }

    #[test]
    fn rejects_without_package_json() {
        let dir = tempfile::tempdir().unwrap();
        assert!(detect_project(dir.path()).is_err());
    }
}
