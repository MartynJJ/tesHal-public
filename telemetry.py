"""Local log of the car's state, charge sessions, trips, events and Tesla charging bills.

Reads only: the vehicle list, vehicle_data while the car is awake, vehicle_data_cached, and charging history.
Never wakes the car and sends no commands. Location is stored locally (owner approved, 2026-12-31).
"""
import csv
import io
import json
import os
import sqlite3
import statistics
import sys
import threading
import time
from datetime import datetime

import tesla_client as t

DB = os.path.join(t.CFG, "telemetry.db")
MOVING = ("D", "R")
CHARGING = "Charging"
GAP_CLOSE = 3 * 3600
PARK_GRACE = 600
INTERVAL = {"moving": 120, "charging": 1800, "idle": 1800}
TABLES = ("samples", "charge_sessions", "trips", "events", "bills")
SAMPLE_COLS = ("source", "odometer", "speed", "shift_state", "battery_level", "usable_battery_level",
               "battery_range", "ideal_battery_range", "charge_limit_soc", "charging_state", "charger_power",
               "charger_voltage", "charger_actual_current", "charge_rate", "charge_energy_added",
               "charge_miles_added_rated", "fast_charger_present", "fast_charger_type", "conn_charge_cable",
               "outside_temp", "inside_temp", "is_climate_on", "is_preconditioning", "locked", "is_user_present",
               "sentry_mode", "tpms_fl", "tpms_fr", "tpms_rl", "tpms_rr", "car_version",
               "latitude", "longitude", "sw_status", "sw_version", "sw_install_perc")
CHARGE_COLS = ("start_ts", "end_ts", "closed", "end_reason", "start_soc", "end_soc", "odometer",
               "energy_added_kwh", "miles_added_rated", "max_power_kw", "fast", "samples", "latitude", "longitude")
TRIP_COLS = ("start_ts", "end_ts", "closed", "start_odometer", "end_odometer", "start_soc", "end_soc",
             "start_range", "end_range", "max_speed", "samples")
_lock = threading.Lock()
_schema_ready = set()
_summary = {"key": None, "data": None}
_st = {"online": False, "live_at": 0.0, "charging": False, "moving": False}


def _connect():
    new = not os.path.exists(DB)
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    if new:
        os.chmod(DB, 0o600)
    elif DB in _schema_ready:
        return con
    con.executescript(
        "create table if not exists samples (id integer primary key, ts integer not null);"
        "create table if not exists charge_sessions (id integer primary key, start_ts integer not null);"
        "create table if not exists trips (id integer primary key, start_ts integer not null);"
        "create table if not exists events (id integer primary key, ts integer not null, kind text not null, "
        "detail text);"
        "create table if not exists bills (id text primary key, start_ts integer, end_ts integer, cost real, "
        "currency text, kwh real, site_ref text);"
        "create index if not exists samples_ts on samples(ts);"
        "create index if not exists events_ts on events(ts);")
    _add_missing(con, "samples", SAMPLE_COLS)
    _add_missing(con, "charge_sessions", CHARGE_COLS)
    _add_missing(con, "trips", TRIP_COLS)
    _schema_ready.add(DB)
    return con


def _add_missing(con, table, cols):
    have = {r[1] for r in con.execute("pragma table_info(%s)" % table)}
    for c in cols:
        if c not in have:
            default = " default 0" if c in ("closed", "samples", "fast") else ""
            con.execute("alter table %s add column %s%s" % (table, c, default))


def _flag(v):
    return None if v is None else int(bool(v))


def _row(r, source):
    c = r.get("charge_state") or {}
    cl = r.get("climate_state") or {}
    d = r.get("drive_state") or {}
    vs = r.get("vehicle_state") or {}
    sw = vs.get("software_update") or {}
    return {
        "source": source,
        "odometer": vs.get("odometer"),
        "speed": d.get("speed"),
        "shift_state": d.get("shift_state"),
        "battery_level": c.get("battery_level"),
        "usable_battery_level": c.get("usable_battery_level"),
        "battery_range": c.get("battery_range"),
        "ideal_battery_range": c.get("ideal_battery_range"),
        "charge_limit_soc": c.get("charge_limit_soc"),
        "charging_state": c.get("charging_state"),
        "charger_power": c.get("charger_power"),
        "charger_voltage": c.get("charger_voltage"),
        "charger_actual_current": c.get("charger_actual_current"),
        "charge_rate": c.get("charge_rate"),
        "charge_energy_added": c.get("charge_energy_added"),
        "charge_miles_added_rated": c.get("charge_miles_added_rated"),
        "fast_charger_present": _flag(c.get("fast_charger_present")),
        "fast_charger_type": c.get("fast_charger_type"),
        "conn_charge_cable": c.get("conn_charge_cable"),
        "outside_temp": cl.get("outside_temp"),
        "inside_temp": cl.get("inside_temp"),
        "is_climate_on": _flag(cl.get("is_climate_on")),
        "is_preconditioning": _flag(cl.get("is_preconditioning")),
        "locked": _flag(vs.get("locked")),
        "is_user_present": _flag(vs.get("is_user_present")),
        "sentry_mode": _flag(vs.get("sentry_mode")),
        "tpms_fl": vs.get("tpms_pressure_fl"),
        "tpms_fr": vs.get("tpms_pressure_fr"),
        "tpms_rl": vs.get("tpms_pressure_rl"),
        "tpms_rr": vs.get("tpms_pressure_rr"),
        "car_version": vs.get("car_version"),
        "latitude": d.get("latitude"),
        "longitude": d.get("longitude"),
        "sw_status": sw.get("status"),
        "sw_version": sw.get("version"),
        "sw_install_perc": sw.get("install_perc"),
    }


def _event(con, ts, kind, detail=""):
    con.execute("insert into events (ts, kind, detail) values (?, ?, ?)", (ts, kind, detail))


def _events(con, ts, prev, s):
    if prev is None:
        return
    if prev["sentry_mode"] is not None and s["sentry_mode"] is not None and prev["sentry_mode"] != s["sentry_mode"]:
        _event(con, ts, "sentry_on" if s["sentry_mode"] else "sentry_off")
    if prev["sentry_mode"] and s["sentry_mode"] and prev["source"] == "cached" and s["source"] == "live":
        _event(con, ts, "sentry_wake", "car came back online while Sentry was on")
    if s["sw_status"] and prev["sw_status"] != s["sw_status"]:
        _event(con, ts, "update_status", "%s -> %s" % (prev["sw_status"] or "none", s["sw_status"]))
    if s["sw_version"] and prev["sw_version"] != s["sw_version"]:
        _event(con, ts, "update_version", "%s -> %s" % (prev["sw_version"] or "none", s["sw_version"]))
    if s["car_version"] and prev["car_version"] and prev["car_version"] != s["car_version"]:
        _event(con, ts, "car_version", "%s -> %s" % (prev["car_version"], s["car_version"]))


def _charge(con, ts, s):
    open_ = con.execute("select id from charge_sessions where closed=0 order by id desc limit 1").fetchone()
    state = s["charging_state"]
    fast = _flag(s["fast_charger_present"])
    if state == CHARGING and open_ is None:
        con.execute("insert into charge_sessions (start_ts, end_ts, start_soc, end_soc, odometer, fast, samples, "
                    "latitude, longitude) values (?, ?, ?, ?, ?, 0, 0, ?, ?)",
                    (ts, ts, s["battery_level"], s["battery_level"], s["odometer"], s["latitude"], s["longitude"]))
        open_ = con.execute("select last_insert_rowid() as id").fetchone()
    if open_ is None or state is None:
        return
    con.execute("update charge_sessions set end_ts=?, end_soc=coalesce(?, end_soc), "
                "energy_added_kwh=max(coalesce(energy_added_kwh, 0), coalesce(?, 0)), "
                "miles_added_rated=max(coalesce(miles_added_rated, 0), coalesce(?, 0)), "
                "max_power_kw=max(coalesce(max_power_kw, 0), coalesce(?, 0)), "
                "fast=max(coalesce(fast, 0), coalesce(?, 0)), samples=samples+1 where id=?",
                (ts, s["battery_level"], s["charge_energy_added"], s["charge_miles_added_rated"],
                 s["charger_power"], fast, open_["id"]))
    if state != CHARGING:
        con.execute("update charge_sessions set closed=1, end_reason=? where id=?", (state, open_["id"]))


def _trip(con, ts, s):
    moving = s["shift_state"] in MOVING
    open_ = con.execute("select id from trips where closed=0 order by id desc limit 1").fetchone()
    if moving:
        if open_ is None:
            con.execute("insert into trips (start_ts, end_ts, start_odometer, end_odometer, start_soc, end_soc, "
                        "start_range, end_range, max_speed, samples) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
                        (ts, ts, s["odometer"], s["odometer"], s["battery_level"], s["battery_level"],
                         s["battery_range"], s["battery_range"], s["speed"]))
            open_ = con.execute("select last_insert_rowid() as id").fetchone()
        con.execute("update trips set end_ts=?, end_odometer=coalesce(?, end_odometer), "
                    "end_soc=coalesce(?, end_soc), end_range=coalesce(?, end_range), "
                    "max_speed=max(coalesce(max_speed, 0), coalesce(?, 0)), samples=samples+1 where id=?",
                    (ts, s["odometer"], s["battery_level"], s["battery_range"], s["speed"], open_["id"]))
    elif open_ is not None:
        # The first parked reading holds the real finish, unless it came much later.
        con.execute("update trips set end_ts=?, end_odometer=coalesce(?, end_odometer), "
                    "end_soc=coalesce(?, end_soc), end_range=coalesce(?, end_range), samples=samples+1 "
                    "where id=? and end_ts >= ?",
                    (ts, s["odometer"], s["battery_level"], s["battery_range"], open_["id"], ts - PARK_GRACE))
        con.execute("update trips set closed=1 where id=?", (open_["id"],))


def _close_stale(con, ts):
    con.execute("update charge_sessions set closed=1, end_reason=coalesce(end_reason, 'no data') "
                "where closed=0 and end_ts < ?", (ts - GAP_CLOSE,))
    con.execute("update trips set closed=1 where closed=0 and end_ts < ?", (ts - GAP_CLOSE,))


def record(r, source, now=None):
    ts = int(now or time.time())
    s = _row(r, source)
    cols = ("ts",) + SAMPLE_COLS
    with _lock:
        con = _connect()
        try:
            prev = con.execute("select * from samples order by id desc limit 1").fetchone()
            con.execute("insert into samples (%s) values (%s)" % (", ".join(cols), ", ".join("?" * len(cols))),
                        (ts,) + tuple(s[c] for c in SAMPLE_COLS))
            _events(con, ts, prev, s)
            _close_stale(con, ts)
            _charge(con, ts, s)
            if source == "live":
                _trip(con, ts, s)
            con.commit()
        finally:
            con.close()
    return s


def _cached(vehicle_id):
    status, d = t.get("/api/1/vehicles/%s/vehicle_data_cached" % vehicle_id)
    r = (d or {}).get("response") if status == 200 else None
    if isinstance(r, str):
        r = json.loads(r)
    return r


def tick(now=None):
    now = now or time.time()
    v = t.vehicles()[0]
    if v.get("state") != "online":
        if _st["online"]:
            r = _cached(v["id"])
            if r:
                record(r, "cached", now)
        _st["online"] = False
        return
    first = not _st["online"]
    _st["online"] = True
    mode = "charging" if _st["charging"] else "moving" if _st["moving"] else "idle"
    if not first and now - _st["live_at"] < INTERVAL[mode]:
        return
    _st["live_at"] = now
    status, r = t.vehicle_data(v["id"])
    if status != 200 or not r:
        return
    if isinstance(r, str):
        r = json.loads(r)
    s = record(r, "live", now)
    _st["charging"] = s["charging_state"] == CHARGING
    _st["moving"] = s["shift_state"] in MOVING


def bill_rows(payload):
    """Paid charging sessions. Site names are left out of the app."""
    rows = []
    for c in (payload or {}).get("data") or []:
        fees = c.get("fees") or []
        rows.append({
            "id": c.get("sessionId") or c.get("chargeStartDateTime"),
            "date": c.get("chargeStartDateTime"),
            "end": c.get("chargeStopDateTime"),
            "cost": sum(f.get("totalDue") or 0 for f in fees) if fees else None,
            "currency": next((f.get("currencyCode") for f in fees if f.get("currencyCode")), ""),
            "kwh": sum(f.get("usageBase") or 0 for f in fees
                       if f.get("feeType") == "CHARGING" and str(f.get("uom")).lower() == "kwh"),
        })
    return rows


def _epoch(s):
    if not s:
        return None
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def fetch_bills():
    status, d = t.get("/api/1/dx/charging/history")
    if status != 200:
        raise RuntimeError("charging history HTTP %s" % status)
    rows = bill_rows(d)
    with _lock:
        con = _connect()
        try:
            for b in rows:
                con.execute("insert into bills (id, start_ts, end_ts, cost, currency, kwh) "
                            "values (?, ?, ?, ?, ?, ?) on conflict(id) do update set end_ts=excluded.end_ts, "
                            "cost=excluded.cost, currency=excluded.currency, kwh=excluded.kwh",
                            (str(b["id"]), _epoch(b["date"]), _epoch(b["end"]), b["cost"], b["currency"], b["kwh"]))
            con.commit()
        finally:
            con.close()
    return len(rows)


def loop():
    last_bills = 0.0
    while True:
        try:
            tick()
        except Exception as e:
            print("telemetry:", e, flush=True)
        if time.time() - last_bills > 6 * 3600:
            try:
                fetch_bills()
            except Exception as e:
                print("telemetry bills:", e, flush=True)
            last_bills = time.time()
        time.sleep(60)


def export_csv(table):
    if table not in TABLES:
        raise ValueError("unknown table")
    with _lock:
        con = _connect()
        try:
            cur = con.execute("select * from %s order by rowid" % table)
            buf = io.StringIO()
            w = csv.writer(buf)
            w.writerow([c[0] for c in cur.description])
            w.writerows(tuple(r) for r in cur)
        finally:
            con.close()
    return buf.getvalue()


def _pack_kwh(sessions):
    """Median kWh per full 100% from sessions that gained at least 15 points (wall energy, so a slight over-estimate)."""
    ratios = [s["energy_added_kwh"] / (s["end_soc"] - s["start_soc"]) * 100 for s in sessions
              if s["closed"] and s["energy_added_kwh"] and s["start_soc"] is not None and s["end_soc"] is not None
              and s["end_soc"] - s["start_soc"] >= 15]
    return round(statistics.median(ratios), 1) if ratios else None


def _sentry_periods(events):
    out, on = [], None
    for e in events:
        if e["kind"] == "sentry_on" and on is None:
            on = e["ts"]
        elif e["kind"] == "sentry_off" and on is not None:
            out.append({"start_ts": on, "end_ts": e["ts"]})
            on = None
    if on is not None:
        out.append({"start_ts": on, "end_ts": None})
    return out[::-1][:100]


def summary():
    with _lock:
        con = _connect()
        try:
            st = os.stat(DB)
            version = (DB, st.st_mtime_ns, st.st_size)
            if _summary["key"] == version:
                return _summary["data"]

            def rows(q):
                return [dict(r) for r in con.execute(q).fetchall()]
            sessions = rows("select * from charge_sessions order by start_ts desc limit 200")
            trips = rows("select * from trips order by start_ts desc limit 200")
            bills = rows("select * from bills order by start_ts desc limit 500")
            events = rows("select * from events order by ts desc limit 300")
            all_sessions = rows("select * from charge_sessions")
            all_trips = rows("select * from trips where closed=1")
            first = con.execute("select min(ts) as t, count(*) as n from samples").fetchone()
            last_sw = con.execute("select sw_status, sw_version, sw_install_perc, car_version from samples "
                                  "where sw_status is not null order by id desc limit 1").fetchone()
            billed = con.execute("select sum(kwh) as kwh, sum(cost) as cost, "
                                 "group_concat(distinct nullif(currency, '')) as currency from bills").fetchone()
        finally:
            con.close()
    pack = _pack_kwh(all_sessions)
    for s in sessions:
        s["miles_per_kwh"] = round(s["miles_added_rated"] / s["energy_added_kwh"], 2) \
            if s["energy_added_kwh"] and s["miles_added_rated"] else None
    for tr in trips:
        miles = (tr["end_odometer"] or 0) - (tr["start_odometer"] or 0)
        tr["miles"] = round(miles, 1) if tr["end_odometer"] and tr["start_odometer"] else None
        soc = (tr["start_soc"] or 0) - (tr["end_soc"] or 0)
        if pack and tr["miles"] and tr["miles"] >= 0.5 and soc >= 2:
            tr["kwh_used"] = round(soc / 100 * pack, 2)
            tr["kwh_per_100mi"] = round(tr["kwh_used"] / tr["miles"] * 100, 1)
        else:
            tr["kwh_used"] = tr["kwh_per_100mi"] = None
    places = {}
    for s in all_sessions:
        if s["latitude"] is None or s["longitude"] is None:
            continue
        key = (round(s["latitude"], 3), round(s["longitude"], 3))
        p = places.setdefault(key, {"lat": key[0], "lon": key[1], "sessions": 0, "kwh": 0.0, "last_ts": 0})
        p["sessions"] += 1
        p["kwh"] += s["energy_added_kwh"] or 0
        p["last_ts"] = max(p["last_ts"], s["start_ts"])
    ev = [dict(e) for e in events]
    data = {
        "since": first["t"], "samples": first["n"],
        "totals": {
            "charge_sessions": len(all_sessions), "charged_kwh": sum(s["energy_added_kwh"] or 0 for s in all_sessions),
            "trips": len(all_trips), "miles_driven": sum((tr["end_odometer"] or 0) - (tr["start_odometer"] or 0)
                                                         for tr in all_trips if tr["end_odometer"] and tr["start_odometer"]),
            "billed_kwh": billed["kwh"], "billed_cost": billed["cost"],
            "billed_currency": billed["currency"], "pack_kwh_estimate": round(pack, 1) if pack else None,
        },
        "software": dict(last_sw) if last_sw else None,
        "sentry_periods": _sentry_periods(reversed(ev)),
        "events": ev[:100],
        "places": sorted(places.values(), key=lambda p: -p["sessions"]),
        "charge_sessions": sessions, "trips": trips, "bills": bills,
    }
    _summary.update(key=version, data=data)
    return data


def trip_route(trip_id):
    with _lock:
        con = _connect()
        try:
            tr = con.execute("select * from trips where id=?", (trip_id,)).fetchone()
            if tr is None:
                return None
            end = tr["end_ts"] or tr["start_ts"]
            pts = con.execute("select ts, latitude, longitude, speed, battery_level from samples "
                              "where ts between ? and ? and latitude is not null and longitude is not null "
                              "order by ts", (tr["start_ts"], end)).fetchall()
        finally:
            con.close()
    return {"trip": dict(tr), "points": [dict(p) for p in pts]}


def series(days=14, bucket=1800):
    """Battery level, one reading per bucket so the chart stays light however often the car is read."""
    cutoff = int(time.time()) - days * 86400
    with _lock:
        con = _connect()
        try:
            pts = con.execute("select max(ts) as ts, battery_level from samples where ts > ? and battery_level is not null "
                              "group by ts / ? order by ts", (cutoff, bucket)).fetchall()
        finally:
            con.close()
    return [dict(p) for p in pts]


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "export":
        sys.stdout.write(export_csv(sys.argv[2]))
    elif len(sys.argv) == 2 and sys.argv[1] == "bills":
        print(fetch_bills(), "bills stored")
    else:
        sys.exit("usage: telemetry.py export {%s} | bills" % ",".join(TABLES))
