//! Optional `exebox.toml` + CLI flag merge for `exebox deploy`.

use crate::memory;
use crate::name::validate_name;
use crate::pangolin::Visibility;
use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize, Default)]
pub struct DeployFile {
    pub name: Option<String>,
    /// RAM GiB: 1, 2, or 4
    pub memory: Option<u32>,
    /// When true, guest HTTPS is public (SSO off). Default false → private.
    pub public: Option<bool>,
    pub port: Option<u16>,
    pub build: Option<BuildSection>,
    pub start: Option<StartSection>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct BuildSection {
    pub install: Option<String>,
    pub command: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct StartSection {
    pub command: Option<String>,
    /// Working directory relative to synced app root
    pub cwd: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DeployPlan {
    pub name: String,
    pub dir: PathBuf,
    pub memory: Option<String>,
    pub visibility: Visibility,
    pub port: u16,
    pub install_cmd: Option<String>,
    pub build_cmd: Option<String>,
    pub start_cmd: Option<String>,
    pub start_cwd: Option<String>,
}

/// Load `exebox.toml` from `dir` if present.
pub fn load_deploy_file(dir: &Path) -> Result<Option<DeployFile>> {
    let path = dir.join("exebox.toml");
    if !path.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .with_context(|| format!("read {}", path.display()))?;
    let file: DeployFile = toml::from_str(&raw)
        .with_context(|| format!("parse {}", path.display()))?;
    Ok(Some(file))
}

/// Sanitize a directory basename into a DNS-safe sandbox name candidate.
pub fn sanitize_name_from_dir(dir: &Path) -> Result<String> {
    let base = dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("app")
        .to_ascii_lowercase();
    let mut out = String::new();
    for c in base.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if c == '_' || c == '.' || c == ' ' {
            out.push('-');
        } else if c == '-' {
            out.push('-');
        }
    }
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        bail!(
            "could not derive sandbox name from directory '{}' — pass a name argument",
            dir.display()
        );
    }
    // Truncate to 63
    let out = if out.len() > 63 {
        out.chars().take(63).collect::<String>()
    } else {
        out
    };
    let out = out.trim_end_matches('-').to_string();
    validate_name(&out)?;
    Ok(out)
}

/// Merge CLI flags over optional `exebox.toml` and directory defaults.
///
/// Precedence: CLI flags > config file > auto (dir basename / private / port 80).
pub fn merge_deploy_plan(
    dir: PathBuf,
    cli_name: Option<String>,
    cli_memory: Option<String>,
    cli_public: bool,
    cli_private: bool,
    file: Option<DeployFile>,
    default_port: u16,
) -> Result<DeployPlan> {
    let file = file.unwrap_or_default();

    let name = if let Some(n) = cli_name {
        n
    } else if let Some(n) = file.name {
        n
    } else {
        sanitize_name_from_dir(&dir)?
    };
    validate_name(&name)?;

    let memory = if let Some(m) = cli_memory {
        Some(memory::parse_limits_memory(&m)?.to_string())
    } else if let Some(m) = file.memory {
        Some(memory::parse_limits_memory(&m.to_string())?.to_string())
    } else {
        None
    };

    let visibility = if cli_public {
        Visibility::Public
    } else if cli_private {
        Visibility::Private
    } else if file.public == Some(true) {
        Visibility::Public
    } else {
        // Deploy default: private
        Visibility::Private
    };

    let port = file.port.unwrap_or(default_port);
    if port == 0 {
        bail!("port must be non-zero");
    }

    Ok(DeployPlan {
        name,
        dir,
        memory,
        visibility,
        port,
        install_cmd: file.build.as_ref().and_then(|b| b.install.clone()),
        build_cmd: file.build.as_ref().and_then(|b| b.command.clone()),
        start_cmd: file.start.as_ref().and_then(|s| s.command.clone()),
        start_cwd: file.start.as_ref().and_then(|s| s.cwd.clone()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exebox_toml() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("exebox.toml"),
            r#"
name = "flashcards"
memory = 2
public = true
port = 80

[build]
install = "npm ci"
command = "npm run build"

[start]
command = "node .next/standalone/server.js"
cwd = ".next/standalone"
"#,
        )
        .unwrap();
        let file = load_deploy_file(dir.path()).unwrap().unwrap();
        assert_eq!(file.name.as_deref(), Some("flashcards"));
        assert_eq!(file.memory, Some(2));
        assert_eq!(file.public, Some(true));
        assert_eq!(file.build.as_ref().unwrap().install.as_deref(), Some("npm ci"));
        assert_eq!(
            file.start.as_ref().unwrap().command.as_deref(),
            Some("node .next/standalone/server.js")
        );
    }

    #[test]
    fn sanitize_dirname() {
        let dir = PathBuf::from("/tmp/My_Cool.App");
        assert_eq!(sanitize_name_from_dir(&dir).unwrap(), "my-cool-app");
    }

    #[test]
    fn merge_cli_wins_over_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = DeployFile {
            name: Some("from-file".into()),
            public: Some(true),
            memory: Some(1),
            ..Default::default()
        };
        let plan = merge_deploy_plan(
            dir.path().to_path_buf(),
            Some("cli-name".into()),
            Some("2".into()),
            false,
            true,
            Some(file),
            80,
        )
        .unwrap();
        assert_eq!(plan.name, "cli-name");
        assert_eq!(plan.memory.as_deref(), Some("2GiB"));
        assert_eq!(plan.visibility, Visibility::Private);
    }

    #[test]
    fn merge_defaults_private() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("myapp")).unwrap();
        let app = dir.path().join("myapp");
        let plan = merge_deploy_plan(app, None, None, false, false, None, 80).unwrap();
        assert_eq!(plan.name, "myapp");
        assert_eq!(plan.visibility, Visibility::Private);
        assert_eq!(plan.port, 80);
    }

    #[test]
    fn merge_file_public() {
        let dir = tempfile::tempdir().unwrap();
        let file = DeployFile {
            name: Some("pubapp".into()),
            public: Some(true),
            ..Default::default()
        };
        let plan =
            merge_deploy_plan(dir.path().to_path_buf(), None, None, false, false, Some(file), 80)
                .unwrap();
        assert_eq!(plan.visibility, Visibility::Public);
    }
}
