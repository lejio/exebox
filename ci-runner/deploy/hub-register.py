"""Add a tested worker to the CI service. Runs as root on the hub; add-worker.sh does this.

Reads one JSON object: {"worker": {...an entry of workers.json...}, "port": 9446, "prefer": false}
Checks first that the hub reaches exactly that Incus and is trusted by it. Restarting the
service does not disturb running jobs: it finds their sandboxes again.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

DIR = os.environ.get("EXEBOX_CI_DIR", "/etc/exebox/ci")
FILE = DIR + "/workers.json"
SERVICE = "exebox-ci"
PREFER = """
const fs = require("fs"), file = process.env.EXEBOX_CI_SWITCHES_FILE;
if (!file) throw new Error("EXEBOX_CI_SWITCHES_FILE is not set");
let state = { version: 1, disabled: [], preferred: null };
try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
fs.writeFileSync(file + ".new", JSON.stringify({ ...state, preferred: process.argv[1] }));
fs.renameSync(file + ".new", file);
"""


def run(*args, stdin=""):
    return subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=60)


def check_connection(port, fingerprint):
    pem = run("openssl", "s_client", "-connect", f"127.0.0.1:{port}").stdout
    shown = run("openssl", "x509", "-noout", "-fingerprint", "-sha256", stdin=pem).stdout
    if shown.strip().split("=")[-1].replace(":", "").lower() != fingerprint:
        return "the certificate behind the hub's port is not this worker's"
    # -k is safe here: the certificate was just compared.
    reply = run("curl", "-sk", "--max-time", "10", "--cert", DIR + "/exebox-ci.crt",
                "--key", DIR + "/exebox-ci.key", f"https://127.0.0.1:{port}/1.0").stdout
    try:
        auth = json.loads(reply)["metadata"]["auth"]
    except (ValueError, KeyError):
        return "Incus did not answer"
    return None if auth == "trusted" else "Incus does not trust the hub's certificate"


def write(text):
    old = os.stat(FILE)
    fd, temp = tempfile.mkstemp(dir=DIR)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chown(temp, old.st_uid, old.st_gid)
    os.chmod(temp, old.st_mode & 0o777)
    os.replace(temp, FILE)


def restart(name):
    since = str(int(time.time()))
    if run("docker", "restart", SERVICE).returncode:
        return "the service did not restart"
    wait = float(os.environ.get("EXEBOX_CI_SETTLE", "15"))
    time.sleep(wait)
    done = run("docker", "logs", "--since", since, SERVICE)
    log = done.stdout + done.stderr
    if f"{name}=" not in log:
        return "the service did not start with the new worker:\n" + log[-1000:]
    if f"{name}: offline" in log:
        return "the service cannot reach the worker:\n" + log[-1000:]
    return None


def main():
    order = json.load(sys.stdin)
    worker, name = order["worker"], order["worker"]["name"]
    for attempt in range(6):
        problem = check_connection(order["port"], worker["fingerprint"])
        if problem is None:
            break
        time.sleep(float(os.environ.get("EXEBOX_CI_RETRY", "5")))
    else:
        sys.exit("error: " + problem)
    with open(FILE) as f:
        before = f.read()
    workers = json.loads(before)
    if any(w["name"] == name for w in workers):
        after = [worker if w["name"] == name else w for w in workers]
    else:
        after = [*workers, worker]
    if after != workers:
        write(json.dumps(after, indent=2) + "\n")
    if order.get("prefer"):
        done = run("docker", "exec", SERVICE, "node", "-e", PREFER, name)
        if done.returncode:
            write(before)
            sys.exit("error: could not make it the preferred worker: " + done.stderr[-500:])
    problem = restart(name)
    if problem:
        write(before)
        run("docker", "restart", SERVICE)
        sys.exit("error: " + problem + "\nThe previous worker list is back.")
    print(f"{name} takes jobs now" + (" and is tried first" if order.get("prefer") else ""))


main()
