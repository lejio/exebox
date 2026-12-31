"""Pangolin side of a CI worker: its site, and the hub port that leads to its Incus.

Used by add-worker.sh on your own machine. Reads the API key from the exebox CLI's config.
  has-site NAME       exit 0 if the site exists, 3 if not
  create-site NAME    create it and print newt.env; the secret is shown only once by Pangolin
  delete-site NAME    delete it; used when its secret could not be delivered
  port NAME           create the raw TCP resource if needed, print its hub port
  online NAME         exit 0 if the worker's tunnel is connected, 3 if not
"""
import json
import os
import sys
import urllib.error
import urllib.request

# Published by Gerbil on the hub (infra/ansible/roles/incus/defaults/main.yml).
PORTS = range(9443, 9453)


def config():
    path = os.environ.get("EXEBOX_CONFIG") or os.path.expanduser("~/.config/exebox/config.json")
    with open(path) as f:
        return json.load(f)["pangolin"]


CFG = config()
BASE = CFG["api_base"].rstrip("/")
ORG = f"/org/{CFG['org_id']}"


def api(method, path, body=None):
    request = urllib.request.Request(
        BASE + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": "Bearer " + CFG["api_key"],
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "exebox-cli",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            reply = json.load(response)
    except urllib.error.HTTPError as e:
        sys.exit(f"error: Pangolin answered {e.code} to {method} {path}: {e.read().decode()[:300]}")
    except urllib.error.URLError as e:
        sys.exit(f"error: cannot reach Pangolin: {e.reason}")
    return reply.get("data") or {}


def site(name):
    found = [s for s in api("GET", ORG + "/sites")["sites"] if s["name"] == name]
    if len(found) > 1:
        sys.exit(f"error: Pangolin has {len(found)} sites named {name}")
    return found[0] if found else None


def existing(name):
    found = site(name)
    if not found:
        sys.exit(f"error: Pangolin has no site named {name}")
    return found


def endpoint():
    host = BASE.split("//", 1)[1].split("/", 1)[0]
    if not host.startswith("api."):
        sys.exit("error: set PANGOLIN_ENDPOINT, it cannot be worked out from the API address")
    return "https://pangolin." + host[len("api."):]


def create_site(name):
    # Before creating anything, so a bad setting leaves nothing behind.
    address = os.environ.get("PANGOLIN_ENDPOINT") or endpoint()
    if site(name):
        sys.exit(f"error: Pangolin already has a site named {name}")
    made = api("PUT", ORG + "/site", {"name": name, "type": "newt"})
    print(f"PANGOLIN_ENDPOINT={address}\nNEWT_ID={made['newtId']}\nNEWT_SECRET={made['secret']}")


def port(name):
    site_id = existing(name)["siteId"]
    label = "incus-" + name.removeprefix("exebox-")
    resources = api("GET", ORG + "/resources")["resources"]
    mine = next((r for r in resources if r["name"] == label), None)
    if mine is None:
        used = {r.get("proxyPort") for r in resources}
        free = next((p for p in PORTS if p not in used), None)
        if free is None:
            sys.exit(f"error: hub ports {PORTS[0]}-{PORTS[-1]} are all in use")
        body = {"name": label, "http": False, "protocol": "tcp", "proxyPort": free}
        mine = {"proxyPort": free, **api("PUT", ORG + "/resource", body)}
    path = f"/resource/{mine['resourceId']}"
    targets = api("GET", path + "/targets").get("targets", [])
    if not any(t["siteId"] == site_id and t["port"] == 8443 for t in targets):
        if targets:
            sys.exit(f"error: resource {label} leads to another machine")
        api("PUT", path + "/target", {"siteId": site_id, "ip": "localhost", "port": 8443})
    print(mine["proxyPort"])


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    command, name = sys.argv[1:]
    if command == "has-site":
        sys.exit(0 if site(name) else 3)
    elif command == "create-site":
        create_site(name)
    elif command == "delete-site":
        api("DELETE", f"/site/{existing(name)['siteId']}")
    elif command == "port":
        port(name)
    elif command == "online":
        sys.exit(0 if existing(name).get("online") else 3)
    else:
        sys.exit(__doc__)


main()
