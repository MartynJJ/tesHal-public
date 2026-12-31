#!/usr/bin/env python3
"""Owner login for the Tesla Fleet API. Prints a sign-in URL, then takes the redirect URL pasted back.

Tokens go to ~/.config/tesHal/user-token.json (mode 600). Nothing secret is printed.
"""
import json
import os
import secrets
import sys
import urllib.parse
import urllib.request

CFG = os.path.expanduser("~/.config/tesHal")
REDIRECT = "http://localhost:8080/callback"
AUDIENCE = "https://fleet-api.prd.na.vn.cloud.tesla.com"
SCOPES = "openid offline_access user_data vehicle_device_data vehicle_location vehicle_cmds vehicle_charging_cmds vehicle_specs"
TOKEN_URL = "https://auth.tesla.com/oauth2/v3/token"
AUTH_URL = "https://auth.tesla.com/oauth2/v3/authorize"


def load_env(path):
    env = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line and "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                env[k] = v
    return env


def main():
    env = load_env(os.path.join(CFG, "client.env"))
    state = secrets.token_urlsafe(24)
    url = AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": env["TESLA_CLIENT_ID"],
        "redirect_uri": REDIRECT,
        "response_type": "code",
        "scope": SCOPES,
        "state": state,
    })
    print("Open this URL in a browser and sign in with your Tesla account:\n")
    print(url + "\n")
    print("The browser will then try to load http://localhost:8080/callback and show an error page.")
    print("That is expected. Copy the full address from the browser bar and paste it here.\n")
    pasted = input("Redirect URL: ").strip()
    q = urllib.parse.parse_qs(urllib.parse.urlparse(pasted).query)
    if q.get("state", [""])[0] != state:
        sys.exit("state mismatch: start again")
    if "code" not in q:
        sys.exit("no code in the pasted URL: " + ("error=" + q["error"][0] if "error" in q else "start again"))
    body = urllib.parse.urlencode({
        "grant_type": "authorization_code",
        "client_id": env["TESLA_CLIENT_ID"],
        "client_secret": env["TESLA_CLIENT_SECRET"],
        "code": q["code"][0],
        "redirect_uri": REDIRECT,
        "audience": AUDIENCE,
    }).encode()
    req = urllib.request.Request(TOKEN_URL, data=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=30) as r:
        tok = json.load(r)
    if "access_token" not in tok:
        sys.exit("token exchange failed: " + str(tok.get("error", "unknown")))
    path = os.path.join(CFG, "user-token.json")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(tok, f)
    print("saved", path, "| expires_in", tok.get("expires_in"), "| refresh token:", "yes" if "refresh_token" in tok else "no")


if __name__ == "__main__":
    main()
