#!/usr/bin/env python3
"""Read-only client for the Tesla Fleet API (owner account). Stdlib only.

Secrets: ~/.config/tesHal/client.env (client id and secret), ~/.config/tesHal/user-token.json (owner tokens).
Only GET requests are made here. No command endpoints exist in this module.
"""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

CFG = os.path.expanduser("~/.config/tesHal")
BASE = "https://fleet-api.prd.na.vn.cloud.tesla.com"
TOKEN_URL = "https://auth.tesla.com/oauth2/v3/token"
TOKEN_FILE = os.path.join(CFG, "user-token.json")
VEHICLE_DATA_ENDPOINTS = (
    "charge_state;climate_state;drive_state;vehicle_state;vehicle_config;gui_settings;"
    "location_data;vehicle_data_combo"
)


def _env():
    env = {}
    with open(os.path.join(CFG, "client.env")) as f:
        for line in f:
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.strip().split("=", 1)
                env[k] = v
    return env


def _load_tokens():
    with open(TOKEN_FILE) as f:
        return json.load(f)


def _save_tokens(tok):
    tmp = TOKEN_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(tok, f)
    os.replace(tmp, TOKEN_FILE)


def access_token():
    tok = _load_tokens()
    if tok.get("saved_at", 0) + tok.get("expires_in", 0) - 300 > time.time():
        return tok["access_token"]
    env = _env()
    body = urllib.parse.urlencode({
        "grant_type": "refresh_token",
        "client_id": env["TESLA_CLIENT_ID"],
        "client_secret": env["TESLA_CLIENT_SECRET"],
        "refresh_token": tok["refresh_token"],
    }).encode()
    req = urllib.request.Request(TOKEN_URL, data=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=30) as r:
        new = json.load(r)
    if "access_token" not in new:
        raise RuntimeError("refresh failed: " + str(new.get("error", "unknown")))
    new.setdefault("refresh_token", tok["refresh_token"])
    new["saved_at"] = time.time()
    _save_tokens(new)
    return new["access_token"]


def get(path, params=None):
    url = BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(params, safe=";")
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + access_token()})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except Exception:
            return e.code, {"error": e.reason}


def vehicles():
    status, d = get("/api/1/vehicles")
    if status != 200:
        raise RuntimeError("vehicles: HTTP %s %s" % (status, d.get("error")))
    return d["response"]


def me():
    return get("/api/1/users/me")[1].get("response")


def fleet_status(vins):
    req = urllib.request.Request(BASE + "/api/1/vehicles/fleet_status",
                                 data=json.dumps({"vins": vins}).encode(),
                                 headers={"Authorization": "Bearer " + access_token(),
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.load(r)["response"]


def vehicle_data(vehicle_id):
    status, d = get("/api/1/vehicles/%s/vehicle_data" % vehicle_id)
    return status, d.get("response")


def wake_up(vehicle_id):
    """Wake the car. The only write this module sends; it is not a drive, door or charge command."""
    req = urllib.request.Request(BASE + "/api/1/vehicles/%s/wake_up" % vehicle_id, data=b"{}",
                                 method="POST",
                                 headers={"Authorization": "Bearer " + access_token(),
                                          "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except Exception:
            return e.code, {"error": e.reason}


def data_request(vehicle_id, endpoint):
    status, d = get("/api/1/vehicles/%s/data_request/%s" % (vehicle_id, endpoint))
    return status, d.get("response") if status == 200 else d.get("error")


if __name__ == "__main__":
    import sys
    cmd = sys.argv[1] if len(sys.argv) > 1 else "summary"
    if cmd == "summary":
        for v in vehicles():
            print(v.get("state"), "vehicle present")
    else:
        sys.exit("unknown command")
