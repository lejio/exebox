//! Stream a command into a guest via worker SSH + `incus exec`.

use anyhow::{bail, Context, Result};
use std::io::{self, IsTerminal};
use std::process::{Command, Stdio};

fn ssh_base_args(ssh_jump: &str) -> Result<Vec<String>> {
    let known = dirs::config_dir()
        .map(|d| d.join("exebox").join("known_hosts"))
        .context("config dir")?;
    Ok(vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-o".into(),
        format!("UserKnownHostsFile={}", known.display()),
        ssh_jump.to_string(),
    ])
}

/// Shell-escape a single argument for a remote `sh -c` / bash command line.
pub fn shell_quote(arg: &str) -> String {
    if arg.is_empty() {
        return "''".into();
    }
    if arg
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@' | '+'))
    {
        return arg.to_string();
    }
    // Single-quote with embedded `' → '\''`
    let mut out = String::from("'");
    for c in arg.chars() {
        if c == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// Build the remote command: `incus exec <instance> -- <argv…>`
pub fn remote_incus_exec(instance: &str, argv: &[String]) -> String {
    let mut parts = Vec::with_capacity(3 + argv.len());
    parts.push("incus".into());
    parts.push("exec".into());
    parts.push(shell_quote(instance));
    parts.push("--".into());
    for a in argv {
        parts.push(shell_quote(a));
    }
    parts.join(" ")
}

/// Run `incus exec` on the worker, streaming stdin/stdout/stderr to this process.
/// Returns the remote exit status code (or 255 on SSH failure).
pub fn exec_streaming(ssh_jump: &str, instance: &str, argv: &[String]) -> Result<i32> {
    if argv.is_empty() {
        bail!("command must not be empty");
    }
    let remote = remote_incus_exec(instance, argv);
    let mut args = ssh_base_args(ssh_jump)?;
    // Quiet: suppress "Connection to … closed." after TTY sessions.
    args.insert(0, "-q".into());
    // Allocate a TTY only when both ends are interactive terminals.
    if io::stdin().is_terminal() && io::stdout().is_terminal() {
        args.insert(0, "-t".into());
    }
    args.push(remote);

    let status = Command::new("ssh")
        .args(&args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .with_context(|| format!("ssh {ssh_jump} incus exec {instance}"))?;

    Ok(status.code().unwrap_or(255))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_spaces() {
        assert_eq!(shell_quote("hello"), "hello");
        assert_eq!(shell_quote("a b"), "'a b'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
    }

    #[test]
    fn builds_remote_exec() {
        let cmd = remote_incus_exec(
            "mybox",
            &["python3".into(), "-c".into(), "print(2+2)".into()],
        );
        assert_eq!(cmd, "incus exec mybox -- python3 -c 'print(2+2)'");
    }
}
