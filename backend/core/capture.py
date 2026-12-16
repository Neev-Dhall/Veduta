"""One-shot phone-to-tour photo transfer. Only the waiting tour can read the image."""

import io
import secrets
import time

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from PIL import Image
from pydantic import BaseModel

from .images import normalize_photo

TTL = 600
MAX_BYTES = 12 * 1024 * 1024


def prune(captures):
    now = time.time()
    for key in list(captures.keys()):
        if int(key.split(".")[0]) <= now:
            captures.pop(key, None)


class Receiver(BaseModel):
    ticket: str
    reader: str


def capture_routes(shared=None):
    routes = APIRouter(prefix="/captures")
    captures = shared if shared is not None else {}
    expired = "This link has expired or was already used. Scan a new code in the tour."

    def lookup(ticket, reader=None):
        record = captures.get(ticket) if len(ticket) <= 64 and ticket.count(".") == 1 else None
        if not record or record["expires"] <= time.time():
            raise HTTPException(410, expired)
        if reader is not None and reader != record["reader"]:
            raise HTTPException(403, "Only the paired tour can receive this photo.")
        return record

    @routes.post("")
    def create():
        if shared is None:
            prune(captures)
            if len(captures) >= 64:
                raise HTTPException(503, "Too many open captures. Try again later.")
        expires = int(time.time()) + TTL
        ticket = f"{expires}.{secrets.token_urlsafe(24)}"
        reader = secrets.token_urlsafe(24)
        captures[ticket] = {"expires": expires, "reader": reader}
        return {"ticket": ticket, "reader": reader, "ttl": TTL}

    @routes.post("/photo")
    def upload(ticket: str = Form(...), photo: UploadFile = File(...)):
        lookup(ticket)
        raw = photo.file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise HTTPException(413, "Choose a photo smaller than 12 MB.")
        try:
            with Image.open(io.BytesIO(raw)) as im:
                if im.width * im.height > 50_000_000:
                    raise ValueError
            image = normalize_photo(raw, 1280)
        except Exception:
            raise HTTPException(400, "Choose a valid JPG, HEIC or PNG photo up to 50 megapixels.")
        # The read ticket stays valid while the upload is in progress.
        key = ticket + ".image"
        lookup(ticket)
        if shared is None:
            accepted = captures.setdefault(key, image) is image
        else:
            accepted = captures.put(key, image, skip_if_exists=True)
        if not accepted:
            raise HTTPException(410, expired)
        if captures.get(ticket) is None:
            captures.pop(key, None)
            raise HTTPException(410, expired)
        return {"sent": True}

    @routes.post("/receive")
    def receive(req: Receiver):
        lookup(req.ticket, req.reader)
        image = captures.get(req.ticket + ".image")
        if image is None:
            return Response(status_code=204)
        return Response(image, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @routes.post("/close")
    def close(req: Receiver):
        lookup(req.ticket, req.reader)
        captures.pop(req.ticket, None)
        captures.pop(req.ticket + ".image", None)
        return Response(status_code=204)

    return routes
