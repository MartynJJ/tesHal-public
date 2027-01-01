"""One-off climate schedules. The scheduler only sends climate start/stop and temperature.

A schedule the owner creates on the dashboard is their go-ahead for that one run.
"""
import json
import os
import secrets
import ssl
import threading
import time
import urllib.error
import urllib.request

import tesla_client as t

FILE = os.path.join(t.CFG, "schedules.json")
PROXY = "https://localhost:4443"
CERT = os.path.join(t.CFG, "proxy", "tls-cert.pem")
ALLOWED = ("auto_conditioning_start", "auto_conditioning_stop", "set_temps")
LATE_LIMIT = 30 * 60
_lock = threading.Lock()


def _load():
    if not os.path.exists(FILE):
        return []
    with open(FILE) as f:
        return json.load(f)


def _save(jobs):
    tmp = FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(jobs[-40:], f)
    os.replace(tmp, FILE)


def jobs():
    with _lock:
        return _load()


def add(run_at, temp, off_after):
    now = time.time()
    if not now + 30 <= run_at <= now + 7 * 86400:
        raise ValueError("pick a time between now and 7 days ahead")
    if temp is not None and not 15 <= temp <= 28:
        raise ValueError("temperature must be 15 to 28 C")
    if not 0 <= off_after <= 120:
        raise ValueError("auto-off must be 0 to 120 minutes")
    job = {"id": secrets.token_hex(4), "run_at": run_at, "temp": temp, "off_after": off_after,
           "status": "pending", "created": now, "log": []}
    with _lock:
        all_jobs = _load()
        if sum(j["status"] == "pending" for j in all_jobs) >= 5:
            raise ValueError("five schedules are already pending")
        _save(all_jobs + [job])
    return job


def _update(job_id, status=None, note=None, **extra):
    with _lock:
        all_jobs = _load()
        for j in all_jobs:
            if j["id"] == job_id:
                if status:
                    j["status"] = status
                if note:
                    j["log"].append([int(time.time()), note])
                j.update(extra)
        _save(all_jobs)


def cancel(job_id):
    with _lock:
        all_jobs = _load()
        for j in all_jobs:
            if j["id"] == job_id and j["status"] in ("pending", "on"):
                j["status"] = "cancelled"
                j["log"].append([int(time.time()), "cancelled by owner"])
        _save(all_jobs)


def command(vin, name, body=None):
    """A command the scheduler may send without anyone watching. Returns (ok, reason)."""
    if name not in ALLOWED:
        raise ValueError("command not allowed: " + name)
    return post(vin, name, body)


def post(vin, name, body=None):
    """Send one command through the local signing proxy. Callers decide what is permitted."""
    req = urllib.request.Request(
        "%s/api/1/vehicles/%s/command/%s" % (PROXY, vin, name), data=json.dumps(body or {}).encode(), method="POST",
        headers={"Authorization": "Bearer " + t.access_token(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60, context=ssl.create_default_context(cafile=CERT)) as r:
            res = json.load(r).get("response") or {}
            return bool(res.get("result")), res.get("reason") or ""
    except urllib.error.HTTPError as e:
        return False, "HTTP %s %s" % (e.code, e.read()[:200].decode("utf-8", "replace"))
    except OSError as e:
        return False, str(e)


def wake_and_wait(vehicle, limit=300):
    end = time.time() + limit
    last_wake = 0.0
    while time.time() < end:
        if time.time() - last_wake > 60:
            t.wake_up(vehicle["id"])
            last_wake = time.time()
        time.sleep(10)
        if t.vehicles()[0].get("state") == "online":
            return True
    return False


def start_climate(temp):
    """Wake, set temperature, start climate. Returns (ok, list of notes)."""
    notes = []
    v = t.vehicles()[0]
    if v.get("state") != "online":
        if not wake_and_wait(v):
            return False, ["car did not wake within 5 minutes"]
        notes.append("car woke")
    if temp is not None:
        ok, why = command(v["vin"], "set_temps", {"driver_temp": temp, "passenger_temp": temp})
        notes.append("temperature %g C (%d F): %s" % (temp, round(temp * 9 / 5 + 32), "ok" if ok else why))
    for attempt in (1, 2, 3):
        ok, why = command(v["vin"], "auto_conditioning_start")
        notes.append("climate start (try %d): %s" % (attempt, "ok" if ok else why))
        if ok:
            return True, notes
        time.sleep(30)
    return False, notes


def stop_climate():
    return command(t.vehicles()[0]["vin"], "auto_conditioning_stop")


def _claim(job_id):
    """Mark a pending job running. False if it was cancelled since the list was read."""
    with _lock:
        all_jobs = _load()
        for j in all_jobs:
            if j["id"] == job_id and j["status"] == "pending":
                j["status"] = "running"
                j["log"].append([int(time.time()), "started"])
                _save(all_jobs)
                return True
    return False


def _still(job_id, status):
    return any(j["id"] == job_id and j["status"] == status for j in jobs())


def _run(job):
    if not _claim(job["id"]):
        return
    ok, notes = start_climate(job["temp"])
    for n in notes:
        _update(job["id"], note=n)
    if ok:
        off_at = time.time() + job["off_after"] * 60 if job["off_after"] else None
        _update(job["id"], status="on" if off_at else "done", off_at=off_at)
    else:
        _update(job["id"], status="failed")


def _auto_off(job):
    v = t.vehicles()[0]
    if v.get("state") != "online":
        return _update(job["id"], status="done", note="car already asleep, nothing to stop")
    status, data = t.vehicle_data(v["id"])
    if status != 200 or not data:
        return _update(job["id"], status="done", note="could not read the car, climate left as it is")
    if (data.get("vehicle_state") or {}).get("is_user_present") or (data.get("drive_state") or {}).get("shift_state") not in (None, "P"):
        return _update(job["id"], status="done", note="someone is in the car, climate left on")
    ok, why = stop_climate()
    _update(job["id"], status="done", note="climate auto-off: " + ("ok" if ok else why))


def tick():
    now = time.time()
    for job in jobs():
        try:
            if job["status"] == "pending" and job["run_at"] <= now and _still(job["id"], "pending"):
                if now - job["run_at"] > LATE_LIMIT:
                    _update(job["id"], status="missed", note="server was down at the scheduled time")
                else:
                    _run(job)
            elif job["status"] == "on" and job.get("off_at") and job["off_at"] <= now and _still(job["id"], "on"):
                _auto_off(job)
        except Exception as e:  # one bad job must not stop the scheduler
            _update(job["id"], status="failed", note="error: %s" % e)


def loop():
    with _lock:
        all_jobs = _load()
        for j in all_jobs:
            if j["status"] == "running":
                j["status"] = "failed"
                j["log"].append([int(time.time()), "server restarted during the run"])
        _save(all_jobs)
    while True:
        try:
            tick()
        except Exception as e:
            print("scheduler:", e, flush=True)
        time.sleep(15)
