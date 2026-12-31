#!/usr/bin/env python3
"""The owner's car web app. Stdlib only.

Serves web/ on 127.0.0.1:8124. Put it behind a tunnel or reverse proxy with HTTPS if you need remote access.
Everything needs a session or token. Location coordinates are never sent to the browser.

  dashboard.py --new-token      writes a new token hash and prints the token once
  dashboard.py --set-password   sets the sign-in password
"""
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tesla_client as t  # noqa: E402
import preheat  # noqa: E402
import telemetry  # noqa: E402
import commands  # noqa: E402

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
PUBLIC = {"/manifest.webmanifest": "application/manifest+json", "/icon-180.png": "image/png",
          "/icon-192.png": "image/png", "/icon-512.png": "image/png"}
STATIC = {"/app.js": "text/javascript; charset=utf-8", "/app.css": "text/css; charset=utf-8"}

CFG = os.path.expanduser("~/.config/tesHal")
HASH_FILE = os.path.join(CFG, "dashboard-token.sha256")
CACHE_SECONDS = 60
BIND = ("127.0.0.1", 8124)

_cache = {"at": 0.0, "data": None}
_lock = threading.Lock()


def new_token():
    tok = secrets.token_urlsafe(32)
    fd = os.open(HASH_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(hashlib.sha256(tok.encode()).hexdigest() + "\n")
    return tok


def token_ok(candidate):
    if not candidate or not os.path.exists(HASH_FILE):
        return False
    with open(HASH_FILE) as f:
        want = f.read().strip()
    return hmac.compare_digest(hashlib.sha256(candidate.encode()).hexdigest(), want)


PASS_FILE = os.path.join(CFG, "dashboard-password.hash")
SESSION_FILE = os.path.join(CFG, "dashboard-sessions.json")
SESSION_DAYS = 30
_fails = {"n": 0, "until": 0.0}


def set_password():
    import getpass
    a = getpass.getpass("new dashboard password: ")
    b = getpass.getpass("repeat: ")
    if a != b or len(a) < 12:
        sys.exit("passwords differ or shorter than 12 characters")
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", a.encode(), salt, 600000)
    fd = os.open(PASS_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write("pbkdf2_sha256$600000$%s$%s\n" % (salt.hex(), dk.hex()))
    print("password set")


def password_ok(candidate):
    if not os.path.exists(PASS_FILE):
        return False
    if time.time() < _fails["until"]:
        return False
    with open(PASS_FILE) as f:
        _, it, salt, want = f.read().strip().split("$")
    dk = hashlib.pbkdf2_hmac("sha256", candidate.encode(), bytes.fromhex(salt), int(it))
    ok = hmac.compare_digest(dk.hex(), want)
    if ok:
        _fails["n"] = 0
    else:
        _fails["n"] += 1
        if _fails["n"] >= 5:
            _fails["until"] = time.time() + 600
            _fails["n"] = 0
    return ok


def _sessions():
    if not os.path.exists(SESSION_FILE):
        return {}
    with open(SESSION_FILE) as f:
        return {k: v for k, v in json.load(f).items() if v > time.time()}


def new_session():
    sid = secrets.token_urlsafe(32)
    sess = _sessions()
    sess[hashlib.sha256(sid.encode()).hexdigest()] = time.time() + SESSION_DAYS * 86400
    fd = os.open(SESSION_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(sess, f)
    return sid


def session_ok(sid):
    if not sid:
        return False
    return hashlib.sha256(sid.encode()).hexdigest() in _sessions()


def _find(obj):
    """The cached endpoint nests the vehicle data, sometimes as a JSON string."""
    if isinstance(obj, str):
        try:
            obj = json.loads(obj)
        except ValueError:
            return None
    if isinstance(obj, dict):
        if "charge_state" in obj:
            return obj
        for x in obj.values():
            found = _find(x)
            if found:
                return found
    return None


PICK = {
    "charge": ("charge_state", ("battery_level", "battery_range", "charging_state", "charge_limit_soc", "charger_power",
                                "charger_actual_current", "charge_current_request", "charge_current_request_max",
                                "minutes_to_full_charge", "charge_port_door_open")),
    "climate": ("climate_state", ("inside_temp", "outside_temp", "is_climate_on", "driver_temp_setting", "seat_heater_left",
                                  "seat_heater_right", "seat_heater_rear_left", "seat_heater_rear_right",
                                  "steering_wheel_heater", "defrost_mode", "climate_keeper_mode",
                                  "cabin_overheat_protection")),
    "state": ("vehicle_state", ("locked", "sentry_mode", "odometer", "car_version", "df", "dr", "pf", "pr", "ft", "rt",
                                "tpms_pressure_fl", "tpms_pressure_fr", "tpms_pressure_rl", "tpms_pressure_rr")),
    "units": ("gui_settings", ("gui_distance_units", "gui_temperature_units")),
}


def build_summary():
    v = t.vehicles()[0]
    out = {"fetched_at": int(time.time()), "name": v.get("display_name"), "online_state": v.get("state")}
    status, vd = t.vehicle_data(str(v["id"]))
    if status != 200 or not vd:
        _, cached = t.get("/api/1/vehicles/%s/vehicle_data_cached" % v["vin"])
        vd = _find(cached)
    if not vd:
        out["error"] = "No data yet. Wake the car."
        return out
    for key, (section, fields) in PICK.items():
        src = vd.get(section) or {}
        out[key] = {k: src[k] for k in fields if src.get(k) is not None}
    sw = (vd.get("vehicle_state") or {}).get("software_update") or {}
    out["software"] = {k: sw.get(k) for k in ("status", "version", "download_perc", "install_perc", "expected_duration_sec")
                       if sw.get(k) is not None}
    stamp = (vd.get("charge_state") or {}).get("timestamp")
    out["data_at"] = int(stamp / 1000) if stamp else out["fetched_at"]
    if v.get("state") == "online":
        s, alerts = t.get("/api/1/vehicles/%s/recent_alerts" % v["id"])
        if s == 200:
            out["recent_alerts"] = (alerts.get("response") or {}).get("recent_alerts")
    return out


_history = {"at": 0.0, "data": None}


def history():
    if _history["data"] is None or time.time() - _history["at"] > 600:
        status, d = t.get("/api/1/dx/charging/history")
        rows = telemetry.bill_rows(d)
        out = {"charging": sorted(rows, key=lambda r: r["date"] or "", reverse=True)[:30]}
        if status != 200:
            out["charging_error"] = "Tesla did not return charging history (%s)." % status
        _history.update(at=time.time(), data=out)
    return _history["data"]


def frames_version():
    d = os.path.join(WEB, "frames")
    return int(max((e.stat().st_mtime for e in os.scandir(d)), default=0)) if os.path.isdir(d) else 0


_last_wake = {"at": 0.0}


def wake_car():
    """Rate-limited to one call per 60 seconds."""
    if time.time() - _last_wake["at"] < 60:
        return 429, {"error": "wake sent recently, wait a minute"}
    v = t.vehicles()[0]
    status, d = t.wake_up(v["id"])
    _last_wake["at"] = time.time()
    _cache["at"] = 0.0
    if status != 200:
        return 502, {"error": "wake_up HTTP %s" % status}
    return 200, {"state": (d.get("response") or {}).get("state")}


def summary_cached():
    with _lock:
        if _cache["data"] is None or time.time() - _cache["at"] > CACHE_SECONDS:
            _cache["data"] = build_summary()
            _cache["at"] = time.time()
        return _cache["data"]


LOGIN = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>tesHal sign in</title>
<style>body{font:16px system-ui,sans-serif;background:#0e1116;color:#e6e6e6;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
form{background:#161b22;border:1px solid #242b36;border-radius:8px;padding:20px;width:min(90vw,320px)}
input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:6px;border:1px solid #242b36;background:#0e1116;color:#e6e6e6;margin:8px 0}
button{width:100%;padding:10px;font-size:16px;border:0;border-radius:6px;background:#238636;color:#fff}</style>
<form method="post" action="/login"><h1 style="font-size:18px;margin:0">tesHal</h1>
<input type="password" name="password" placeholder="Password" autofocus required><button>Sign in</button></form>
"""


class Handler(BaseHTTPRequestHandler):
    server_version = "tesHal"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype, cookie=None, location=None, cache="no-store", filename=None):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        if filename:
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % filename)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if location:
            self.send_header("Location", location)
        self.end_headers()
        self.wfile.write(data)

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            if part.strip().startswith(name + "="):
                return part.strip()[len(name) + 1:]
        return None

    def do_GET(self):
        url = urlparse(self.path)
        qs = parse_qs(url.query)
        cookie_tok = None
        for part in (self.headers.get("Cookie") or "").split(";"):
            if part.strip().startswith("tesHal="):
                cookie_tok = part.strip()[len("tesHal="):]
        bearer = (self.headers.get("Authorization") or "").replace("Bearer ", "", 1)
        url_tok = qs.get("t", [""])[0]
        if url_tok and token_ok(url_tok):
            cookie = "tesHal=%s; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict" % url_tok
            return self._send(302, "", "text/plain", cookie=cookie, location="/")
        if url.path in PUBLIC:
            return self._file(url.path[1:], PUBLIC[url.path], cache="public, max-age=86400")
        ok = session_ok(cookie_tok) or token_ok(cookie_tok) or token_ok(bearer)
        if not ok:
            if url.path in ("/", "/login"):
                return self._send(200, LOGIN, "text/html; charset=utf-8")
            return self._send(401, json.dumps({"error": "unauthorised"}), "application/json")
        try:
            return self._get(url.path, self._who(cookie_tok, bearer))
        except Exception as e:
            return self._send(502, json.dumps({"error": "upstream: %s" % html.escape(str(e))}), "application/json")

    def _who(self, cookie_tok, bearer):
        return hashlib.sha256((cookie_tok or bearer).encode()).hexdigest()

    def _json(self, obj, code=200):
        return self._send(code, json.dumps(obj), "application/json")

    def _file(self, name, ctype, cache="no-store"):
        with open(os.path.join(WEB, name), "rb") as f:
            return self._send(200, f.read(), ctype, cache=cache)

    def _get(self, path, who):
        if path == "/":
            return self._file("index.html", "text/html; charset=utf-8")
        if path in STATIC:
            return self._file(path[1:], STATIC[path])
        frame = re.fullmatch(r"/frames/([a-z]+[0-9]*)\.webp", path)
        if frame and os.path.isfile(os.path.join(WEB, "frames", frame[1] + ".webp")):
            return self._file("frames/" + frame[1] + ".webp", "image/webp", "private, max-age=604800")
        if path == "/api/meta":
            return self._json({"frames": frames_version(), "armed": commands.armed_for(who)})
        if path == "/api/summary":
            return self._json(summary_cached())
        if path == "/api/online":
            return self._json({"online": t.vehicles()[0].get("state") == "online"})
        if path == "/api/schedules":
            return self._json(preheat.jobs())
        if path == "/api/history":
            return self._json(history())
        if path == "/api/telemetry":
            return self._json(telemetry.summary())
        if path == "/api/series":
            return self._json(telemetry.series())
        route = re.fullmatch(r"/api/trip/([0-9]+)", path)
        if route:
            found = telemetry.trip_route(int(route[1]))
            return self._json(found) if found else self._json({"error": "not found"}, 404)
        export = re.fullmatch(r"/api/export/([a-z_]+)\.csv", path)
        if export and export[1] in telemetry.TABLES:
            return self._send(200, telemetry.export_csv(export[1]), "text/csv; charset=utf-8",
                              filename="tesHal-%s.csv" % export[1])
        return self._send(404, "not found", "text/plain")

    def do_POST(self):
        url = urlparse(self.path)
        cookie_tok = None
        for part in (self.headers.get("Cookie") or "").split(";"):
            if part.strip().startswith("tesHal="):
                cookie_tok = part.strip()[len("tesHal="):]
        bearer = (self.headers.get("Authorization") or "").replace("Bearer ", "", 1)
        if url.path == "/login":
            size = min(int(self.headers.get("Content-Length") or 0), 4096)
            form = parse_qs(self.rfile.read(size).decode("utf-8", "replace"))
            if password_ok((form.get("password") or [""])[0]):
                cookie = "tesHal=%s; Path=/; Max-Age=%d; HttpOnly; Secure; SameSite=Strict" % (
                    new_session(), SESSION_DAYS * 86400)
                return self._send(302, "", "text/plain", cookie=cookie, location="/")
            return self._send(401, LOGIN.replace('<form', '<p style="color:#f85149">Wrong password, or too many tries. Wait 10 minutes after five failures.</p><form', 1), "text/html; charset=utf-8")
        if url.path not in ("/api/wake", "/api/schedules", "/api/schedules/cancel", "/api/command", "/api/arm"):
            return self._send(405, "not allowed", "text/plain")
        if not (session_ok(cookie_tok) or token_ok(cookie_tok) or token_ok(bearer)):
            return self._send(401, json.dumps({"error": "unauthorised"}), "application/json")
        if self.headers.get("X-tesHal") != "1":
            return self._send(403, json.dumps({"error": "missing header"}), "application/json")
        if url.path != "/api/wake":
            return self._action(url.path, self._who(cookie_tok, bearer))
        try:
            with _lock:
                code, body = wake_car()
        except Exception as e:
            code, body = 502, {"error": "upstream: %s" % html.escape(str(e))}
        return self._send(code, json.dumps(body), "application/json")

    def _action(self, path, who):
        try:
            size = min(int(self.headers.get("Content-Length") or 0), 4096)
            body = json.loads(self.rfile.read(size) or b"{}")
            if path == "/api/arm":
                return self._json({"seconds": commands.arm(who, body.get("on") is True)})
            if path == "/api/command":
                code, reply = commands.run(str(body.get("id")), body.get("value"), who)
                if code == 200:
                    _cache["at"] = 0.0
                return self._json(reply, code)
            if path == "/api/schedules":
                temp = body.get("temp")
                return self._json(preheat.add(float(body["run_at"]), None if temp is None else float(temp),
                                              int(body.get("off_after", 30))))
            preheat.cancel(str(body["id"]))
            return self._json({})
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:
            return self._json({"error": "upstream: %s" % html.escape(str(e))}, 502)

    def do_PUT(self):
        self._send(405, "not allowed", "text/plain")

    do_DELETE = do_PATCH = do_PUT


def main():
    if "--new-token" in sys.argv:
        print(new_token())
        return
    if "--set-password" in sys.argv:
        set_password()
        return
    threading.Thread(target=preheat.loop, daemon=True).start()
    threading.Thread(target=telemetry.loop, daemon=True).start()
    srv = ThreadingHTTPServer(BIND, Handler)
    print("listening on %s:%d" % BIND, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
