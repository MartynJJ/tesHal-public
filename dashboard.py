#!/usr/bin/env python3
"""The owner's car web app. Stdlib only.

Serves web/ on 127.0.0.1:8124. Put it behind a tunnel or reverse proxy with HTTPS if you need remote access.
Everything needs a session or token, except the sign-in page, icons and manifest.
Location is sent only to the signed-in owner.

  dashboard.py --new-token      writes a new token hash and prints the token once
  dashboard.py --set-password   sets the sign-in password
"""
import base64
import gzip
import hashlib
import hmac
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
_login_lock = threading.Lock()
_session_lock = threading.Lock()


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
    with _login_lock:
        return _password_ok(candidate)


def _password_ok(candidate):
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
    tmp = SESSION_FILE + ".tmp"
    with _session_lock:
        sess = _sessions()
        sess[hashlib.sha256(sid.encode()).hexdigest()] = time.time() + SESSION_DAYS * 86400
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(sess, f)
        os.replace(tmp, SESSION_FILE)
    return sid


def revoke_session(sid):
    tmp = SESSION_FILE + ".tmp"
    with _session_lock:
        sess = _sessions()
        sess.pop(hashlib.sha256(sid.encode()).hexdigest(), None)
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(sess, f)
        os.replace(tmp, SESSION_FILE)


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
    out["data_at"] = int(stamp / 1000) if stamp else None
    return out


_history = {"at": 0.0, "data": None}


def history():
    if _history["data"] is None or time.time() - _history["at"] > 600:
        status, d = t.get("/api/1/dx/charging/history")
        rows = telemetry.bill_rows(d)
        out = {"charging": sorted(rows, key=lambda r: r["date"] or "", reverse=True)[:30]}
        if status != 200:
            out["charging_error"] = "Tesla did not return charging history (%s). Try again later." % status
            return out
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
            # Stamped before the read, so a command sent during it still marks the result old.
            _cache["at"] = time.time()
            try:
                _cache["data"] = build_summary()
            except Exception:
                _cache["at"] = 0.0
                raise
        return _cache["data"]


LOGIN_CSS = """*{box-sizing:border-box}
html{color-scheme:light;-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:#eeeeec;color:#17181a;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;-webkit-font-smoothing:antialiased}
form{background:#fff;border:1px solid #e3e3e0;border-radius:6px;padding:20px;width:min(100vw - 40px,340px)}
h1{margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:600;letter-spacing:-.01em}
label{display:block;font-size:13px;color:#5b5e63}
input,button{font:inherit;width:100%;min-height:44px;border-radius:6px}
input{font-size:16px;padding:0 10px;border:1px solid #85888c;background:#fff;color:inherit;margin:4px 0 16px}
button{border:1px solid #17181a;background:#17181a;color:#fff;cursor:pointer;transition:background-color .15s}
button:hover,button:active{background:#33353a}
p{margin:0 0 16px;font-size:13px;color:#9a5b00}
:focus-visible{outline:2px solid #1f5fa8;outline-offset:2px}
@media (prefers-reduced-motion:reduce){*{transition:none}}"""
LOGIN = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#eeeeec"><title>Sign in</title><link rel="icon" type="image/png" href="/icon-192.png">
<link rel="apple-touch-icon" href="/icon-180.png"><link rel="manifest" href="/manifest.webmanifest">
<style>%s</style></head><body><main><form method="post" action="/login"><h1>Sign in</h1><!--error--><label for="p">Password</label>
<input id="p" type="password" name="password" autocomplete="current-password" autofocus required><button>Sign in</button></form></main></body></html>
""" % LOGIN_CSS
LOGIN_ERROR = '<p role="alert">Wrong password, or too many tries. After five failures, wait 10 minutes.</p>'
CSP = ("default-src 'self'; style-src 'self' 'sha256-%s'; object-src 'none'; base-uri 'none'; form-action 'self'; "
       "frame-ancestors 'none'") % base64.b64encode(hashlib.sha256(LOGIN_CSS.encode()).digest()).decode()
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Strict-Transport-Security": "max-age=31536000",
    "Content-Security-Policy": CSP,
}
UPSTREAM = "Tesla did not answer. Try again in a minute."
VIN = re.compile(r"\b(?=[0-9]*[A-Z])[A-HJ-NPR-Z0-9]{17}\b")
_static = {}


def static_file(name):
    """(bytes, gzipped bytes or None, etag), kept in memory until the file changes."""
    path = os.path.join(WEB, name)
    st = os.stat(path)
    key = (st.st_mtime_ns, st.st_size)
    hit = _static.get(name)
    if hit is None or hit[0] != key:
        with open(path, "rb") as f:
            data = f.read()
        packed = gzip.compress(data, 9, mtime=0) if name.endswith((".js", ".css", ".webmanifest")) else None
        hit = _static[name] = (key, data, packed, '"%s"' % hashlib.sha256(data).hexdigest()[:20])
    return hit[1:]


class Handler(BaseHTTPRequestHandler):
    server_version = "tesHal"
    sys_version = ""
    timeout = 30

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype, cookie=None, location=None, cache="no-store", filename=None, etag=None,
              packed=None):
        data = body.encode() if isinstance(body, str) else body
        text = ctype.startswith("text/") or ctype == "application/json"
        if packed or (text and len(data) > 1024):
            if "gzip" in (self.headers.get("Accept-Encoding") or ""):
                data = packed or gzip.compress(data, 5)
                encoded = True
            else:
                encoded = False
        else:
            encoded = None
        try:
            self.send_response(code)
            if code != 304:
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                if encoded:
                    self.send_header("Content-Encoding", "gzip")
            if encoded is not None:
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Cache-Control", cache)
            if etag:
                self.send_header("ETag", etag)
            if filename:
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % filename)
            for k, v in HEADERS.items():
                self.send_header(k, v)
            if cookie:
                self.send_header("Set-Cookie", cookie)
            if location:
                self.send_header("Location", location)
            self.end_headers()
            if code != 304:
                self.wfile.write(data)
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            if part.strip().startswith(name + "="):
                return part.strip()[len(name) + 1:]
        return None

    def _credentials(self):
        return self._cookie("tesHal"), (self.headers.get("Authorization") or "").replace("Bearer ", "", 1)

    def _body(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            size = 0
        return self.rfile.read(max(0, min(size, 4096)))

    def _upstream(self, e):
        print("request failed: %s: %s" % (type(e).__name__, VIN.sub("[vin]", str(e))), flush=True)
        return self._json({"error": UPSTREAM}, 502)

    def do_GET(self):
        url = urlparse(self.path)
        qs = parse_qs(url.query)
        cookie_tok, bearer = self._credentials()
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
            return self._json({"error": "unauthorised"}, 401)
        try:
            return self._get(url.path, self._who(cookie_tok, bearer), qs.get("v", ["0"])[0])
        except Exception as e:
            return self._upstream(e)

    def _who(self, cookie_tok, bearer):
        return hashlib.sha256((cookie_tok or bearer).encode()).hexdigest()

    def _json(self, obj, code=200):
        text = json.dumps(obj)
        return self._send(code, VIN.sub("[vin]", text) if code >= 400 else text, "application/json")

    def _file(self, name, ctype, cache="private, no-cache"):
        data, packed, etag = static_file(name)
        if self.headers.get("If-None-Match") in (etag, "W/" + etag):
            return self._send(304, b"", ctype, cache=cache, etag=etag)
        return self._send(200, data, ctype, cache=cache, etag=etag, packed=packed)

    def _get(self, path, who, v="0"):
        if path == "/login":
            return self._send(302, "", "text/plain", location="/")
        if path == "/":
            page = static_file("index.html")[0].replace(b"{{frames}}", str(frames_version()).encode())
            return self._send(200, page, "text/html; charset=utf-8")
        if path in STATIC:
            return self._file(path[1:], STATIC[path])
        frame = re.fullmatch(r"/frames/([a-z]+[0-9]*)\.webp", path)
        if frame and os.path.isfile(os.path.join(WEB, "frames", frame[1] + ".webp")):
            cache = "private, max-age=31536000, immutable" if v.strip("0") else "private, no-cache"
            return self._file("frames/" + frame[1] + ".webp", "image/webp", cache)
        if path == "/api/meta":
            return self._json({"frames": frames_version(), "armed": commands.armed_for(who)})
        if path == "/api/summary":
            return self._json(summary_cached())
        if path == "/api/online":
            online = t.vehicles()[0].get("state") == "online"
            if online and (_cache["data"] or {}).get("online_state") != "online":
                _cache["at"] = 0.0
            return self._json({"online": online})
        if path == "/api/schedules":
            return self._json(json.loads(VIN.sub("[vin]", json.dumps(preheat.jobs()))))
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
        cookie_tok, bearer = self._credentials()
        if url.path == "/login":
            form = parse_qs(self._body().decode("utf-8", "replace"))
            if password_ok((form.get("password") or [""])[0]):
                cookie = "tesHal=%s; Path=/; Max-Age=%d; HttpOnly; Secure; SameSite=Strict" % (
                    new_session(), SESSION_DAYS * 86400)
                return self._send(302, "", "text/plain", cookie=cookie, location="/")
            return self._send(401, LOGIN.replace("<!--error-->", LOGIN_ERROR, 1), "text/html; charset=utf-8")
        if url.path == "/api/logout":
            if self.headers.get("X-tesHal") != "1":
                return self._json({"error": "missing header"}, 403)
            if cookie_tok and session_ok(cookie_tok):
                revoke_session(cookie_tok)
            return self._send(200, json.dumps({"ok": True}), "application/json",
                              cookie="tesHal=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict")
        if url.path not in ("/api/wake", "/api/schedules", "/api/schedules/cancel", "/api/command", "/api/arm"):
            return self._send(405, "not allowed", "text/plain")
        if not (session_ok(cookie_tok) or token_ok(cookie_tok) or token_ok(bearer)):
            return self._json({"error": "unauthorised"}, 401)
        if self.headers.get("X-tesHal") != "1":
            return self._json({"error": "missing header"}, 403)
        if url.path != "/api/wake":
            return self._action(url.path, self._who(cookie_tok, bearer))
        try:
            with _lock:
                code, body = wake_car()
        except Exception as e:
            return self._upstream(e)
        return self._json(body, code)

    def _action(self, path, who):
        try:
            body = json.loads(self._body() or b"{}")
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
        except (KeyError, TypeError, AttributeError, json.JSONDecodeError):
            return self._json({"error": "That value is missing or not valid."}, 400)
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:
            return self._upstream(e)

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
