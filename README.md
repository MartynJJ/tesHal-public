# tesHal

A personal web app for a Tesla, built on the Tesla Fleet API. It reads the car's state, sends a
small set of guarded commands, schedules climate pre-heat, and keeps a local log of charging,
trips, location, Sentry and software events. It is for one owner and one car.

## Safety model

- Read-only by default. Everything that moves, opens, unlocks, starts or updates the car is in an
  allowlist in `commands.py`, and most of those need a press-and-hold plus a short arm window.
- Commands are signed with your own key through `tesla-http-proxy`, bound to localhost.
- Each command is written to a log. Pre-heat schedules run only when you create them in the app.
- The web app needs a token or sign-in. Location is kept in a local database. Trip routes are sent
  only to the signed-in browser, and nothing else leaves the machine.

## Screenshots

The screenshots use synthetic data from a test database, not a real car.

| Overview | History (charts and trips) |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![History](docs/screenshots/history.png) |

## Requirements

- Python 3.10 or newer (standard library only for the app).
- A Tesla developer application and a partner-registered public key. See the Tesla Fleet API docs.
- `tesla-http-proxy` from Tesla's `vehicle-command` project, for signed commands.
- Optional: a tunnel such as Cloudflare Tunnel if you want remote access.

## Setup

1. Copy the repo to `~/tesHal`.
2. Put your Tesla client ID and secret in `~/.config/tesHal/client.env`:

       TESLA_CLIENT_ID=...
       TESLA_CLIENT_SECRET=...

   Keep the file mode at 600. The secret is never printed by these tools.
3. Create your signing key and partner public key as Tesla describes, and place the private key at
   `~/.config/tesHal/private-key.pem`.
4. Sign in: `python3 login.py`, then paste the redirect URL it prints. Tokens are saved to
   `~/.config/tesHal/user-token.json`.
5. Set a sign-in password: `python3 dashboard.py --set-password`. Or create an access token with
   `python3 dashboard.py --new-token`.
6. Copy `systemd/*.service` to `~/.config/systemd/user/` and enable what you need:

       systemctl --user daemon-reload
       systemctl --user enable --now tesHal-dashboard tesHal-proxy

   The tunnel and key-server units are optional. Edit the tunnel unit to name your own tunnel.
7. Open http://127.0.0.1:8124 on the same machine, or through your tunnel.

## Render frames

The car view is a set of WebP images. This repo ships only a single side view. Put your own full
set of render frames in `web/frames/`. The app expects these names:

- `turn00.webp` to `turn71.webp` (72 steps of a full turn, used by the drag control)
- `wings1.webp` to `wings24.webp`, `frunk1.webp` to `frunk16.webp`, `trunk1.webp` to `trunk16.webp`
  (door animations, in order)
- `xray.webp` and `lights.webp` (optional views)

Renders should not show a licence plate. This repo ships one side-view still, `web/frames/side.webp`,
which the app falls back to when a turn frame is missing. Add the full set alongside it if you have one.

## Layout

- `dashboard.py`: web server, auth, API routes.
- `tesla_client.py`: read-only Fleet API client and token refresh.
- `commands.py`: the command allowlist, validation and the arm window.
- `preheat.py`: one-off and scheduled climate runs.
- `telemetry.py`: local log (SQLite) and summaries for the History tab.
- `web/`: the single-page app.
- `systemd/`: user service templates. `%h` is your home directory.

## Notes

This project is not affiliated with Tesla. Check Tesla's current terms and pricing for Fleet API
use. Each read and command counts towards your usage.
