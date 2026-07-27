/// Build cloud-init user-data for an Exebox sandbox VM.
pub fn user_data(hostname: &str, ssh_pubkey: &str) -> String {
    let key = ssh_pubkey.trim();
    format!(
        r#"#cloud-config
hostname: {hostname}
fqdn: {hostname}
manage_etc_hosts: true
users:
  - default
  - name: ubuntu
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    # Default true re-locks ubuntu after CLI unlock while cloud-init is still running.
    lock_passwd: false
    ssh_authorized_keys:
      - {key}
ssh_pwauth: false
# Force classic resolv.conf — systemd-resolved often has no uplink DNS on first boot.
manage_resolv_conf: true
resolv_conf:
  nameservers: ['1.1.1.1', '8.8.8.8']
package_update: true
packages:
  - openssh-server
runcmd:
  - systemctl enable --now ssh || systemctl enable --now sshd || true
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn includes_key_and_hostname() {
        let ud = user_data("mybox.exebox.dev", "ssh-ed25519 AAAA test@host");
        assert!(ud.contains("hostname: mybox.exebox.dev"));
        assert!(ud.contains("ssh-ed25519 AAAA test@host"));
        assert!(ud.contains("openssh-server"));
        assert!(ud.contains("lock_passwd: false"));
        assert!(ud.contains("manage_resolv_conf: true"));
        assert!(ud.contains("systemctl enable --now ssh"));
    }
}
