import io
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import capture


class Shared(dict):
    def put(self, key, value, *, skip_if_exists):
        if skip_if_exists and key in self:
            return False
        self[key] = value
        return True


@pytest.fixture(params=["local", "shared"])
def client(request):
    app = FastAPI()
    app.include_router(capture.capture_routes(Shared() if request.param == "shared" else None))
    return TestClient(app)


def upload(client, pair, raw):
    return client.post("/captures/photo", data={"ticket": pair["ticket"]}, files={"photo": ("object.jpg", raw)})


def test_photo_transfer(client):
    pair = client.post("/captures").json()
    other = client.post("/captures").json()
    wrong = dict(pair, reader=other["reader"])
    assert client.post("/captures/receive", json=pair).status_code == 204
    buf = io.BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    Image.new("RGB", (1600, 800), "green").save(buf, "JPEG", exif=exif)
    assert upload(client, pair, buf.getvalue()).is_success
    assert upload(client, pair, buf.getvalue()).status_code == 410
    assert client.post("/captures/receive", json=other).status_code == 204
    for op in ["receive", "close"]:
        assert client.post(f"/captures/{op}", json=wrong).status_code == 403
    response = client.post("/captures/receive", json=pair)
    assert response.headers["cache-control"] == "no-store"
    with Image.open(io.BytesIO(response.content)) as im:
        assert im.format == "JPEG" and im.size == (640, 1280) and not im.getexif()
    assert client.post("/captures/close", json=pair).status_code == 204
    assert client.post("/captures/receive", json=pair).status_code == 410
    assert upload(client, pair, buf.getvalue()).status_code == 410


def test_invalid_files_and_expiry(client, monkeypatch):
    pair = client.post("/captures").json()
    assert upload(client, pair, b"not a photo").status_code == 400
    monkeypatch.setattr(capture, "MAX_BYTES", 16)
    assert upload(client, pair, bytes(17)).status_code == 413
    now = capture.time.time() + pair["ttl"] + 1
    monkeypatch.setattr(capture.time, "time", lambda: now)
    assert upload(client, pair, b"").status_code == 410
    assert client.post("/captures/receive", json=pair).status_code == 410


def test_prune():
    store = Shared({"1.old": {}, "1.old.image": b"x", "9999999999.new": {}})
    capture.prune(store)
    assert list(store) == ["9999999999.new"]
