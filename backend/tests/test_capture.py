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


def upload_model(client, pair, raw, name="vase.glb", content_type="model/gltf-binary"):
    return client.post("/captures/photo", data={"ticket": pair["ticket"], "mode": "model"},
                       files={"photo": (name, raw, content_type)})


def model_fixture():
    return (Path(__file__).resolve().parents[2] / "public/tour/assets/models/vase-white.glb").read_bytes()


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


@pytest.mark.parametrize("mode,rows", [("orbit", 2), ("room", 4)])
def test_frame_sheet(client, mode, rows, monkeypatch):
    pair = client.post("/captures", params={"mode": mode}).json()
    assert pair["mode"] == mode
    def encode(width, height, fmt="JPEG", orientation=1):
        buf = io.BytesIO()
        exif = Image.Exif()
        exif[274] = orientation
        Image.new("RGB", (width, height), "teal").save(buf, fmt, exif=exif)
        return buf.getvalue()

    def send(raw):
        return client.post("/captures/photo", data={"ticket": pair["ticket"], "mode": mode},
                           files={"photo": ("grid.jpg", raw)}).status_code

    size = (4 * 512, rows * 320)
    valid = encode(*size)
    assert upload(client, pair, valid).status_code == 400  # omitted mode defaults to photo
    for raw in [b"invalid", encode(511, 512), encode(512, 511), encode(512, 96),
                encode(3844, 512), encode(512, 512, "PNG"), encode(512, 512, orientation=6)]:
        assert send(raw) == 400
    assert client.post("/captures/receive", json=pair).status_code == 204
    assert send(valid) == 200
    assert send(valid) == 410
    received = client.post("/captures/receive", json=pair)
    with Image.open(io.BytesIO(received.content)) as sheet:
        assert sheet.size == size and not sheet.getexif()
    now = capture.time.time() + pair["ttl"] + 1
    monkeypatch.setattr(capture.time, "time", lambda: now)
    assert client.post("/captures/receive", json=pair).status_code == 410
    assert send(valid) == 410


@pytest.mark.parametrize("content_type", ["model/gltf-binary", "application/octet-stream"])
def test_model_transfer(client, content_type):
    pair = client.post("/captures", params={"mode": "model"}).json()
    raw = model_fixture()
    assert pair["mode"] == "model"
    assert client.post("/captures/receive", json=pair).status_code == 204
    assert upload_model(client, pair, raw, content_type=content_type).is_success
    received = client.post("/captures/receive", json=pair)
    assert received.content == raw
    assert received.headers["content-type"] == "model/gltf-binary"
    assert client.post("/captures/receive", json={"ticket": pair["ticket"]}).status_code == 422
    assert client.post("/captures/close", json=pair).status_code == 204


def test_long_model_filename_keeps_glb_extension(client):
    pair = client.post("/captures", params={"mode": "model"}).json()
    assert upload_model(client, pair, model_fixture(), "a" * 120 + ".glb").is_success
    received = client.post("/captures/receive", json=pair)
    name = received.headers["x-capture-name"]
    assert name == "a" * 76 + ".glb" and len(name) == 80


def bad_models():
    raw = model_fixture()
    bad_magic = b"nope" + raw[4:]
    bad_length = bytearray(raw)
    bad_length[8:12] = (len(raw) - 1).to_bytes(4, "little")
    return [bad_magic, bytes(bad_length)]


@pytest.mark.parametrize("bad", bad_models())
def test_invalid_model_header(client, bad):
    pair = client.post("/captures", params={"mode": "model"}).json()
    assert upload_model(client, pair, bad).status_code == 400


def test_model_size_limit(client):
    pair = client.post("/captures", params={"mode": "model"}).json()
    raw = bytes(25 * 1024 * 1024 + 1)
    assert upload_model(client, pair, raw).status_code == 413


def test_capture_modes_reject_other_asset_types(client):
    model_pair = client.post("/captures", params={"mode": "model"}).json()
    image = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(image, "PNG")
    assert upload_model(client, model_pair, image.getvalue(), "photo.png", "image/png").status_code == 400

    photo_pair = client.post("/captures").json()
    response = client.post("/captures/photo", data={"ticket": photo_pair["ticket"]},
                           files={"photo": ("vase.glb", model_fixture(), "model/gltf-binary")})
    assert response.status_code == 400
