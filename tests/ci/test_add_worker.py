"""Offline tests for ci-runner/deploy/add-worker.sh and its helpers."""
import http.server
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

DEPLOY = pathlib.Path(__file__).resolve().parents[2] / "ci-runner/deploy"
FINGERPRINT = "ab" * 32

# Answers like the worker and the hub, and logs every command.
SSH = r"""#!/usr/bin/env bash
if [[ "$1" == -G ]]; then echo "hostname 198.51.100.9"; exit; fi
while [[ "$1" == -o ]]; do shift 2; done
host="$1"; shift
echo "$host: ${*:0:0}${*}" | head -c 300 | head -1 >>"$FAKE/log"
case "$*" in
  *os-release*) echo "${FAKE_FACTS:-ubuntu x86_64 no-kvm}" ;;
  mktemp*) echo /tmp/exebox-ci.abc123 ;;
  *"test -s /etc/newt/newt.env"*) [[ -e "$FAKE/newt.env" ]] ;;
  *"install -m 0600"*) [[ -z "${FAKE_NO_SECRET:-}" ]] && cat >"$FAKE/newt.env" ;;
  *checkip*) echo 203.0.113.7 ;;
  *certificate_fingerprint*) echo "$FAKE_FINGERPRINT" ;;
  *"alias list"*) [[ -n "${FAKE_IMAGE:-}" ]] ;;
  *"route show"*) echo 192.168.1.1 ;;
  *verify-isolation*) exit "${FAKE_ISOLATION:-0}" ;;
  *exebox-ci.crt) [[ "$*" == *" cat "* ]] && echo CERT || cat >/dev/null ;;
  *"python3 -I -c"*) cat >"$FAKE/order" ;;
  "tar "*) cat >/dev/null ;;
esac
"""


class Pangolin(http.server.BaseHTTPRequestHandler):
    def reply(self, data):
        body = json.dumps({"data": data}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        state = self.server.state
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        state["calls"].append((self.command, self.path, body))
        path = self.path
        if path.endswith("/sites"):
            self.reply({"sites": state["sites"]})
        elif path.endswith("/resources"):
            self.reply({"resources": state["resources"]})
        elif path.endswith("/targets"):
            self.reply({"targets": state["targets"]})
        elif path.endswith("/site"):
            state["sites"].append({"siteId": 9, "name": body["name"], "online": True})
            self.reply({"siteId": 9, "newtId": "id9", "secret": "s3cret"})
        elif path.endswith("/resource"):
            state["resources"].append({"resourceId": 30, **body})
            self.reply({"resourceId": 30})
        elif path.endswith("/target"):
            state["targets"].append(body)
            self.reply({})
        elif self.command == "DELETE":
            state["sites"] = [s for s in state["sites"] if not path.endswith(f"/{s['siteId']}")]
            self.reply({})

    do_GET = do_PUT = do_DELETE = handle_any

    def log_message(self, *args):
        pass


class AddWorker(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.tmp = pathlib.Path(self.dir.name)
        (self.tmp / "bin").mkdir()
        (self.tmp / "bin/ssh").write_text(SSH)
        (self.tmp / "bin/ssh").chmod(0o755)
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pangolin)
        self.state = self.server.state = {
            "calls": [], "targets": [],
            "sites": [{"siteId": 1, "name": "exebox-old", "online": True}],
            "resources": [{"resourceId": 5, "name": "incus-old", "proxyPort": 9443}],
        }
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        config = {"api_base": f"http://127.0.0.1:{self.server.server_port}/v1", "api_key": "k", "org_id": "o"}
        (self.tmp / "config.json").write_text(json.dumps({"pangolin": config}))
        (self.tmp / "blocked").write_text("# others\n198.51.100.20\n203.0.113.7\n")

    def add(self, *args, **env):
        return subprocess.run(
            ["bash", str(DEPLOY / "add-worker.sh"), *args], capture_output=True, text=True, timeout=60,
            env={**os.environ, "PATH": f"{self.tmp}/bin:{os.environ['PATH']}", "FAKE": str(self.tmp),
                 "FAKE_FINGERPRINT": FINGERPRINT, "EXEBOX_CONFIG": str(self.tmp / "config.json"),
                 "PANGOLIN_ENDPOINT": "https://pangolin.test", "EXEBOX_CI_RETRY": "0",
                 "EXEBOX_CI_BLOCKED_IPS": str(self.tmp / "blocked"), **env})

    def log(self):
        return (self.tmp / "log").read_text()

    def test_adds_a_new_machine(self):
        done = self.add("exebox-new", "me@new", "--slots", "3", "--cpus", "5", "--memory-gib", "7", "--prefer")
        self.assertEqual(done.returncode, 0, done.stderr)
        order = json.loads((self.tmp / "order").read_text())
        self.assertEqual(order, {
            "worker": {"name": "exebox-new", "endpoint": "https://gerbil:9444", "fingerprint": FINGERPRINT,
                       "arch": "x64", "isolation": "container", "slots": 3},
            "port": 9444, "prefer": True})
        self.assertIn("NEWT_ID=id9\nNEWT_SECRET=s3cret", (self.tmp / "newt.env").read_text())
        self.assertNotIn("s3cret", done.stdout + done.stderr + self.log())
        self.assertEqual(self.state["targets"], [{"siteId": 9, "ip": "localhost", "port": 8443}])
        log = self.log()
        self.assertIn("--slots 3 --cpus 5 --memory-gib 7 --disk-gib 20 --hub-ip 198.51.100.9 "
                      "--public-ip 203.0.113.7", log)
        self.assertIn("--block 198.51.100.20", log)
        self.assertNotIn("--block 203.0.113.7", log)
        self.assertIn("verify-isolation.sh 198.51.100.9 203.0.113.7 198.51.100.20 192.168.1.1", log)
        self.assertIn("build-image.sh", log)
        self.assertIn("me@new: rm -rf /tmp/exebox-ci.abc123", log)

    def test_running_again_creates_nothing_twice(self):
        self.assertEqual(self.add("exebox-new", "me@new").returncode, 0)
        self.state["calls"].clear()
        done = self.add("exebox-new", "me@new", FAKE_IMAGE="1")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual({c[0] for c in self.state["calls"]}, {"GET"})
        self.assertEqual(self.log().count("build-image.sh"), 1)

    def test_kvm_means_virtual_machines(self):
        self.assertEqual(self.add("exebox-new", "me@new", FAKE_FACTS="ubuntu aarch64 kvm").returncode, 0)
        worker = json.loads((self.tmp / "order").read_text())["worker"]
        self.assertEqual((worker["arch"], worker["isolation"]), ("arm64", "virtual-machine"))

    def test_failed_isolation_never_reaches_the_hub(self):
        done = self.add("exebox-new", "me@new", FAKE_ISOLATION="1")
        self.assertEqual(done.returncode, 1)
        self.assertIn("isolation check failed", done.stderr)
        self.assertFalse((self.tmp / "order").exists())

    def test_site_is_removed_when_its_secret_is_lost(self):
        self.assertEqual(self.add("exebox-new", "me@new", FAKE_NO_SECRET="1").returncode, 1)
        self.assertEqual([s["name"] for s in self.state["sites"]], ["exebox-old"])

    def test_refuses_a_site_it_has_no_secret_for(self):
        done = self.add("exebox-old", "me@new")
        self.assertEqual(done.returncode, 1)
        self.assertIn("its secret is not on", done.stderr)
        self.assertEqual({c[0] for c in self.state["calls"]}, {"GET"})

    def test_offline_tunnel_stops(self):
        self.assertEqual(self.add("exebox-new", "me@new").returncode, 0)
        (self.tmp / "order").unlink()
        self.state["sites"][-1]["online"] = False
        self.assertIn("tunnel did not connect", self.add("exebox-new", "me@new").stderr)
        self.assertFalse((self.tmp / "order").exists())

    def test_bad_input_changes_nothing(self):
        for args in (["x"], ["Bad_Name", "h"], ["ok", "h", "--slots", "0"], ["ok", "h", "--block", "x"],
                     ["ok", "h", "--isolation", "none"], ["ok", "h", "--nope"], ["ok", "--slots"]):
            self.assertEqual(self.add(*args).returncode, 1, args)
        self.assertEqual(self.add("ok", "h", FAKE_FACTS="debian x86_64 kvm").returncode, 1)
        self.assertNotIn("tar ", self.log())


# docker, openssl and curl as the hub sees them.
HUB_TOOLS = {
    "openssl": '[[ "$1" == s_client ]] && echo PEM || echo "sha256 Fingerprint=${FAKE_SHOWN}"',
    "curl": 'printf \'{"metadata":{"auth":"%s"}}\' "${FAKE_AUTH:-trusted}"',
    "docker": 'echo "docker $1 ${@: -1}" >>"$FAKE/log"; [[ "$1" == logs ]] && echo "${FAKE_LOG:-slots: new=1}"; '
              '[[ "$1" != exec || -z "${FAKE_NO_EXEC:-}" ]]',
}


class HubRegister(unittest.TestCase):
    OLD = [{"name": "old", "slots": 1}]
    NEW = {"name": "new", "fingerprint": FINGERPRINT, "slots": 1}

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.tmp = pathlib.Path(self.dir.name)
        for name, body in HUB_TOOLS.items():
            (self.tmp / name).write_text("#!/usr/bin/env bash\n" + body + "\n")
            (self.tmp / name).chmod(0o755)
        self.file = self.tmp / "workers.json"
        self.file.write_text(json.dumps(self.OLD))
        self.file.chmod(0o640)
        (self.tmp / "log").touch()

    def register(self, prefer=False, **env):
        return subprocess.run(
            [sys.executable, "-I", str(DEPLOY / "hub-register.py")], capture_output=True, text=True, timeout=60,
            input=json.dumps({"worker": self.NEW, "port": 9446, "prefer": prefer}),
            env={**os.environ, "PATH": f"{self.tmp}:{os.environ['PATH']}", "FAKE": str(self.tmp),
                 "FAKE_SHOWN": ":".join(["AB"] * 32), "EXEBOX_CI_DIR": str(self.tmp),
                 "EXEBOX_CI_SETTLE": "0", "EXEBOX_CI_RETRY": "0", **env})

    def workers(self):
        return json.loads(self.file.read_text())

    def test_adds_and_restarts(self):
        done = self.register(prefer=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.workers(), [*self.OLD, self.NEW])
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o640)
        self.assertEqual((self.tmp / "log").read_text(),
                         "docker exec new\ndocker restart exebox-ci\ndocker logs exebox-ci\n")

    def test_replaces_its_own_entry(self):
        self.file.write_text(json.dumps([{"name": "new", "slots": 9}, *self.OLD]))
        self.assertEqual(self.register().returncode, 0)
        self.assertEqual(self.workers(), [self.NEW, *self.OLD])

    def test_unreachable_or_untrusted_changes_nothing(self):
        for env in ({"FAKE_SHOWN": "CD"}, {"FAKE_AUTH": "untrusted"}):
            self.assertEqual(self.register(**env).returncode, 1)
            self.assertEqual(self.workers(), self.OLD)
        self.assertEqual((self.tmp / "log").read_text(), "")

    def test_failure_brings_back_the_old_list(self):
        for env in ({"FAKE_LOG": "crashed"}, {"FAKE_LOG": "slots: new=1\nnew: offline: timeout"}):
            done = self.register(**env)
            self.assertEqual(done.returncode, 1)
            self.assertIn("previous worker list is back", done.stderr)
            self.assertEqual(self.workers(), self.OLD)
        self.assertEqual(self.register(prefer=True, FAKE_NO_EXEC="1").returncode, 1)
        self.assertEqual(self.workers(), self.OLD)


if __name__ == "__main__":
    unittest.main()
