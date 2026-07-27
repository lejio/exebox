#!/usr/bin/env python3
"""exebox-pool — maintain warm Incus sandbox stock on this worker.

Capacity: max = floor((host_RAM − reserve) / env_size)
Warm batch: max(1, floor(fraction × max)) when max ≥ 1

When warm_ready == 0 and total < max, spawn min(batch, max − total) warm
instances (initial fill and refill after the last free warm is claimed).
"""

from __future__ import annotations

import base64
import fcntl
import json
import os
import secrets
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

GIB = 1024**3

META_DIR = Path(os.environ.get("EXEBOX_INCUS_META", "/etc/exebox/incus"))
LOCK_PATH = Path(os.environ.get("EXEBOX_POOL_LOCK", "/run/exebox/pool.lock"))
CAPACITY_PATH = META_DIR / "capacity"
OPERATOR_PUBKEY_PATH = META_DIR / "operator_pubkey"
KVM_PATH = Path("/etc/exebox/kvm")

FRACTION = float(os.environ.get("EXEBOX_POOL_FRACTION", "0.25"))
RESERVE_GIB = float(os.environ.get("EXEBOX_POOL_RAM_RESERVE_GIB", "1"))
ENV_GIB = float(os.environ.get("EXEBOX_POOL_ENV_GIB", "1"))
IMAGE = os.environ.get("EXEBOX_POOL_IMAGE", "ubuntu/24.04/cloud")
PROFILE = os.environ.get("EXEBOX_POOL_PROFILE", "exebox")
LIMITS_MEMORY = os.environ.get("EXEBOX_POOL_LIMITS_MEMORY", "1GiB")
GUEST_USER = os.environ.get("EXEBOX_POOL_GUEST_USER", "ubuntu")
BRIDGE = os.environ.get("EXEBOX_POOL_BRIDGE", "incusbr0")
READY_TIMEOUT = int(os.environ.get("EXEBOX_POOL_READY_TIMEOUT", "300"))


def max_capacity(total_ram_bytes: int, reserve_gib: float = 1.0, env_gib: float = 1.0) -> int:
    """Slots = floor((total − reserve) / env_size)."""
    reserve = int(reserve_gib * GIB)
    slot = int(env_gib * GIB)
    if slot <= 0 or total_ram_bytes <= reserve:
        return 0
    return (total_ram_bytes - reserve) // slot


def warm_batch(max_slots: int, fraction: float = 0.25) -> int:
    """Batch size = max(1, floor(fraction × max)) when max ≥ 1."""
    if max_slots < 1:
        return 0
    return max(1, int(max_slots * fraction))


def run(cmd: list[str], check: bool = True, input_text: str | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        check=check,
        text=True,
        input=input_text,
        capture_output=True,
    )


def incus_query(path: str) -> Any:
    out = run(["incus", "query", path])
    return json.loads(out.stdout)


def host_ram_bytes() -> int:
    data = incus_query("/1.0/resources")
    total = data.get("memory", {}).get("total")
    if not isinstance(total, int) or total <= 0:
        raise RuntimeError(f"invalid memory.total from /1.0/resources: {total!r}")
    return total


def list_instances() -> list[dict[str, Any]]:
    data = incus_query("/1.0/instances?recursion=1")
    if not isinstance(data, list):
        return []
    return data


def instance_config(inst: dict[str, Any]) -> dict[str, str]:
    cfg = inst.get("config") or inst.get("expanded_config") or {}
    return {str(k): str(v) for k, v in cfg.items()}


def is_exebox_instance(cfg: dict[str, str]) -> bool:
    return any(k.startswith("user.exebox.") for k in cfg)


def is_warm_ready(cfg: dict[str, str]) -> bool:
    return cfg.get("user.exebox.pool") == "warm" and cfg.get("user.exebox.state") == "ready"


def instance_type() -> str:
    try:
        kvm = KVM_PATH.read_text(encoding="utf-8").strip().lower()
    except OSError:
        kvm = "no"
    return "virtual-machine" if kvm in ("yes", "true", "1") else "container"


def bridge_gateway_cidr() -> str:
    net = incus_query(f"/1.0/networks/{BRIDGE}")
    addr = (net.get("config") or {}).get("ipv4.address")
    if not addr or "/" not in addr:
        raise RuntimeError(f"{BRIDGE} missing config.ipv4.address")
    return str(addr)


def parse_gateway_cidr(cidr: str) -> tuple[str, int]:
    addr, prefix_s = cidr.split("/", 1)
    return addr, int(prefix_s)


def used_ipv4s(instances: list[dict[str, Any]], gateway: str) -> set[str]:
    used = {gateway}
    for inst in instances:
        name = inst.get("name")
        if not name:
            continue
        try:
            st = incus_query(f"/1.0/instances/{name}/state")
        except Exception:
            continue
        network = st.get("network") or {}
        for iface, info in network.items():
            if iface == "lo" or str(iface).startswith("lo."):
                continue
            for a in info.get("addresses") or []:
                if a.get("family") == "inet" and a.get("address"):
                    used.add(str(a["address"]))
    return used


def allocate_guest_ip(gateway_cidr: str, seed: str, used: set[str]) -> str:
    gw, prefix = parse_gateway_cidr(gateway_cidr)
    host_bits = 32 - prefix
    max_hosts = (1 << host_bits) - 2
    if max_hosts < 2:
        raise RuntimeError("subnet too small")

    parts = [int(x) for x in gw.split(".")]
    gw_u = (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]
    net_mask = (0xFFFFFFFF << host_bits) & 0xFFFFFFFF
    network = gw_u & net_mask

    h = 0
    for b in seed.encode():
        h = (h * 31 + b) & 0xFFFFFFFF
    start = 2 + (h % (max_hosts - 1))

    for offset in range(max_hosts):
        host = 2 + ((start - 2 + offset) % (max_hosts - 1))
        ip_u = network + host
        ip = f"{(ip_u >> 24) & 0xFF}.{(ip_u >> 16) & 0xFF}.{(ip_u >> 8) & 0xFF}.{ip_u & 0xFF}"
        if ip == gw:
            continue
        if ip not in used:
            return ip
    raise RuntimeError(f"no free IPv4 in {gateway_cidr}")


def static_network_config(guest_ip: str, gateway: str, prefix: int) -> str:
    return f"""version: 2
ethernets:
  id0:
    match:
      name: "en*"
    dhcp4: false
    dhcp6: false
    addresses: [{guest_ip}/{prefix}]
    routes:
      - to: default
        via: {gateway}
    nameservers:
      addresses: [{gateway}, 1.1.1.1]
  id1:
    match:
      name: "eth*"
    dhcp4: false
    dhcp6: false
    addresses: [{guest_ip}/{prefix}]
    routes:
      - to: default
        via: {gateway}
    nameservers:
      addresses: [{gateway}, 1.1.1.1]
"""


def warm_user_data(hostname: str) -> str:
    # No apt packages here — guest DNS can be flaky during first boot, and the
    # agent installs openssh via host-side `apt-get download` + `incus file push`.
    return f"""#cloud-config
hostname: {hostname}
fqdn: {hostname}
manage_etc_hosts: true
users:
  - default
  - name: {GUEST_USER}
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    lock_passwd: false
ssh_pwauth: false
manage_resolv_conf: true
resolv_conf:
  nameservers: ['1.1.1.1', '8.8.8.8']
"""


def write_capacity(max_slots: int, batch: int, total_ram: int) -> None:
    META_DIR.mkdir(parents=True, exist_ok=True)
    CAPACITY_PATH.write_text(
        json.dumps(
            {
                "max": max_slots,
                "batch": batch,
                "fraction": FRACTION,
                "reserve_gib": RESERVE_GIB,
                "env_gib": ENV_GIB,
                "total_ram_bytes": total_ram,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


def wait_ready(name: str, itype: str, timeout: int) -> str:
    """Wait for Running/Ready + guest IPv4; return the IPv4.

    Cloud images often reboot once during first boot — treat transient
    ``stopped`` as still warming (keep waiting). Hard-fail only on ``error``.
    """
    deadline = time.time() + timeout
    is_vm = itype == "virtual-machine"
    last = ""
    while time.time() < deadline:
        try:
            st = incus_query(f"/1.0/instances/{name}/state")
        except Exception as e:
            last = str(e)
            time.sleep(3)
            continue
        status = (st.get("status") or "").lower()
        last = status
        if status == "error":
            raise RuntimeError(f"{name} entered status {status}")
        if status == "stopped":
            # First-boot reboot blip; try to start again if Incus left it down.
            run(["incus", "start", name], check=False)
            time.sleep(3)
            continue
        if status not in ("running", "ready"):
            time.sleep(2)
            continue
        if is_vm and int(st.get("processes") or 0) <= 0:
            time.sleep(2)
            continue
        network = st.get("network") or {}
        for iface, info in network.items():
            if iface == "lo":
                continue
            for a in info.get("addresses") or []:
                if a.get("family") == "inet":
                    addr = a.get("address")
                    scope = a.get("scope")
                    if addr and not str(addr).startswith("127.") and scope != "link":
                        return str(addr)
        time.sleep(3)
    raise RuntimeError(f"timed out waiting for ready/IP on {name} (last={last})")


def delete_instance(name: str) -> None:
    """Force-stop and delete an instance; ignore missing/already-gone."""
    run(["incus", "stop", "-f", name], check=False)
    run(["incus", "delete", "-f", name], check=False)


def instance_age_seconds(inst: dict[str, Any]) -> float | None:
    """Age from Incus ``created_at``, or None if unknown."""
    raw = inst.get("created_at") or inst.get("createdAt")
    if not raw or not isinstance(raw, str):
        return None
    try:
        # Incus uses RFC3339 / Go time (often with ns + Z).
        normalized = raw.replace("Z", "+00:00")
        if "." in normalized:
            head, rest = normalized.split(".", 1)
            frac = ""
            tz = "+00:00"
            for i, ch in enumerate(rest):
                if ch.isdigit():
                    frac += ch
                else:
                    tz = rest[i:]
                    break
            frac = (frac + "000000")[:6]
            normalized = f"{head}.{frac}{tz}"
        created = datetime.fromisoformat(normalized)
        return max(0.0, time.time() - created.timestamp())
    except Exception:
        return None


def is_warming(cfg: dict[str, str]) -> bool:
    return cfg.get("user.exebox.pool") == "warming"


def reclaim_stale_warming(instances: list[dict[str, Any]]) -> int:
    """Delete leftover ``warming`` stock from failed/interrupted creates.

    Holds the pool lock, so no other agent is mid-create — any ``warming``
    older than READY_TIMEOUT (or with unknown age) is safe to discard.
    """
    reclaimed = 0
    for inst in instances:
        name = inst.get("name")
        if not name or not isinstance(name, str):
            continue
        cfg = instance_config(inst)
        if not is_warming(cfg):
            continue
        age = instance_age_seconds(inst)
        # Unknown age → reclaim (better than leaking forever).
        if age is not None and age < READY_TIMEOUT:
            print(f"warming in progress: {name} (age={int(age)}s)", flush=True)
            continue
        age_s = "unknown" if age is None else f"{int(age)}s"
        print(f"reclaiming stale warming {name} (age={age_s})", flush=True)
        delete_instance(name)
        reclaimed += 1
    return reclaimed


def ensure_sshd(name: str) -> None:
    check = run(
        ["incus", "exec", name, "--", "bash", "-lc", "command -v sshd >/dev/null || test -x /usr/sbin/sshd"],
        check=False,
    )
    if check.returncode == 0:
        run(
            [
                "incus",
                "exec",
                name,
                "--",
                "bash",
                "-lc",
                "systemctl enable --now ssh 2>/dev/null || systemctl enable --now sshd 2>/dev/null || true",
            ],
            check=False,
        )
        return

    deadline = time.time() + READY_TIMEOUT
    last_err = ""
    while time.time() < deadline:
        script = f"""set -euo pipefail
INSTANCE={name}
incus exec "$INSTANCE" -- bash -lc 'killall -9 apt-get apt dpkg 2>/dev/null || true' || true
sleep 1
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
apt-get download openssh-server openssh-sftp-server libwrap0 >/dev/null
for f in *.deb; do
  incus file push "$f" "$INSTANCE/tmp/$f"
done
incus exec "$INSTANCE" -- bash -lc 'dpkg -i /tmp/openssh-server*.deb /tmp/openssh-sftp-server*.deb /tmp/libwrap0*.deb || apt-get -f install -y -qq || true'
incus exec "$INSTANCE" -- bash -lc 'systemctl enable --now ssh || systemctl enable --now sshd'
incus exec "$INSTANCE" -- bash -lc 'command -v sshd >/dev/null || test -x /usr/sbin/sshd'
"""
        proc = run(["bash", "-lc", script], check=False)
        if proc.returncode == 0:
            return
        last_err = (proc.stderr or proc.stdout or "")[:500]
        time.sleep(5)
    raise RuntimeError(f"failed to install sshd in {name}: {last_err}")


def unlock_guest_user(name: str) -> None:
    """Unlock ubuntu and ensure ~/.ssh exists (key may be pre-baked next)."""
    run(
        [
            "incus",
            "exec",
            name,
            "--",
            "bash",
            "-lc",
            f"""
set -euo pipefail
USER={GUEST_USER}
if ! id -u "$USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$USER"
fi
usermod -p '*' "$USER"
passwd -u "$USER" 2>/dev/null || true
HOME_DIR=$(getent passwd "$USER" | cut -d: -f6)
install -d -m 700 -o "$USER" -g "$USER" "$HOME_DIR/.ssh"
""",
        ],
        check=False,
    )


def read_operator_pubkey(path: Path | None = None) -> str | None:
    """First non-empty line of operator_pubkey, or None if missing/empty."""
    p = path or OPERATOR_PUBKEY_PATH
    try:
        text = p.read_text(encoding="utf-8")
    except OSError:
        return None
    for line in text.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            return line
    return None


def authorized_keys_inject_script(user: str, key_b64: str) -> str:
    """Guest bash that installs a base64-encoded pubkey into authorized_keys."""
    # Not an f-string — guest script has many `$` / braces; substitute only placeholders.
    return """
set -euo pipefail
USER=__USER__
KEY_B64=__KEY_B64__
if ! id -u "$USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$USER"
fi
usermod -p '*' "$USER"
passwd -u "$USER" 2>/dev/null || true
HOME_DIR=$(getent passwd "$USER" | cut -d: -f6)
install -d -m 700 -o "$USER" -g "$USER" "$HOME_DIR/.ssh"
KEY=$(printf %s "$KEY_B64" | base64 -d)
AUTH="$HOME_DIR/.ssh/authorized_keys"
touch "$AUTH"
chmod 600 "$AUTH"
chown "$USER":"$USER" "$AUTH"
if ! grep -qxF "$KEY" "$AUTH" 2>/dev/null; then
  printf '%s\\n' "$KEY" >> "$AUTH"
fi
chown -R "$USER":"$USER" "$HOME_DIR/.ssh"
grep -qxF "$KEY" "$AUTH"
""".replace("__USER__", user).replace("__KEY_B64__", key_b64)


def inject_operator_pubkey(name: str, pubkey: str) -> None:
    """Write operator pubkey into guest authorized_keys (warm pre-bake)."""
    key = pubkey.strip()
    if not key:
        raise ValueError("operator pubkey is empty")
    key_b64 = base64.b64encode(key.encode()).decode("ascii")
    script = authorized_keys_inject_script(GUEST_USER, key_b64)
    run(["incus", "exec", name, "--", "bash", "-lc", script], check=True)


def mark_warm_ready(name: str, ssh_ready: bool) -> None:
    """Mark instance as warm-ready; set ssh_ready when operator key was baked."""
    args = [
        "incus",
        "config",
        "set",
        name,
        "user.exebox.pool=warm",
        "user.exebox.state=ready",
    ]
    if ssh_ready:
        args.append("user.exebox.ssh_ready=1")
    run(args)


def create_warm(instances: list[dict[str, Any]], gateway_cidr: str) -> str:
    name = f"ebx-{secrets.token_hex(4)}"
    itype = instance_type()
    gw, prefix = parse_gateway_cidr(gateway_cidr)
    used = used_ipv4s(instances, gw)
    guest_ip = allocate_guest_ip(gateway_cidr, name, used)
    hostname = f"{name}.exebox.dev"
    user_data = warm_user_data(hostname)
    net_cfg = static_network_config(guest_ip, gw, prefix)

    cmd = [
        "incus",
        "create",
        f"images:{IMAGE}",
        name,
        "--profile",
        PROFILE,
        "-c",
        f"limits.memory={LIMITS_MEMORY}",
        "-c",
        "user.exebox.pool=warming",
        "-c",
        "user.exebox.state=pending",
        "-c",
        f"user.exebox.instance_type={itype}",
        "-c",
        f"user.exebox.hostname={hostname}",
        "-c",
        f"cloud-init.user-data={user_data}",
        "-c",
        f"cloud-init.network-config={net_cfg}",
    ]
    if itype == "virtual-machine":
        cmd.append("--vm")

    print(f"creating warm {itype} {name} ({guest_ip}/{prefix})", flush=True)
    created = False
    try:
        run(cmd)
        created = True
        run(["incus", "start", name])
        wait_ready(name, itype, READY_TIMEOUT)
        ensure_sshd(name)
        unlock_guest_user(name)
        pubkey = read_operator_pubkey()
        ssh_ready = False
        if pubkey:
            inject_operator_pubkey(name, pubkey)
            ssh_ready = True
            print(f"pre-baked operator pubkey into {name}", flush=True)
        else:
            print(
                f"no {OPERATOR_PUBKEY_PATH}; claim-time key inject required for {name}",
                flush=True,
            )
        mark_warm_ready(name, ssh_ready=ssh_ready)
    except Exception:
        if created:
            print(f"cleaning up failed warm {name}", flush=True)
            delete_instance(name)
        raise
    print(f"warm ready: {name}", flush=True)
    return name


def acquire_lock() -> Any:
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    fh = open(LOCK_PATH, "a+", encoding="utf-8")
    try:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        fh.close()
        print("another pool-agent holds the lock; exiting", flush=True)
        sys.exit(0)
    return fh


def main() -> int:
    lock = acquire_lock()
    try:
        total_ram = host_ram_bytes()
        max_slots = max_capacity(total_ram, RESERVE_GIB, ENV_GIB)
        batch = warm_batch(max_slots, FRACTION)
        write_capacity(max_slots, batch, total_ram)

        instances = list_instances()
        reclaimed = reclaim_stale_warming(instances)
        if reclaimed:
            instances = list_instances()

        exebox = []
        warm_ready = 0
        warming = 0
        for inst in instances:
            cfg = instance_config(inst)
            if not is_exebox_instance(cfg):
                continue
            exebox.append(inst)
            if is_warm_ready(cfg):
                warm_ready += 1
            elif is_warming(cfg):
                warming += 1

        total = len(exebox)
        print(
            f"capacity max={max_slots} batch={batch} total={total} "
            f"warm_ready={warm_ready} warming={warming} reclaimed={reclaimed}",
            flush=True,
        )

        if warm_ready > 0:
            print("warm stock present; nothing to do", flush=True)
            return 0
        if warming > 0:
            # Fresh warming still within READY_TIMEOUT — let it finish next tick.
            print("warming in progress; deferring refill", flush=True)
            return 0
        if max_slots < 1 or total >= max_slots:
            print("no capacity for warm refill", flush=True)
            return 0

        to_create = min(batch, max_slots - total)
        gateway_cidr = bridge_gateway_cidr()
        created: list[str] = []
        for _ in range(to_create):
            # Refresh instance list between creates for IP allocation.
            instances = list_instances()
            try:
                created.append(create_warm(instances, gateway_cidr))
            except Exception as e:
                print(f"warm create failed: {e}", file=sys.stderr, flush=True)
                # Continue trying remaining slots; partial fill is OK.
        print(f"created {len(created)}/{to_create} warm instance(s)", flush=True)
        return 0 if created or to_create == 0 else 1
    finally:
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        lock.close()


if __name__ == "__main__":
    # Allow `python3 pool-agent.py --self-test` for offline capacity checks.
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        assert max_capacity(8 * GIB) == 7
        assert max_capacity(2 * GIB) == 1
        assert max_capacity(1 * GIB) == 0
        assert max_capacity(0) == 0
        assert warm_batch(0) == 0
        assert warm_batch(1) == 1
        assert warm_batch(4) == 1
        assert warm_batch(8) == 2
        assert warm_batch(3) == 1  # floor(0.75)=0 → max(1,0)=1
        assert is_warming({"user.exebox.pool": "warming"})
        assert not is_warming({"user.exebox.pool": "warm"})
        assert instance_age_seconds({}) is None
        assert "openssh-server" not in warm_user_data("warm-deadbeef.exebox.dev")
        import tempfile

        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "operator_pubkey"
            assert read_operator_pubkey(p) is None
            p.write_text("# comment\n\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake test@host\n", encoding="utf-8")
            assert read_operator_pubkey(p) == "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake test@host"
            p.write_text("\n# only comments\n", encoding="utf-8")
            assert read_operator_pubkey(p) is None
        script = authorized_keys_inject_script("ubuntu", "dGVzdA==")
        assert "authorized_keys" in script
        assert "KEY_B64=dGVzdA==" in script
        assert "base64 -d" in script
        print("OK pool-agent self-test")
        sys.exit(0)
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as e:
        err = (e.stderr or e.stdout or str(e)).strip()
        print(f"command failed: {e.cmd}: {err}", file=sys.stderr)
        sys.exit(1)
