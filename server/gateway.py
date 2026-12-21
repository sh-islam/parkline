"""Invitation-only gateway. Game and display sockets stay on internal networks."""
import asyncio
from collections import deque
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import time
import branches

from aiohttp import WSMsgType, web

DB = sqlite3.connect(Path(os.environ.get("STATE_DIR", "/state")) / "club.sqlite3")
DB.row_factory = sqlite3.Row
DB.executescript("""
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS members(
 name TEXT PRIMARY KEY COLLATE NOCASE, role TEXT NOT NULL, salt BLOB, verifier BLOB,
 invite TEXT, expires INTEGER, disabled INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, name TEXT NOT NULL, until INTEGER NOT NULL);
""")
origins = set(os.environ.get("ORIGINS", "http://127.0.0.1:4173").split(","))
seats = int(os.environ.get("GUEST_SEATS", "2"))
park = os.environ.get("PARK_NAME", "Parkline")
active = {}
leases = {}
tickets = {}
attempts = deque()
hash_limit = asyncio.Semaphore(2)
routes = web.RouteTableDef()
# Width and height in game pixels. SMALLEST is the game's own minimum window: any narrower and its toolbar
# overlaps itself, any shorter and the bottom of its tallest window (footpaths) hides behind the money panel.
# Above LARGEST each picture is too heavy to stream smoothly.
SMALLEST, LARGEST = (720, 480), (2560, 1440)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def invite(name, role):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,24}", name):
        raise ValueError("Use 1–24 letters, numbers, underscores or hyphens.")
    if role != "host" and name.lower() == "host":
        raise ValueError("Host is reserved.")
    code = secrets.token_urlsafe(32)
    with DB:
        previous = DB.execute("SELECT * FROM members WHERE name=?", (name,)).fetchone()
        if previous and (previous["verifier"] or previous["role"] != role):
            raise ValueError("That player name is already registered.")
        DB.execute("INSERT OR REPLACE INTO members(name,role,invite,expires) VALUES(?,?,?,?)",
                   (name, role, digest(code), time.time()+86400))
    return code


def fail(message, status=400):
    raise Problem(message, status)


class Problem(Exception):
    def __init__(self, message, status):
        self.message, self.status = message, status


@web.middleware
async def policy(request, handler):
    origin = request.headers.get("Origin")
    headers = {"Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff"}
    if origin in origins:
        headers.update({"Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Authorization, Content-Type",
                        "Access-Control-Allow-Methods": "GET, POST, OPTIONS"})
    try:
        if (origin and origin not in origins) or (request.path == "/api/display" and not origin):
            fail("This lobby origin is not enabled.", 403)
        if request.method == "OPTIONS":
            response = web.Response(status=204)
        else:
            response = await handler(request)
    except Problem as error:
        response = web.json_response({"error": error.message}, status=error.status)
    response.headers.update(headers)
    return response


async def body(request):
    if request.content_type != "application/json":
        fail("Expected JSON.", 415)
    try:
        value = await request.json()
    except (ValueError, UnicodeError):
        fail("Invalid JSON.")
    if not isinstance(value, dict):
        fail("Expected an object.")
    return value


def member(request):
    auth = request.headers.get("Authorization", "")
    row = DB.execute("""SELECT m.*, s.until FROM members m JOIN sessions s ON s.name=m.name
                      WHERE s.token=? AND s.until>? AND m.disabled=0""",
                     (digest(auth[7:]) if auth.startswith("Bearer ") else "", time.time())).fetchone()
    if not row:
        fail("Sign in to enter the park.", 401)
    return row


def host(request):
    if member(request)["role"] != "host":
        fail("Only the host can manage passes.", 403)


def info(row):
    return {"name": row["name"], "role": row["role"], "park": park,
            "playing": sorted(active), "capacity": seats+1,
            "display": {"smallest": SMALLEST, "largest": LARGEST}}


def derive(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=64*1024*1024)


@routes.post("/api/login")
async def login(request):
    now = time.time()
    while attempts and attempts[0] < now-60:
        attempts.popleft()
    if len(attempts) >= 30:
        fail("Too many sign-in attempts. Try again in a minute.", 429)
    attempts.append(now)
    data = await body(request)
    password, name, code = (data.get(k, "") for k in ("password", "name", "invite"))
    if not all(isinstance(v, str) for v in (password, name, code)) or not 1 <= len(password) <= 200:
        fail("Enter a valid player name and password.")
    if code:
        row = DB.execute("SELECT * FROM members WHERE invite=? AND expires>? AND disabled=0",
                         (digest(code), now)).fetchone()
        if not row or len(password) < 12:
            fail("This pass has expired or the password is shorter than 12 characters.")
    else:
        row = DB.execute("SELECT * FROM members WHERE name=? AND disabled=0 AND verifier IS NOT NULL",
                         (name,)).fetchone()
    salt = row["salt"] if row and row["salt"] else secrets.token_bytes(16)
    async with hash_limit:
        verifier = await asyncio.to_thread(derive, password, salt)
    with DB:
        if code:
            changed = DB.execute("""UPDATE members SET salt=?,verifier=?,invite=NULL WHERE invite=?
                                 AND expires>? AND disabled=0""", (salt, verifier, digest(code), time.time()))
            if changed.rowcount != 1:
                fail("This pass has already been used.")
        elif not row or not hmac.compare_digest(verifier, row["verifier"]):
            fail("The player name or password did not match.", 401)
        token = secrets.token_urlsafe(32)
        DB.execute("DELETE FROM sessions WHERE until<?", (now,))
        DB.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), row["name"], now+12*3600))
    return web.json_response({"token": token, **info(row)})


@routes.get("/api/me")
async def me(request):
    return web.json_response(info(member(request)))


@routes.get("/api/members")
async def members(request):
    host(request)
    return web.json_response([dict(r) for r in DB.execute("""SELECT name, role, CASE
      WHEN disabled=1 THEN 'Revoked' WHEN verifier IS NOT NULL THEN 'Member'
      WHEN expires < unixepoch() THEN 'Expired' ELSE 'Invited' END AS status
      FROM members ORDER BY name""")])


@routes.post("/api/invite")
async def issue(request):
    host(request)
    name = (await body(request)).get("name")
    try:
        code = invite(name if isinstance(name, str) else "", "guest")
    except ValueError as exc:
        fail(str(exc))
    return web.json_response({"invite": code})


@routes.post("/api/revoke")
async def revoke(request):
    host(request)
    name = (await body(request)).get("name")
    if not isinstance(name, str):
        fail("Enter a player name.")
    row = DB.execute("SELECT * FROM members WHERE name=? AND role='guest'", (name,)).fetchone()
    if not row:
        fail("Guest could not be found.")
    with DB:
        DB.execute("UPDATE members SET disabled=1,invite=NULL WHERE name=?", (row["name"],))
        DB.execute("DELETE FROM sessions WHERE name=?", (row["name"],))
    entry = active.get(row["name"])
    if entry:
        await entry[0].close()
    return web.json_response({"ok": True})


@routes.post("/api/logout")
async def logout(request):
    row = member(request)
    key = digest(request.headers["Authorization"][7:])
    with DB:
        DB.execute("DELETE FROM sessions WHERE token=?", (key,))
    entry = active.get(row["name"])
    if entry and entry[1] == key:
        await entry[0].close()
    return web.json_response({"ok": True})


@routes.post("/api/ticket")
async def ticket(request):
    row = member(request)
    now = time.time()
    for key, (_, expires) in list(tickets.items()):
        if expires < now:
            del tickets[key]
    key = secrets.token_urlsafe(24)
    session = digest(request.headers["Authorization"][7:])
    tickets[session] = (key, now+20)
    return web.json_response({"ticket": session+"."+key})


def allocate(name, role):
    now = time.monotonic()
    for user, (_, until) in list(leases.items()):
        if until <= now and user not in active:
            del leases[user]
    if name in active:
        fail("Your park view is open in another tab.", 409)
    if role == "host":
        return 0
    if name in leases:
        return leases[name][0]
    used = {seat for seat, _ in leases.values()}
    for seat in range(1, seats+1):
        if seat not in used:
            leases[name] = (seat, now+60)
            return seat
    fail("All guest seats are in use. Try again shortly.", 409)


def screen(values):
    """The size a browser asks the game to be drawn at, kept within what the service will draw.

    The browser chooses the size from the space it has and the player's size setting (web/view.js),
    and is told these limits when the player signs in, so a request is only cut off here if it ignores them.
    """
    try:
        asked = [float(values.get(side, "")) for side in ("width", "height")]
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in asked):
        return None
    return [int(min(most, max(least, round(value)))) for value, least, most in zip(asked, SMALLEST, LARGEST)]


@routes.post("/api/display/size")
async def display_size(request):
    row = member(request)
    size = screen(await body(request))
    lease = leases.get(row["name"])
    if not size or row["name"] not in active or (row["role"] != "host" and not lease):
        fail("Open the park view first.", 409)
    seat = 0 if row["role"] == "host" else lease[0]
    done = b""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(f"control{seat}", 5910), 5)
        try:
            writer.write((json.dumps({"resize": size})+"\n").encode())
            await writer.drain()
            done = await asyncio.wait_for(reader.readline(), 15)
        finally:
            writer.close()
    except (OSError, asyncio.TimeoutError):
        pass
    if done != b"ok\n":
        fail("The park view could not be resized.", 502)
    return web.json_response({"size": size})


@routes.get("/api/display")
async def display(request):
    protocols = [p.strip() for p in request.headers.get("Sec-WebSocket-Protocol", "").split(",")]
    proof = next((p[5:] for p in protocols if p.startswith("pass.")), "")
    session, _, key = proof.partition(".")
    expected, expires = tickets.get(session, ("", 0))
    if not expected or not hmac.compare_digest(key, expected) or expires < time.time():
        fail("The display ticket has expired.", 401)
    del tickets[session]
    row = DB.execute("""SELECT m.*,s.until FROM sessions s JOIN members m ON m.name=s.name
                      WHERE s.token=? AND s.until>? AND m.disabled=0""", (session,time.time())).fetchone()
    if not row:
        fail("Sign in again.", 401)
    # The display stream is already compressed; compressing it again here only adds delay.
    ws = web.WebSocketResponse(protocols=["binary"], heartbeat=30, max_msg_size=1024*1024, compress=False)
    if not ws.can_prepare(request).ok:
        fail("A display connection is required.")
    name = row["name"]
    async with branches.transition:
        seat = allocate(name, row["role"])
        if not active:
            await branches.command("wake")
        active[name] = (ws, session)
    writer = None
    tasks = []
    try:
        await ws.prepare(request)
        reader, writer = await asyncio.wait_for(asyncio.open_connection(f"control{seat}", 5910), 5)
        writer.write((json.dumps({"name": name, "size": screen(request.query)})+"\n").encode())
        await writer.drain()

        async def to_game():
            async for msg in ws:
                if msg.type != WSMsgType.BINARY:
                    break
                writer.write(msg.data)
                await writer.drain()

        async def to_browser():
            while data := await reader.read(65536):
                await ws.send_bytes(data)

        tasks = [asyncio.create_task(coro) for coro in (to_game(), to_browser())]
        await asyncio.wait(tasks, timeout=max(0,row["until"]-time.time()), return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if writer:
            writer.close()
        async with branches.transition:
            active.pop(name, None)
            if not active:
                try:
                    await branches.command("sleep")
                except (ValueError, OSError, TimeoutError) as exc:
                    print("Checkpoint pending:", exc, flush=True)
        if seat:
            leases[name] = (seat, time.monotonic()+60)
        await ws.close()
    return ws


if __name__ == "__main__":
    if sys.argv[1:] == ["host-pass"]:
        print(invite("Host", "host"))
    else:
        branches.register(routes, DB, member, active, fail)
        app = web.Application(middlewares=[policy], client_max_size=branches.MAX_SAVE)
        app.add_routes(routes)
        web.run_app(app, port=4198, access_log=None)

