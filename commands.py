"""The commands the web app may send, each with a validator for its value.

GUARDED commands can move or open something, or let the car be driven. They need an armed
session (the owner has confirmed there is room), which lasts five minutes.
"""
import json
import os
import threading
import time

import preheat
import tesla_client as t

LOG = os.path.join(t.CFG, "commands.log")
ARM_SECONDS = 300
_armed = {}
_lock = threading.Lock()


def _bool(v):
    if not isinstance(v, bool):
        raise ValueError("expected on or off")
    return v


def _range(v, lo, hi):
    v = float(v)
    if not lo <= v <= hi:
        raise ValueError("value must be %s to %s" % (lo, hi))
    return v


def _fixed(name, body=None):
    return lambda v: (name, dict(body or {}))


def _onoff(yes, no):
    return lambda v: (yes if _bool(v) else no, {})


def _seat(index):
    return lambda v: ("remote_seat_heater_request", {"seat_position": index, "level": int(_range(v, 0, 3))})


def _temp(v):
    c = round(_range(v, 15, 28) * 2) / 2
    return "set_temps", {"driver_temp": c, "passenger_temp": c}


def _share(v):
    text = str(v).strip()
    if not 3 <= len(text) <= 200:
        raise ValueError("enter a destination")
    return "share", {"type": "share_ext_content_raw", "locale": "en-US", "timestamp_ms": str(int(time.time() * 1000)),
                     "value": {"android.intent.extra.TEXT": text}}


COMMANDS = {
    "climate": _onoff("auto_conditioning_start", "auto_conditioning_stop"),
    "temp": _temp,
    "seat_fl": _seat(0), "seat_fr": _seat(1), "seat_rl": _seat(2), "seat_rr": _seat(5),
    "wheel_heat": lambda v: ("remote_steering_wheel_heater_request", {"on": _bool(v)}),
    "defrost": lambda v: ("set_preconditioning_max", {"on": _bool(v), "manual_override": False}),
    "keeper": lambda v: ("set_climate_keeper_mode", {"climate_keeper_mode": int(_range(v, 0, 3))}),
    "bioweapon": lambda v: ("set_bioweapon_mode", {"on": _bool(v), "manual_override": False}),
    "overheat": lambda v: ("set_cabin_overheat_protection", {"on": _bool(v), "fan_only": False}),
    "charge": _onoff("charge_start", "charge_stop"),
    "charge_limit": lambda v: ("set_charge_limit", {"percent": int(_range(v, 50, 100))}),
    "charge_amps": lambda v: ("set_charging_amps", {"charging_amps": int(_range(v, 1, 80))}),
    "lock": _fixed("door_lock"),
    "sentry": lambda v: ("set_sentry_mode", {"on": _bool(v)}),
    "honk": _fixed("honk_horn"),
    "flash": _fixed("flash_lights"),
    "boombox": _fixed("remote_boombox"),
    "media_toggle": _fixed("media_toggle_playback"),
    "media_next": _fixed("media_next_track"),
    "media_prev": _fixed("media_prev_track"),
    "volume_down": _fixed("media_volume_down"),
    "volume_up": _fixed("media_volume_up"),
    "share": _share,
    "unlock": _fixed("door_unlock"),
    "frunk": _fixed("actuate_trunk", {"which_trunk": "front"}),
    "trunk": _fixed("actuate_trunk", {"which_trunk": "rear"}),
    "windows_vent": _fixed("window_control", {"command": "vent", "lat": 0, "lon": 0}),
    "windows_close": _fixed("window_control", {"command": "close", "lat": 0, "lon": 0}),
    "port_open": _fixed("charge_port_door_open"),
    "port_close": _fixed("charge_port_door_close"),
    "remote_start": _fixed("remote_start_drive"),
}
GUARDED = {"unlock", "frunk", "trunk", "windows_vent", "windows_close", "port_open", "port_close", "remote_start"}


def arm(who, on=True):
    with _lock:
        if on:
            _armed[who] = time.time() + ARM_SECONDS
        else:
            _armed.pop(who, None)
    return armed_for(who)


def armed_for(who):
    return max(0, int(_armed.get(who, 0) - time.time()))


def _log(cid, ok, why):
    fd = os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, "a") as f:
        f.write(json.dumps([int(time.time()), cid, ok, why[:200]]) + "\n")


def run(cid, value, who):
    """Returns (http status, reply)."""
    if cid not in COMMANDS:
        return 400, {"error": "unknown command"}
    if cid in GUARDED and not armed_for(who):
        return 403, {"error": "locked: confirm there is room first"}
    name, body = COMMANDS[cid](value)
    v = t.vehicles()[0]
    if v.get("state") != "online":
        return 409, {"error": "car is asleep", "asleep": True}
    ok, why = preheat.post(v["vin"], name, body)
    _log(cid, ok, why)
    return (200, {"ok": True}) if ok else (502, {"error": why or "the car refused"})
