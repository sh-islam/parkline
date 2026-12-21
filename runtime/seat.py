"""One native client on a private X display. Only the gateway shares its control network."""
import asyncio
import hashlib
import shutil
import json
import os
from pathlib import Path
import re
import socket
import time
import parkfile
from asyncio.subprocess import DEVNULL, PIPE

HOST = os.environ.get("PARK_HOST") == "1"
PROFILE = Path("/profile")
GAME = "/opt/openrct2/AppRun"
game = None
identity = None
busy = asyncio.Lock()
last_seen = 0
connections = 0
HEAD = PROFILE / "published.park"
LIMIT = 12*1024*1024
screen = [1024, 640]
modes = set()
# Settings the service depends on. Everything else in a player's config.ini is left as they set it.
SETTINGS = {
    "general": {"game_path": '"/game"', "fullscreen_mode": "2", "show_intro": "false", "play_intro": "false",
                "autosave": "1",
                # Drag the map 1:1 and never warp the pointer: a streamed display cannot follow a warp.
                "invert_viewport_drag": "true", "trap_cursor": "false",
                # The pointer rests at the edge whenever a mouse leaves the page or a finger lifts there,
                # and the map would keep sliding away.
                "edge_scrolling": "false"},
    "network": {"advertise": "false", "server_name": '"Parkline"', "stay_connected": "true"},
}


def current():
    autos = (PROFILE / "Host/save/autosave").glob("*.park")
    return max((p for p in [HEAD, Path("/park/start.park"), *autos] if p.is_file()),
               key=lambda p: p.stat().st_mtime)


def commit(data):
    tmp = HEAD.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(HEAD)


async def process(*args, quiet=False):
    return await asyncio.create_subprocess_exec(*args, stdout=DEVNULL if quiet else None,
                                                stderr=DEVNULL if quiet else None)


async def stop(child):
    if child and child.returncode is None:
        child.terminate()
        try:
            await asyncio.wait_for(child.wait(), 5)
        except asyncio.TimeoutError:
            child.kill()
            await child.wait()


def configure(path, name):
    sections, current = {}, None
    for line in path.read_text().splitlines() if path.exists() else []:
        line = line.strip()
        if line.startswith("[") and line.endswith("]"):
            current = sections.setdefault(line[1:-1], {})
        elif "=" in line and current is not None:
            key, value = line.split("=", 1)
            current[key.strip()] = value.strip()
    for section, values in SETTINGS.items():
        sections.setdefault(section, {}).update(values)
    sections["network"]["player_name"] = f'"{name}"'
    path.write_text("".join(f"[{section}]\n" + "".join(f"{key} = {value}\n" for key, value in values.items())
                            for section, values in sections.items()))


async def run(*args):
    child = await process(*args, quiet=True)
    return await child.wait()


async def output(*args):
    child = await asyncio.create_subprocess_exec(*args, stdout=PIPE, stderr=DEVNULL)
    out, _ = await child.communicate()
    return out.decode()


async def fit():
    """Stretch the game over the display and hand it the keyboard, unless it is already so.

    No window manager is present to do either. A window without keyboard focus gets no keys at all:
    the display server drops them.
    """
    for window in (await output("xdotool", "search", "--onlyvisible", "--class", "openrct2")).split():
        placed = dict(line.split("=", 1) for line in
                      (await output("xdotool", "getwindowgeometry", "--shell", window)).split() if "=" in line)
        covers = [placed.get(key) for key in ("X", "Y", "WIDTH", "HEIGHT")] == ["0", "0", str(screen[0]), str(screen[1])]
        if not covers or (await output("xdotool", "getwindowfocus")).strip() != window:
            await run("xdotool", "windowmove", window, "0", "0", "windowsize", window, str(screen[0]), str(screen[1]),
                      "windowfocus", window)


async def tend():
    """Keep a watched game fitted. It places and sizes its own window while it starts, and again
    whenever a player changes its display options."""
    while True:
        await asyncio.sleep(1)
        if connections and game and game.returncode is None:
            try:
                await fit()
            except OSError:
                pass    # a failed look is retried a second later


async def resize(size):
    """Give the display the shape of the player's screen. A game that starts later opens at this size."""
    try:
        width, height = (int(value) for value in size)
    except (TypeError, ValueError):
        raise ValueError("Invalid display size.")
    # What a display can be at all. Which sizes suit the game is the gateway's decision.
    if not (320 <= width <= 4096 and 240 <= height <= 4096):
        raise ValueError("Invalid display size.")
    if [width, height] != screen:
        mode = f"seat{width}x{height}"
        if mode not in modes:
            # Only the visible size matters to a virtual display; the timings just have to be plausible.
            await run("xrandr", "--newmode", mode, "60", str(width), str(width+40), str(width+80), str(width+160),
                      str(height), str(height+3), str(height+8), str(height+20))
            await run("xrandr", "--addmode", "VNC-0", mode)
            modes.add(mode)
        if await run("xrandr", "--output", "VNC-0", "--mode", mode):
            raise ValueError("The display could not be resized.")
        screen[:] = [width, height]
    await fit()


async def launch(name):
    global game, identity
    if game and game.returncode is None and identity == name:
        return
    await stop(game)
    identity = name
    directory = PROFILE / name
    directory.mkdir(parents=True, exist_ok=True)
    configure(directory / "config.ini", name)
    if HOST:
        plugins = directory / "plugin"
        plugins.mkdir(exist_ok=True)
        shutil.copyfile("/opt/checkpoint.js", plugins/"parkline.js")
        args = ["host", str(current())]
    else:
        args = ["join", "park-host"]
    game = await process(GAME, *args, "--port", "11753", "--user-data-path", str(directory),
                         "--rct2-data-path", "/game")


async def pump(reader, writer):
    while data := await reader.read(65536):
        writer.write(data)
        await writer.drain()


async def bridge(reader, writer):
    global connections, last_seen
    vnc = None
    counted = False
    try:
        hello = json.loads(await asyncio.wait_for(reader.readline(), 5))
        if "resize" in hello:
            # The player's screen changed while their view is open, for example a phone was turned.
            async with busy:
                await resize(hello["resize"])
            writer.write(b"ok\n")
            return
        name = hello["name"]
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,24}", name):
            return
        async with busy:
            if hello.get("size"):
                await resize(hello["size"])
            await launch("Host" if HOST else name)
            connections += 1
            counted = True
        remote, vnc = await asyncio.open_connection("127.0.0.1", 5900)
        tasks = [asyncio.create_task(pump(reader, vnc)), asyncio.create_task(pump(remote, writer))]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
    except (ValueError, KeyError, OSError, asyncio.TimeoutError):
        pass
    finally:
        if counted:
            connections -= 1
            last_seen = time.monotonic()
        if vnc:
            vnc.close()
        writer.close()


async def supervise():
    while True:
        await asyncio.sleep(5)
        async with busy:
            if not HOST and not connections and time.monotonic() - last_seen > 2:
                await stop(game)


async def ready(port=11753, child=None):
    for _ in range(150):
        if child and child.returncode is not None:
            break
        try:
            _, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.close()
            return
        except OSError:
            await asyncio.sleep(.1)
    raise ValueError("The engine could not open this park.")


async def snapshot():
    if not game or game.returncode is not None:
        return current().read_bytes()
    path = PROFILE / "Host/save/parkline-checkpoint.park"
    path.unlink(missing_ok=True)
    reader, writer = await asyncio.open_connection("127.0.0.1", 5912)
    try:
        writer.write(b"save\n")
        await writer.drain()
        await asyncio.wait_for(reader.readline(), 12)
        return path.read_bytes()
    finally:
        writer.close()


async def validate(data):
    parkfile.chunks(data)
    path = PROFILE / "candidate.park"
    path.write_bytes(data)
    check = await process(GAME, "host", str(path), "--headless", "--port", "11902",
                          "--address", "127.0.0.1", "--user-data-path", "/tmp/validate",
                          "--rct2-data-path", "/game", quiet=True)
    try:
        await ready(11902, check)
    finally:
        await stop(check)
        path.unlink(missing_ok=True)


async def control(reader, writer):
    try:
        req = json.loads(await asyncio.wait_for(reader.readline(), 5))
        op = req["op"]
        data = b""
        async with busy:
            if op == "wake":
                await launch("Host")
                await ready(child=game)
            elif op == "snapshot":
                data = await snapshot()
            elif op == "sleep":
                if game and game.returncode is None:
                    commit(await snapshot())
                    await stop(game)
            elif op == "publish":
                base_size, size = req["base"], req["size"]
                if not 0 < base_size <= LIMIT or not 0 < size <= LIMIT:
                    raise ValueError("Save size exceeds the limit.")
                base = await asyncio.wait_for(reader.readexactly(base_size), 20)
                draft = await asyncio.wait_for(reader.readexactly(size), 20)
                shared = await snapshot()
                if shared != draft:
                    if shared != base:
                        raise ValueError(parkfile.conflict(base, shared, draft))
                    await validate(draft)
                    commit(draft)
                    await stop(game)
            else:
                raise ValueError("Unknown park operation.")
        writer.write(json.dumps({"size":len(data)}).encode()+b"\n"+data)
    except (ValueError, KeyError, OSError, TimeoutError, EOFError) as exc:
        message = str(exc) if isinstance(exc, ValueError) else "The park checkpoint is unavailable."
        writer.write(json.dumps({"error":message}).encode()+b"\n")
    finally:
        await writer.drain()
        writer.close()


async def main():
    # One server is both the X display and its stream, so the display can change size while in use.
    # It accepts local connections only and no clipboard; only this module may resize it.
    display = await process("Xtigervnc", ":9", "-geometry", f"{screen[0]}x{screen[1]}", "-depth", "24",
                            "-rfbport", "5900", "-localhost", "-SecurityTypes", "None", "-AlwaysShared",
                            "-AcceptSetDesktopSize=0", "-AcceptCutText=0", "-SendCutText=0", "-nolisten", "tcp")
    for attempt in range(100):
        probe = await process("xdpyinfo", quiet=True)
        if await probe.wait() == 0:
            break
        await asyncio.sleep(.1)
    else:
        raise RuntimeError("Virtual display failed to start")
    address = socket.gethostbyname(os.environ["CONTROL_ALIAS"])
    if HOST:
        await asyncio.start_server(control, address, 5911)
    async with await asyncio.start_server(bridge, address, 5910) as server:
        tasks = [asyncio.create_task(coro) for coro in
                 (server.serve_forever(), supervise(), tend(), display.wait())]
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
        raise RuntimeError("A display service exited")


if __name__ == "__main__":
    asyncio.run(main())


