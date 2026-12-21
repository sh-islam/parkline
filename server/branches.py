"""Serialise live-seat admission and publication against the native park checkpoint."""
import asyncio
import hashlib
import json
from pathlib import Path
import re
import secrets
import time
from aiohttp import web

transition = asyncio.Lock()
MAX_SAVE = 12*1024*1024


async def command(op, base=b"", draft=b""):
    reader, writer = await asyncio.wait_for(asyncio.open_connection("control0",5911),5)
    try:
        writer.write(json.dumps({"op":op,"base":len(base),"size":len(draft)}).encode()+b"\n")
        writer.write(base)
        writer.write(draft)
        await writer.drain()
        meta=json.loads(await asyncio.wait_for(reader.readline(),45))
        if "error" in meta:
            raise ValueError(meta["error"])
        if not 0<=meta["size"]<=MAX_SAVE:
            raise ValueError("The park exceeds the offline size limit.")
        return await reader.readexactly(meta["size"])
    finally:
        writer.close()


def register(routes, db, member, active, fail):
    db.execute("""CREATE TABLE IF NOT EXISTS branches(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, original BLOB NOT NULL, created INTEGER NOT NULL)""")

    @routes.get("/api/graphics/{file}")
    async def graphics(request):
        member(request)
        name=request.match_info["file"]
        if not re.fullmatch(r"graphics-\d{3}\.zip|index\.json",name):
            fail("Pack not found.",404)
        path=Path("/offline")/name
        if not path.is_file():
            fail("The host has not prepared the offline graphics pack.",404)
        # FileResponse streams each part without buffering the whole pack in the gateway.
        return web.FileResponse(path)

    @routes.post("/api/checkout")
    async def checkout(request):
        user=member(request)["name"]
        async with transition:
            data=await command("snapshot")
            count=db.execute("SELECT COUNT(*) FROM branches WHERE name=?", (user,)).fetchone()[0]
            if count>=24:
                fail("This account has 24 checkouts. Finish an existing copy first.",409)
            branch=secrets.token_hex(16)
            with db:
                db.execute("INSERT INTO branches VALUES(?,?,?,?)",(branch,user,data,time.time()))
        return web.Response(body=data,content_type="application/octet-stream",
                            headers={"X-Park-Branch":branch,"Access-Control-Expose-Headers":"X-Park-Branch"})

    @routes.post("/api/branches/{id}/publish")
    async def publish(request):
        user=member(request)["name"]
        branch=request.match_info["id"]
        data=await request.read()
        if not 64<len(data)<=MAX_SAVE:
            fail("Invalid park save.",400)
        async with transition:
            row=db.execute("SELECT original FROM branches WHERE id=? AND name=?", (branch,user)).fetchone()
            if not row:
                fail("This checkout belongs to a different account or server.",404)
            if active:
                fail("Players are in the shared park. Your local copy is saved. Retry after they return to the lobby.",409)
            try:
                await command("publish",row["original"],data)
            except ValueError as exc:
                fail(str(exc)+" Your local copy is saved.",409)
            with db:
                db.execute("UPDATE branches SET original=? WHERE id=?",(data,branch))
        return web.json_response({"ok":True})

