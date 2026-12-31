"""Second Field notes backend. Run only inside the disposable ARM64 guest."""

import asyncio
import os
import sqlite3
import sys

import fastapi
import uvicorn
from fastapi import Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse, StreamingResponse


app = fastapi.FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
db = sqlite3.connect("file:seed.db?mode=rw", uri=True, autocommit=True)
db.row_factory = sqlite3.Row
server = (
    f"FastAPI {fastapi.__version__} · Python {sys.version.split()[0]}"
    f" on {sys.platform} {os.uname().machine}"
)


@app.get("/api/notes")
async def notes():
    rows = db.execute("SELECT id, text FROM notes ORDER BY id")
    return {"notes": [dict(row) for row in rows], "server": server}


@app.post("/api/notes")
async def add(request: Request):
    # The shared React client posts a JSON string without a JSON media type.
    try:
        data = await request.json()
        text = data.get("text") if isinstance(data, dict) else None
        if not isinstance(text, str) or not 1 <= len(text) <= 200:
            raise ValueError
        text.encode("utf-8")
    except (ValueError, RecursionError):
        return PlainTextResponse("Enter up to 200 characters", status_code=400)
    db.execute("INSERT INTO notes (text) VALUES (?)", (text,))
    print("Added a note")
    return await notes()


# Exercise the same redirect, binary body and cancellation checks as Hono.
@app.get("/api/old")
async def old():
    return RedirectResponse("/api/notes")


@app.post("/api/echo")
async def echo(request: Request):
    return Response(await request.body(), media_type="application/octet-stream")


@app.get("/api/ticks")
async def ticks():
    async def stream():
        try:
            while True:
                await asyncio.sleep(0.1)
                yield b"tick\n"
        finally:
            print("Ticks cancelled")

    return StreamingResponse(stream(), media_type="text/plain")


if __name__ == "__main__":
    port = int(os.environ["PORT"])
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=port,
        loop="asyncio",
        http="h11",
        ws="none",
        lifespan="off",
        access_log=False,
        proxy_headers=False,
    )
