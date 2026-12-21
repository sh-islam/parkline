# Parkline

Play one shared RollerCoaster Tycoon 2 park with friends, from a browser or a phone, with nothing to install.
The real game ([OpenRCT2](https://openrct2.io)) runs on a server you control and each player gets a live view of it.

- **Invitation only.** The host hands out one-time invitation links and each friend chooses a password.
- **Desktop and phone.** The view sizes itself to the screen, has touch controls, and can be added to a phone's home screen.
- **Offline copies.** A member can take a copy of the park, play it in the browser without a connection, and publish it back later.
- **Your own server.** The lobby is a static site that reads one small file to find the park server.

You need your own copy of RollerCoaster Tycoon 2. Its files stay on your server and are not part of this repository.

This is an early version. One known gap: an offline copy can only be published while nobody is in the shared park.

## How it fits together

```
browser ── HTTPS ──▶ lobby     static files, on GitHub Pages or any web host
   │
   └── HTTPS and WebSocket ──▶ gateway     sign-in, invitations, offline copies
                                  │
                                  └──▶ seats     one running game per player, all joined to the same park
```

| Folder | What it holds |
|---|---|
| `web/` | The lobby and the player's view of the game. Vite builds it into static files. |
| `server/` | The gateway: accounts, sessions, and the link between a browser and its seat. Python, aiohttp, SQLite. |
| `runtime/` | A seat: OpenRCT2 on a private display that is streamed to one player. |
| `deploy/` | Scripts that set up a server and fetch the browser engine. |

## Set up the park server

You need a 64-bit Intel or AMD machine with Docker and Python 3. Linux and Docker Desktop on Windows both work.
While a player is moving around the park their seat uses roughly two to three CPU cores.

1. Describe your setup. This writes `compose.json` for this machine.

   ```
   python deploy/configure.py \
     --game "/path/to/RollerCoaster Tycoon 2" \
     --park "/path/to/My Park.park" \
     --name "My Park" \
     --origin https://you.github.io
   ```

   `--origin` is where your friends will open the lobby: scheme and host only, no path. Repeat it to allow more than one.
   `--guests` is how many friends can be in the park at once besides the host (2 unless you say otherwise).

2. Optional, for offline copies: pack the graphics from your own game. `--engine-data` is the `data` folder of an OpenRCT2 install.

   ```
   python deploy/offline_pack.py \
     --game "/path/to/RollerCoaster Tycoon 2" \
     --engine-data "/path/to/OpenRCT2/data" \
     --out private/offline
   ```

3. Start it.

   ```
   docker compose -f compose.json up -d --build
   ```

4. Give the gateway an HTTPS address. It listens on `127.0.0.1:4198` only, so put any HTTPS front that passes WebSockets
   before it: a reverse proxy such as Caddy or nginx, or Tailscale:

   ```
   tailscale serve --bg --https=4199 http://127.0.0.1:4198
   ```

5. Create the host account. This prints a one-time code that lasts a day.

   ```
   docker compose -f compose.json exec gateway python gateway.py host-pass
   ```

   Open `https://your-lobby-address/#pass=THE-CODE` and choose a password. From then on sign in as `Host`,
   and use **Passes** in the lobby to invite friends.

## Set up the lobby

### On GitHub Pages

1. Fork this repository. In **Settings → Pages**, set the source to **GitHub Actions**.
2. In **Settings → Secrets and variables → Actions → Variables**, add `PARKLINE_CONFIG` holding your `parkline.json`, for example:

   ```json
   {"api": "https://your-server.example:4199", "cover": "./park-view.webp", "caption": "My Park"}
   ```

3. Run the **Publish the lobby** workflow from the **Actions** tab. Run it again whenever you change the variable.

### On any other web host

```
python deploy/engine.py web/public/engine
cd web
npm ci
npm run build
```

Edit `web/public/parkline.json` before building, then upload `web/dist` to any HTTPS host.
To try it on your own machine, `python deploy/serve.py web/dist` serves it at `http://127.0.0.1:4173`.

### parkline.json

| Key | Meaning |
|---|---|
| `api` | Address of the gateway. It may include a path if the gateway shares an address with other things (`https://host/parkline`). Leave it empty if the gateway answers at the lobby's own address. |
| `lobby` | Address put into invitation links. Leave it empty to use wherever the host has the lobby open. |
| `cover`, `caption` | Picture and caption for the sign-in page. Both are optional. |

## Game files and credits

- RollerCoaster Tycoon 2 belongs to its owners and none of its files are here. `deploy/offline_pack.py` copies graphics from
  your own install into `private/`, which the gateway gives only to signed-in members of your club. Keep that folder out of
  anything public.
- [OpenRCT2](https://github.com/OpenRCT2/OpenRCT2) is licensed under GPL-3.0. The seats download its official 0.4.11 release when
  their image is built. The browser engine used for offline copies is a WebAssembly build of OpenRCT2 that `deploy/engine.py`
  downloads from `orct2.csh.rit.edu`.
- The live view uses [noVNC](https://github.com/novnc/noVNC) in the browser and [TigerVNC](https://tigervnc.org) in each seat.
