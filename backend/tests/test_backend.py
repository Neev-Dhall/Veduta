"""Run from the repo root: python -m pytest backend/tests -q"""

from __future__ import annotations

import io
import sys
from pathlib import Path

import numpy as np
import pytest
import trimesh
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from core.assemble import build_glb, scan_mesh  # noqa: E402
from core.matching import DEMO_PLAN, _fit_inside, demo_match, normalize  # noqa: E402
from synthetic import fake_room_scan  # noqa: E402

ROOM = {"id": "living", "name": "Living room", "x": 6.0, "y": 1.0, "width": 4.0, "depth": 3.0}


@pytest.mark.parametrize("seed", range(6))
def test_scan_lands_inside_its_room(seed):
    mesh = scan_mesh(fake_room_scan(4.0, 3.0, seed=seed, furniture=True), ROOM)
    assert mesh is not None and len(mesh.faces) > 1000
    lo, hi = mesh.bounds
    # Floor at y ≈ 0; the scan's walls are gone (the plan's walls stand in), the table is kept, at its height
    assert abs(lo[1]) < 0.15 and 0.65 < hi[1] < 0.85
    # Footprint matches the room rectangle (x 6–10, z 1–4) within a few cm, not rotated 90°
    assert abs(lo[0] - 6.0) < 0.2 and abs(hi[0] - 10.0) < 0.2
    assert abs(lo[2] - 1.0) < 0.2 and abs(hi[2] - 4.0) < 0.2


def test_oversized_scan_is_shrunk_to_fit():
    mesh = scan_mesh(fake_room_scan(8.0, 6.0, height=4.8, seed=1), ROOM)
    lo, hi = mesh.bounds
    assert hi[0] - lo[0] < 4.5 and hi[2] - lo[2] < 3.5


def test_glb_has_shell_and_scans():
    scans = {"living": fake_room_scan(6.0, 4.0), "bath": fake_room_scan(2.0, 3.0, seed=3)}
    glb, placed = build_glb(DEMO_PLAN, scans)
    assert sorted(placed) == ["bath", "living"]
    scene = trimesh.load(io.BytesIO(glb), file_type="glb")
    names = set(scene.graph.nodes_geometry)
    assert {"floor__living", "floor__bed2", "scan__living", "scan__bath"} <= names
    lo, hi = scene.bounds
    assert lo[0] > -0.3 and hi[0] < 10.3 and lo[2] > -0.3 and hi[2] < 7.3


def test_normalize_fixes_model_output():
    raw = {
        "plan": {"width_m": 0, "depth_m": 0, "rooms": [
            {"name": "Bedroom", "x_m": 0, "y_m": 0, "width_m": 3, "depth_m": 3},
            {"name": "Bedroom", "x_m": 3, "y_m": 0, "width_m": 3, "depth_m": 3},
            {"name": "Cupboard", "x_m": 0, "y_m": 0, "width_m": 0.1, "depth_m": 0.1},
        ]},
        "photos": [
            {"photo_index": 0, "room_name": "Bedroom", "confident": True},
            {"photo_index": 1, "room_name": "Nonexistent", "confident": True},
            {"photo_index": 5, "room_name": "Bedroom", "confident": True},
        ],
    }
    out = normalize(raw, ["a", "b", "c"])
    assert [r["id"] for r in out["plan"]["rooms"]] == ["bedroom", "bedroom-2"]
    assert out["plan"]["width"] == 6 and out["plan"]["depth"] == 3
    m = {x["photoId"]: x for x in out["matches"]}
    assert m["a"]["confident"] and m["a"]["roomId"] == "bedroom"
    assert not m["b"]["confident"] and m["b"]["roomId"] is None and m["b"]["reason"]
    assert not m["c"]["confident"]  # model skipped it


def test_normalize_forgives_room_name_spelling():
    raw = {
        "plan": {"rooms": [
            {"name": "Principal Bedroom", "x_m": 0, "y_m": 0, "width_m": 4, "depth_m": 4},
            {"name": "En suite (Principal Bedroom)", "x_m": 4, "y_m": 0, "width_m": 2, "depth_m": 2},
            {"name": "Bathroom 1", "x_m": 0, "y_m": 4, "width_m": 2, "depth_m": 2},
            {"name": "Bathroom 2", "x_m": 2, "y_m": 4, "width_m": 2, "depth_m": 2},
            {"name": "Utility room", "x_m": 4, "y_m": 4, "width_m": 2, "depth_m": 2},
        ]},
        "photos": [
            {"photo_index": 0, "room_name": "en-suite (principal bedroom)", "confident": True},
            {"photo_index": 1, "room_name": "Utility", "confident": True},
            {"photo_index": 2, "room_name": "Bathroom", "confident": True},  # two bathrooms: don't guess
        ],
    }
    m = {x["photoId"]: x for x in normalize(raw, ["a", "b", "c"])["matches"]}
    assert m["a"]["roomId"] == "en-suite-principal-bedroom" and m["a"]["confident"]
    assert m["b"]["roomId"] == "utility-room"
    assert m["c"]["roomId"] is None and not m["c"]["confident"]


def _jpeg(color, size=(320, 240)):
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, "JPEG")
    return buf.getvalue()


def test_api_end_to_end(tmp_path):
    from fastapi.testclient import TestClient

    from core.api import create_app
    from core.jobs import run_build
    from core.storage import Store

    store = Store(tmp_path, {})
    recon_calls = []

    def reconstruct(paths):
        recon_calls.append(len(paths))
        return fake_room_scan(4.0, 3.0)

    app = create_app(store, lambda job, proj: run_build(store, job, proj, reconstruct), demo_match)
    client = TestClient(app)

    files = [("floorPlan", ("plan.png", _jpeg((255, 255, 255)), "image/png"))]
    files += [("photos", (f"photo-{i}", _jpeg((40 * i, 100, 150)), "image/jpeg")) for i in range(4)]
    r = client.post("/match", files=files)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["demo"] is True  # The frontend must not present a sample as the user's plan.
    assert body["projectId"] and len(body["matches"]) == 4 and body["plan"]["rooms"]
    assert any(not m["confident"] for m in body["matches"])

    assignments = {m["photoId"]: (m["roomId"] or "skip") for m in body["matches"]}
    r = client.post("/build", json={"projectId": body["projectId"], "assignments": assignments})
    assert r.status_code == 200, r.text
    job = r.json()["jobId"]

    s = client.get(f"/build/{job}").json()
    assert s["state"] == "done" and s["step"] == 7, s
    assert s["modelUrl"].endswith(f"/model/{job}.glb")
    assert recon_calls  # MASt3R stand-in was called per room

    g = client.get(f"/model/{job}.glb")
    assert g.status_code == 200 and g.headers["content-type"] == "model/gltf-binary"
    scene = trimesh.load(io.BytesIO(g.content), file_type="glb")
    assert any(n.startswith("scan__") for n in scene.graph.nodes_geometry)

    assert client.post("/build", json={"projectId": "nope", "assignments": {}}).status_code == 404
    assert client.get("/build/unknown").status_code == 404


def test_api_reports_provider_configuration_without_leaking_details(tmp_path):
    from fastapi.testclient import TestClient

    from core.api import create_app
    from core.matching import VisionProviderError
    from core.storage import Store

    def unavailable(*_args):
        raise VisionProviderError("AI analysis is not configured. Please try again later.")

    client = TestClient(create_app(Store(tmp_path, {}), lambda *_: None, unavailable))
    response = client.post("/match", files=[("floorPlan", ("plan.png", _jpeg((255, 255, 255)), "image/png"))])
    assert response.status_code == 503
    assert response.json()["detail"] == "AI analysis is not configured. Please try again later."


def test_build_failure_is_reported(tmp_path):
    from core.jobs import run_build
    from core.storage import Store

    store = Store(tmp_path, {})
    run_build(store, "job1", "missing-project", None)
    s = store.get_status("job1")
    assert s["state"] == "failed" and "failed" in s["error"]


def test_a_sheet_that_is_not_a_floor_plan_is_refused():
    raw = {"plan": {"is_floor_plan": False, "width_m": 10, "depth_m": 10,
                    "rooms": [{"name": "Kitchen/Dining/Living", "box_2d": [0, 0, 1000, 1000], "width_m": 5, "depth_m": 8}]}, "photos": []}
    with pytest.raises(ValueError, match="doesn't look like a floor plan"):
        normalize(raw, [])


def test_rooms_keep_their_storey():
    room = lambda name, x, floor: {"name": name, "box_2d": [0, x, 500, x + 400], "width_m": 4, "depth_m": 4, "floor": floor}  # noqa: E731
    raw = {"plan": {"width_m": 9, "depth_m": 4, "rooms": [room("Kitchen", 0, 0), room("Bedroom 1", 500, 1), room("Store", 500, "up")]}, "photos": []}
    floors = {r["name"]: r.get("floor") for r in normalize(raw, [])["plan"]["rooms"]}
    assert floors == {"Kitchen": 0, "Bedroom 1": 1, "Store": None}


def test_matching_request_shape():
    """match_photos_claude builds one request with the plan, every photo and a forced tool call."""
    from core import matching

    sent = {}

    class FakeBlock:
        type = "tool_use"
        input = {"plan": {"width_m": 5, "depth_m": 4, "rooms": [{"name": "Kitchen", "x_m": 0, "y_m": 0, "width_m": 5, "depth_m": 4}]},
                 "photos": [{"photo_index": 0, "room_name": "Kitchen", "confident": True}]}

    class FakeClient:
        class messages:  # noqa: N801
            @staticmethod
            def create(**kw):
                sent.update(kw)
                return type("R", (), {"content": [FakeBlock()]})()

    out = matching.match_photos_claude(b"%PDF-1.4", "application/pdf", [("p1", _jpeg((1, 2, 3)))], client=FakeClient())
    assert out["matches"][0]["roomId"] == "kitchen"
    assert sent["tool_choice"] == {"type": "tool", "name": "report_layout"}
    kinds = [b["type"] for b in sent["messages"][0]["content"]]
    assert kinds.count("document") == 1 and kinds.count("image") == 1


def test_gemini_request_shape():
    """match_photos_gemini sends the plan and every photo, asks for JSON, and normalizes the reply."""
    import json as _json

    from core import matching

    sent = {}
    reply = {"plan": {"width_m": 8, "depth_m": 4, "rooms": [
                {"name": "Kitchen", "x_m": 0, "y_m": 0, "width_m": 4, "depth_m": 4},
                {"name": "Bedroom", "x_m": 4, "y_m": 0, "width_m": 4, "depth_m": 4}]},
             "photos": [{"photo_index": 0, "room_name": "Kitchen", "confident": True},
                        {"photo_index": 1, "room_name": "", "confident": False}]}

    class FakeModels:
        @staticmethod
        def generate_content(**kw):
            sent.update(kw)
            return type("R", (), {"text": _json.dumps(reply)})()

    class FakeClient:
        models = FakeModels()

    photos = [("p1", _jpeg((1, 2, 3))), ("p2", _jpeg((4, 5, 6)))]
    out = matching.match_photos_gemini(b"%PDF-1.4", "application/pdf", photos, client=FakeClient())

    mimes = [p.inline_data.mime_type for p in sent["contents"] if p.inline_data]
    assert mimes == ["application/pdf", "image/jpeg", "image/jpeg"]
    assert sent["config"].response_mime_type == "application/json"
    assert sent["config"].thinking_config.thinking_level.value == "LOW"
    res = [p.media_resolution.level.value for p in sent["contents"] if p.inline_data]
    assert res == ["MEDIA_RESOLUTION_HIGH", "MEDIA_RESOLUTION_LOW", "MEDIA_RESOLUTION_LOW"]
    room_name = sent["config"].response_json_schema["properties"]["photos"]["items"]["properties"]["room_name"]
    assert room_name["type"] == "string"
    assert out["matches"][0] == {"photoId": "p1", "roomId": "kitchen", "confident": True}
    assert out["matches"][1]["roomId"] is None and "doesn't look like a room" in out["matches"][1]["reason"]


def test_gemini_rate_limit_is_friendly():
    import pytest

    from core import matching

    class FakeModels:
        @staticmethod
        def generate_content(**kw):
            raise RuntimeError("429 RESOURCE_EXHAUSTED")

    class FakeClient:
        models = FakeModels()

    with pytest.raises(matching.VisionProviderError, match="busy"):
        matching.match_photos_gemini(b"x", "image/png", [("p1", _jpeg((1, 2, 3)))], client=FakeClient())


def test_provider_choice(monkeypatch):
    from core import matching

    for k in ("MATCH_PROVIDER", "GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    assert matching.provider() is None
    monkeypatch.setenv("ANTHROPIC_API_KEY", "a")
    assert matching.provider() == "claude"
    monkeypatch.setenv("GEMINI_API_KEY", "g")
    assert matching.provider() == "gemini"
    monkeypatch.setenv("MATCH_PROVIDER", "claude")
    assert matching.provider() == "claude"


# ---------------------------------------------------------------------------
# /furnish (the walk-through's "Furnish from photos")
from core.furnish import ITEM_TYPES, demo_furnish  # noqa: E402
from core.furnish import normalize as normalize_furniture  # noqa: E402


def test_furniture_normalize_drops_bad_items():
    raw = {"floor": "marble", "items": [
        {"type": "sofa", "x": 1.4, "y": -0.2, "faces": "sideways", "len": 2.4, "color": "#abcdef", "accent": ["#123456", "red"]},
        {"type": "spaceship", "x": 0.5, "y": 0.5, "faces": "up"},
        {"type": "bed", "x": "middle", "y": 0.5, "faces": "up"},
    ]}
    out = normalize_furniture(raw)
    assert out["floor"] is None
    assert len(out["items"]) == 1
    sofa = out["items"][0]
    assert (sofa["x"], sofa["y"], sofa["faces"]) == (1.0, 0.0, "down")
    assert sofa["len"] == 2.4 and sofa["color"] == "#abcdef" and sofa["accent"] == ["#123456"]


def test_furniture_types_match_the_walkthrough():
    # Every type the backend may return must be one the walk-through can draw (public/tour/js/furnish2.js).
    js = (Path(__file__).resolve().parents[2] / "public" / "tour" / "js" / "furnish2.js").read_text()
    for t in ITEM_TYPES:
        assert f"      {t}(g" in js, t


def _jpeg(color=(200, 180, 160)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), color).save(buf, "JPEG")
    return buf.getvalue()


def test_furnish_style_keeps_only_what_the_tour_understands():
    raw = {
        "floor": "oak", "items": [],
        "style": {"floor_pattern": "herringbone", "ceiling": "vaulted", "trim": "#2B211B", "window_frame": "bronze", "metal": "brass", "mood": "calm"},
    }
    assert normalize_furniture(raw)["style"] == {"floor_pattern": "herringbone", "metal": "brass", "trim": "#2b211b"}
    assert normalize_furniture({"floor": None, "items": [], "style": "nice"})["style"] == {}


def test_every_style_word_is_used_by_the_walk_through():
    from core.furnish import STYLE_COLOURS, STYLE_WORDS

    js = (Path(__file__).resolve().parents[2] / "public" / "tour" / "js")
    source = (js / "look.js").read_text() + (js / "interior.js").read_text()
    for key in [*STYLE_WORDS, *STYLE_COLOURS]:
        assert key in source, f"{key} is asked for but never used"


def test_furnish_endpoint(tmp_path):
    from fastapi.testclient import TestClient

    from core.api import create_app
    from core.storage import Store

    calls = []

    def fake_furnish(photos, name, width, depth):
        calls.append((len(photos), name, width, depth))
        return demo_furnish(photos, name, width, depth)

    store = Store(tmp_path, {})
    client = TestClient(create_app(store, lambda job, project: None, demo_match, fake_furnish))
    res = client.post("/match", files=[("floorPlan", ("plan.png", _jpeg((255, 255, 255)), "image/png")),
                                        ("photos", ("p1", _jpeg(), "image/jpeg")), ("photos", ("p2", _jpeg(), "image/jpeg"))])
    assert res.status_code == 200, res.text
    pid = res.json()["projectId"]

    body = {"projectId": pid, "roomId": "bed1", "photoIds": ["p1", "p2"]}
    first = client.post("/furnish", json=body)
    assert first.status_code == 200, first.text
    assert first.json()["items"][0]["type"] == "bed"
    assert calls == [(2, "Bedroom 1", 5.0, 3.0)]
    # Same photos again: answered from the saved result, no second AI call
    assert client.post("/furnish", json=body).json() == first.json()
    assert len(calls) == 1

    assert client.post("/furnish", json={**body, "roomId": "attic"}).status_code == 404
    assert client.post("/furnish", json={**body, "photoIds": ["nope"]}).status_code == 400
    assert client.post("/furnish", json={**body, "projectId": "missing"}).status_code == 404

    no_ai = TestClient(create_app(store, lambda job, project: None, demo_match))
    assert no_ai.post("/furnish", json=body).status_code == 501


# ---------------------------------------------------------------------------
# Generalising the walk-through: north from the plan, wall colour from the photos
from core.matching import normalize as normalize_layout  # noqa: E402


def _layout(**plan_extra):
    plan = {"width_m": 8, "depth_m": 6, "rooms": [{"name": "Living room", "x_m": 0, "y_m": 0, "width_m": 5, "depth_m": 4}], **plan_extra}
    return normalize_layout({"plan": plan, "photos": []}, [])


def test_north_from_arrow():
    assert "north" not in _layout()["plan"]                       # no arrow: no guess
    assert _layout(north_arrow_deg=0)["plan"]["north"] == 0        # arrow up: up is north
    assert _layout(north_arrow_deg=90)["plan"]["north"] == 270     # arrow right: up is west
    assert _layout(north_arrow_deg=-45)["plan"]["north"] == 45     # arrow up-left: up is north-east
    assert "north" not in _layout(north_arrow_deg="north")["plan"]


def test_wall_colour_from_photos():
    assert normalize_furniture({"floor": "oak", "walls": "#D9D4C7", "items": []})["walls"] == "#d9d4c7"
    assert normalize_furniture({"floor": "oak", "walls": "beige", "items": []})["walls"] is None
    assert normalize_furniture({"floor": "oak", "items": []})["walls"] is None
    assert demo_furnish([b""], "Bedroom 1", 4, 3)["walls"].startswith("#")


def test_art_from_photos():
    raw = {"floor": "oak", "items": [], "art": [
        {"photo": 2, "box_2d": [100, 200, 500, 600], "wall": "left", "at": 0.3, "w": 0.6, "h": 0.8},
        {"photo": 0, "box_2d": [100, 200, 500, 600], "wall": "left", "at": 0.3},      # no such photo
        {"photo": 1, "box_2d": [100, 200, 110, 600], "wall": "up", "at": 0.5},        # too thin
        {"photo": 1, "box_2d": [100, 200, 500, 600], "wall": "ceiling", "at": 0.5},   # not a wall
        {"photo": 1, "box_2d": "big", "wall": "up", "at": 0.5},
    ]}
    art = normalize_furniture(raw)["art"]
    assert art == [{"photo": 2, "box": [0.2, 0.1, 0.6, 0.5], "wall": "left", "at": 0.3, "w": 0.6, "h": 0.8}]
    assert normalize_furniture({"floor": "oak", "items": []})["art"] == []
    assert len(demo_furnish([b""], "Living room", 5, 4)["art"]) == 1


def test_depth_endpoint(tmp_path):
    from fastapi.testclient import TestClient
    from core.api import create_app
    from core.depth import pack
    from core.storage import Store
    import numpy as np

    store = Store(tmp_path, {})
    (store.project_dir("p1") / "photos").mkdir(parents=True)
    (store.project_dir("p1") / "photos" / "a.jpg").write_bytes(b"jpeg")
    calls = []

    def fake_depth(jpeg):
        calls.append(jpeg)
        return pack(np.linspace(0, 1, 64).reshape(8, 8), 800, 600)

    client = TestClient(create_app(store, lambda j, p: None, demo_match, None, fake_depth))
    r = client.get("/depth/p1/a.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.content[:4] == b"\x89PNG"
    assert client.get("/depth/p1/a.png").content == r.content and len(calls) == 1      # cached
    assert client.get("/depth/p1/missing.png").status_code == 404
    from PIL import Image
    import io
    im = Image.open(io.BytesIO(r.content))
    assert im.size == (384, 288)
    no_depth = TestClient(create_app(store, lambda j, p: None, demo_match))
    assert no_depth.get("/depth/p1/a.png").status_code == 501


def test_rooms_placed_from_boxes():
    # Two rooms side by side on a drawing 10 m wide and 8 m deep, plus an en suite inside the bedroom's corner.
    # The model's own metre positions are wrong (as they often are); the boxes and written sizes win.
    raw = {"plan": {"width_m": 10, "depth_m": 8, "rooms": [
        {"name": "Living room", "box_2d": [0, 0, 500, 600], "width_m": 6, "depth_m": 4, "x_m": 3, "y_m": 2},
        {"name": "Bedroom", "box_2d": [0, 600, 500, 1000], "width_m": 4, "depth_m": 4.4},       # one misread size
        {"name": "En suite", "box_2d": [500, 800, 750, 1000], "width_m": 2, "depth_m": 2},
        {"name": "Hall", "box_2d": [500, 0, 1000, 800], "width_m": 8, "depth_m": 4},
    ]}, "photos": []}
    rooms = {r["name"]: r for r in normalize_layout(raw, [])["plan"]["rooms"]}
    assert rooms["Living room"]["x"] == 0 and rooms["Living room"]["width"] == 6
    assert rooms["Bedroom"]["x"] == 6 and rooms["Bedroom"]["width"] == 4 and rooms["Bedroom"]["depth"] == 4   # median scale
    assert (rooms["En suite"]["x"], rooms["En suite"]["y"], rooms["En suite"]["width"], rooms["En suite"]["depth"]) == (8, 4, 2, 2)
    assert rooms["En suite"]["box"] == [0.8, 0.5, 1.0, 0.75]
    # without boxes, the metre positions are used as before
    old = normalize_layout({"plan": {"width_m": 5, "depth_m": 4, "rooms": [{"name": "Kitchen", "x_m": 1, "y_m": 0, "width_m": 3, "depth_m": 4}]}, "photos": []}, [])
    assert old["plan"]["rooms"][0]["x"] == 1 and "box" not in old["plan"]["rooms"][0]


def test_fal_result_shapes():
    from core.panorama import first_image_url, image_extension
    assert first_image_url({"image": {"url": "https://fal.media/a.jpg", "width": 1920}}) == "https://fal.media/a.jpg"
    assert first_image_url({"images": [{"url": "https://fal.media/b.png"}], "seed": 3}) == "https://fal.media/b.png"
    assert first_image_url({"panorama": {"url": "https://fal.media/c.webp"}}) == "https://fal.media/c.webp"
    assert first_image_url({"world": {"preview": {"url": "https://fal.media/d.jpg"}}}) == "https://fal.media/d.jpg"
    assert first_image_url({"seed": 3}) is None
    assert image_extension(b"\x89PNG\r\n\x1a\n....") == "png" and image_extension(b"\xff\xd8\xff") == "jpg"


def test_panoramas_are_kept_with_the_build(tmp_path):
    from fastapi.testclient import TestClient
    from core.api import create_app
    from core.jobs import run_build
    from core.storage import Store

    png = b"\x89PNG\r\n\x1a\n" + b"x" * 100
    calls = []

    def fake_fal(room_name, photo):
        calls.append(room_name)
        if "fail" in room_name.lower():
            raise RuntimeError("fal said no")
        return png

    store = Store(tmp_path, {})
    app = create_app(store, lambda job, proj: run_build(store, job, proj, None, fake_fal), demo_match)
    client = TestClient(app)
    files = [("floorPlan", ("plan.png", _jpeg((255, 255, 255)), "image/png"))]
    files += [("photos", (f"photo-{i}", _jpeg((40 * i, 100, 150)), "image/jpeg")) for i in range(3)]
    body = client.post("/match", files=files).json()
    assignments = {m["photoId"]: (m["roomId"] or "skip") for m in body["matches"]}
    job = client.post("/build", json={"projectId": body["projectId"], "assignments": assignments}).json()["jobId"]
    s = client.get(f"/build/{job}").json()
    assert s["state"] == "done" and len(calls) == len(set(assignments.values()) - {"skip"})
    assert s["panoramas"] and all(u.startswith("http") and f"/panorama/{job}/" in u for u in s["panoramas"].values())
    one = next(iter(s["panoramas"].values()))
    r = client.get(one[one.index("/panorama/"):])
    assert r.status_code == 200 and r.content == png and r.headers["content-type"] == "image/png"
    assert client.get(f"/panorama/{job}/../model.png").status_code == 404


def test_panoramas_run_alongside_reconstruction(tmp_path):
    """The 360° views start before the slow 3D part, not after it."""
    import threading

    from core.jobs import run_build
    from core.storage import Store

    store = Store(tmp_path, {})
    project = store.project_dir("p1")
    (project / "photos").mkdir(parents=True)
    (project / "photos" / "a.jpg").write_bytes(_jpeg((200, 50, 50)))
    store.write_json(project / "plan.json", DEMO_PLAN)
    room = DEMO_PLAN["rooms"][0]["id"]
    store.job_dir("j1").mkdir(parents=True)
    store.write_json(store.job_dir("j1") / "assignments.json", {"a": room})

    pano_started = threading.Event()
    seen_during_reconstruction = []

    def fake_panorama(name, photo):
        pano_started.set()
        return "https://example.com/pano.jpg"

    def fake_reconstruct(paths):
        seen_during_reconstruction.append(pano_started.wait(timeout=5))
        return None

    run_build(store, "j1", "p1", fake_reconstruct, fake_panorama)
    assert seen_during_reconstruction == [True]
    status = store.get_status("j1")
    assert status["state"] == "done" and status["panoramas"] == {room: "https://example.com/pano.jpg"}


def test_reimagine_endpoint(tmp_path):
    import base64
    from fastapi.testclient import TestClient
    from core.api import create_app
    from core.reimagine import prompt_for
    from core.storage import Store

    store = Store(tmp_path, {})
    seen = {}

    def fake_fal(render, photo, room, notes, same_room=True, furniture=None):
        seen.update(render=render[:3], photo=photo[:3] if photo else None, room=room, notes=notes, same_room=same_room, furniture=furniture)
        return {"image": _jpeg((10, 200, 30)), "unchanged": False}

    url = lambda b: "data:image/jpeg;base64," + base64.b64encode(b).decode()  # noqa: E731
    client = TestClient(create_app(store, lambda j, p: None, demo_match, None, None, fake_fal))
    r = client.post("/reimagine", json={"render": url(_jpeg((200, 200, 200))), "photo": url(_jpeg((90, 80, 70))), "roomName": "Bedroom 2"})
    assert r.status_code == 200, r.text
    assert seen["render"] == b"\xff\xd8\xff" and seen["photo"] == b"\xff\xd8\xff" and seen["room"] == "Bedroom 2"
    img = r.json()["imageUrl"]
    got = client.get(img[img.index("/reimagined/"):])
    assert got.status_code == 200 and got.headers["content-type"] == "image/jpeg" and got.content[:3] == b"\xff\xd8\xff"
    # without a photo it still works; bad input and no fal are refused clearly
    assert client.post("/reimagine", json={"render": url(_jpeg((1, 2, 3)))}).status_code == 200 and seen["photo"] is None
    assert client.post("/reimagine", json={"render": "https://example.com/x.jpg"}).status_code == 400
    assert client.post("/reimagine", json={"render": "data:image/png;base64,bm90IGFuIGltYWdl"}).status_code == 400
    assert client.get("/reimagined/../../etc.jpg").status_code == 404
    assert TestClient(create_app(store, lambda j, p: None, demo_match)).post("/reimagine", json={"render": url(_jpeg((1, 2, 3)))}).status_code == 501
    # the prompt keeps the real room from the photo and the design from the mock-up
    p = prompt_for("Bedroom 2", True, furniture=["a teal velvet sofa, centre left, in the middle distance", "a magenta rug, centre, near"])
    assert p.startswith("The first image is a computer-generated 3D render of a bedroom 2") and "The second image is a real photograph of this bedroom 2" in p
    assert "- a teal velvet sofa, centre left, in the middle distance\n" in p and "Use every piece of furniture" in p
    assert "Keep each piece exactly where it is" in p and "Keep every colour exactly" in p
    assert "another room in the same home" in prompt_for("Hall", True, photo_is_this_room=False)
    assert "came back almost identical" in prompt_for("Hall", False, stronger=True)
    assert "The furniture and objects in the image" not in prompt_for("Hall", False)   # no list, no heading
    client.post("/reimagine", json={"render": url(_jpeg((5, 5, 5))), "roomName": "Lounge", "furniture": ["a white sofa, left, near"]})
    assert seen["furniture"] == ["a white sofa, left, near"]
    # a photo of a room from elsewhere is passed through as such
    client.post("/reimagine", json={"render": url(_jpeg((5, 5, 5))), "photo": url(_jpeg((9, 9, 9))), "roomName": "Hall", "photoIsThisRoom": False})
    assert seen["same_room"] is False and r.json()["unchanged"] is False


def test_reimagine_spots_an_unchanged_result():
    import io as _io
    from PIL import Image, ImageDraw
    from core.reimagine import looks_unchanged

    def pic(shift=0, photo=False):
        im = Image.new("RGB", (480, 320), (225, 222, 215)); d = ImageDraw.Draw(im)
        d.rectangle([60 + shift, 180, 300 + shift, 280], fill=(130, 30, 140))      # a rug
        d.rectangle([320, 120, 460, 230], fill=(240, 240, 240))                    # a sofa
        if photo:   # a "photograph": texture and light falloff everywhere
            import numpy as np
            a = np.asarray(im, dtype=np.float32); h, w = a.shape[:2]
            a = a * np.linspace(0.6, 1.1, w)[None, :, None] + np.random.default_rng(1).normal(0, 18, a.shape)
            im = Image.fromarray(np.clip(a, 0, 255).astype("uint8"))
        b = _io.BytesIO(); im.save(b, "JPEG"); return b.getvalue()
    render = pic()
    assert looks_unchanged(render, pic(shift=2))            # basically the same picture
    assert not looks_unchanged(render, pic(photo=True))     # re-rendered


def test_rooms_are_joined_at_shared_walls():
    from core.plan_tidy import tidy
    # boxes just inside the walls: a living room, and a bathroom below it a wall's thickness away and a bit off
    plan = {"width": 8, "depth": 7, "rooms": [
        {"id": "living", "name": "Living", "x": 0.1, "y": 0.1, "width": 5.8, "depth": 3.8},
        {"id": "bath", "name": "Bath", "x": 0.18, "y": 4.12, "width": 2.0, "depth": 2.0},
        {"id": "bed", "name": "Bed", "x": 6.12, "y": 0.08, "width": 1.9, "depth": 3.85},
    ]}
    t = {r["id"]: r for r in tidy(plan)["rooms"]}
    assert abs(t["living"]["y"] + t["living"]["depth"] - t["bath"]["y"]) < 1e-6        # living and bath share a wall
    assert abs(t["living"]["x"] + t["living"]["width"] - t["bed"]["x"]) < 1e-6         # living and bed share a wall
    assert t["living"]["x"] == t["bath"]["x"] == 0 and t["living"]["y"] == t["bed"]["y"] == 0   # fronts lined up
    # rooms far apart stay apart, and nothing shrinks to nothing
    far = tidy({"width": 20, "depth": 5, "rooms": [{"id": "a", "name": "A", "x": 0, "y": 0, "width": 3, "depth": 3},
                                                     {"id": "b", "name": "B", "x": 10, "y": 0, "width": 3, "depth": 3}]})
    assert far["rooms"][1]["x"] == 10
    # an en suite inside a bedroom's box isn't merged into it
    ens = tidy({"width": 5, "depth": 4, "rooms": [{"id": "bed", "name": "Bed", "x": 0, "y": 0, "width": 5, "depth": 4},
                                                    {"id": "ens", "name": "En suite", "x": 3.5, "y": 0, "width": 1.5, "depth": 2}]})
    assert {r["id"]: r["width"] for r in ens["rooms"]} == {"bed": 5, "ens": 1.5}


def test_scans_are_a_dollhouse():
    from core.assemble import SCAN_CUT_H, scan_mesh
    room = {"id": "r", "name": "Room", "x": 1.0, "y": 1.0, "width": 4.0, "depth": 3.0}
    mesh = scan_mesh(fake_room_scan(4.0, 3.0, height=2.7, furniture=True), room)
    assert mesh is not None
    v = mesh.vertices[np.unique(mesh.faces)]
    assert (v[:, 1] > 0.6).sum() > 100                              # the table survived
    assert v[:, 1].max() <= SCAN_CUT_H + 1e-6                       # no lid
    assert v[:, 0].min() >= 1.0 and v[:, 0].max() <= 5.0            # nothing outside the room
    assert v[:, 2].min() >= 1.0 and v[:, 2].max() <= 4.0


def test_fixtures_from_the_plan():
    raw = {"plan": {"rooms": [
        {"name": "Studio", "box_2d": [0, 0, 600, 1000], "width_m": 6, "depth_m": 4.5},
        {"name": "Bathroom", "box_2d": [650, 200, 900, 600], "width_m": 2.4, "depth_m": 1.9},
        {"name": "Entrance hall", "box_2d": [650, 620, 900, 800], "width_m": 1.08, "depth_m": 1.9},
    ], "fixtures": [
        {"type": "kitchen_run", "room": "Studio", "box_2d": [520, 0, 600, 500]},
        {"type": "shower", "room": "Bathroom", "box_2d": [650, 200, 900, 330]},
        {"type": "wc", "room": "bathroom", "box_2d": [800, 520, 900, 600]},
        {"type": "jacuzzi", "room": "Bathroom", "box_2d": [650, 200, 900, 330]},     # not a type we know
        {"type": "basin", "room": "Bathroom", "box_2d": "here"},                       # no box
    ]}, "photos": []}
    plan = normalize_layout(raw, [])["plan"]
    fx = plan["fixtures"]
    assert [f["type"] for f in fx] == ["kitchen_run", "shower", "wc"]
    ids = {r["name"]: r["id"] for r in plan["rooms"]}
    assert fx[1]["room"] == ids["Bathroom"] and fx[2]["room"] == ids["Bathroom"]
    shower = fx[1]; bath = next(r for r in plan["rooms"] if r["name"] == "Bathroom")
    # same frame as the rooms: the shower is inside the bathroom, in its left-hand end
    assert bath["x"] - 0.05 <= shower["x"] and shower["x"] + shower["width"] <= bath["x"] + bath["width"] + 0.05
    assert bath["y"] - 0.05 <= shower["y"] and shower["y"] + shower["depth"] <= bath["y"] + bath["depth"] + 0.05
    assert shower["x"] - bath["x"] < 0.1
    assert "Entrance hall" in ids


def _moge_scene(opengl=True, W=640, H=480):
    """A camera looking at a back wall 5 m away with a box 2 m away in the middle, as a point cloud."""
    fx = 0.8
    fy = fx * W / H
    u, v = np.meshgrid(np.linspace(0.005, 0.995, 200), np.linspace(0.005, 0.995, 150))
    z = np.where((abs(u - 0.5) < 0.1) & (abs(v - 0.5) < 0.1), 2.0, 5.0)
    pts = np.stack([(u - 0.5) * z / fx, (v - 0.5) * z / fy, z], -1).reshape(-1, 3)
    keep = np.random.default_rng(0).random(len(pts)) > 0.2       # some pixels masked out
    pts = pts[keep]
    if opengl:
        pts = pts * np.array([1.0, -1.0, -1.0])
    return pts, (fx, fy, 0.5, 0.5), W, H


@pytest.mark.parametrize("opengl", [True, False])
def test_moge_points_project_to_tour_depth(opengl):
    from core.depth_fal import points_to_inverse_depth

    pts, (fx, fy, cx, cy), W, H = _moge_scene(opengl)
    inv = points_to_inverse_depth(pts, fx, fy, cx, cy, W, H)
    h, w = inv.shape
    assert w <= 384 and abs(w / h - W / H) < 0.05 and (inv > 0).all()
    assert abs(inv[h // 2, w // 2] - 0.5) < 0.02  # the box, 2 m away
    assert abs(inv[2, 2] - 0.2) < 0.02            # the wall, 5 m away
    with pytest.raises(ValueError):                # points that miss the picture: a wrong projection
        points_to_inverse_depth(pts + np.array([50.0, 0, 0]) * (-1 if opengl else 1), fx, fy, cx, cy, W, H)


def test_moge_depth_through_fake_fal(monkeypatch):
    import types

    import httpx
    from core import depth_fal

    pts, (fx, fy, cx, cy), W, H = _moge_scene()
    ply = trimesh.PointCloud(pts).export(file_type="ply")
    seen = {}
    fake = types.SimpleNamespace(
        upload=lambda data, content_type: seen.setdefault("upload", (len(data), content_type)) and "https://fal.test/in.jpg",
        subscribe=lambda model, arguments, client_timeout: seen.setdefault("args", (model, arguments)) and {
            "point_cloud": {"url": "https://fal.test/pc.ply"}, "fov_x": 64.0,
            "intrinsics": [[fx, 0, cx], [0, fy, cy], [0, 0, 1]]},
    )
    monkeypatch.setitem(sys.modules, "fal_client", fake)
    monkeypatch.setattr(httpx, "get", lambda url, **kw: types.SimpleNamespace(content=ply, raise_for_status=lambda: None))
    buf = io.BytesIO()
    Image.new("RGB", (W, H), (120, 110, 100)).save(buf, "JPEG")
    png = depth_fal.make_moge_depth()(buf.getvalue())
    assert seen["upload"][1] == "image/jpeg"
    assert seen["args"][0] == "microsoft/moge-2" and seen["args"][1]["export_ply"] is True
    rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.int64)
    assert rgb.shape == (288, 384, 3)
    d = rgb[..., 0] * 256 + rgb[..., 1]                 # the tour's 16-bit packing
    assert d[144, 192] > d[10, 10]                      # near is high


def test_depth_falls_back_to_depth_anything(monkeypatch):
    from core.depth_fal import make_depth_fn

    def broken(jpeg):
        raise RuntimeError("fal is down")

    assert make_depth_fn(lambda j: b"local", moge=broken)(b"x") == b"local"
    assert make_depth_fn(lambda j: b"local", moge=lambda j: b"moge")(b"x") == b"moge"
    monkeypatch.delenv("FAL_KEY", raising=False)
    local = lambda j: b"local"  # noqa: E731
    assert make_depth_fn(local) is local                # no fal key: just Depth Anything
    with pytest.raises(RuntimeError):                   # and no fallback to hide the error behind
        make_depth_fn(None, moge=broken)(b"x")


def test_reimagine_falls_back_when_the_first_model_changes_nothing():
    from core.reimagine import arguments_for, reimagine_with

    render = _jpeg((200, 200, 200))
    redone = _jpeg((90, 60, 40))
    calls = []

    def call(model, args):
        calls.append((model, sorted(args)))
        return render if "nano" in model else redone   # the editing model sends the mock-up straight back

    prompts = {"full": "full", "stronger": "stronger", "short": "short"}
    out = reimagine_with(call, render, ["u1"], ["fal-ai/nano-banana/edit", "fal-ai/flux/dev/image-to-image"], prompts)
    assert out["model"] == "fal-ai/flux/dev/image-to-image" and out["unchanged"] is False and out["image"] == redone
    assert [c[0] for c in calls] == ["fal-ai/nano-banana/edit", "fal-ai/nano-banana/edit", "fal-ai/flux/dev/image-to-image"]
    # each kind of model gets the arguments it takes
    assert "image_urls" in arguments_for("fal-ai/nano-banana/edit", ["a", "b"], "p", "s")
    i2i = arguments_for("fal-ai/flux/dev/image-to-image", ["a", "b"], "p", "s")
    assert i2i["image_url"] == "a" and i2i["prompt"] == "s" and 0.4 < i2i["strength"] < 0.8
    # every model unchanged: the result says so; a model that errors is skipped
    def broken(model, args):
        if "flux" in model:
            raise RuntimeError("not available")
        return render
    out = reimagine_with(broken, render, ["u1"], ["fal-ai/nano-banana/edit", "fal-ai/flux/dev/image-to-image"], prompts)
    assert out["unchanged"] is True and out["model"] == "fal-ai/nano-banana/edit"


def test_reimagine_stays_inside_its_time_budget():
    from core.reimagine import reimagine_with

    render, now = _jpeg((200, 200, 200)), [0.0]
    prompts = {"full": "full", "stronger": "stronger", "short": "short"}

    def slow(model, args):   # each try takes 80 s and sends the mock-up back unchanged
        now[0] += 80
        return render
    out = reimagine_with(slow, render, ["u1"], ["a/edit", "b/image-to-image"], prompts, deadline=170, clock=lambda: now[0])
    assert out["unchanged"] is True and now[0] == 160        # two tries, then no time to start a third
    now[0] = 0.0

    def stuck(model, args):
        now[0] += 160
        raise RuntimeError("timed out")
    with pytest.raises(TimeoutError):
        reimagine_with(stuck, render, ["u1"], ["a/edit", "b/image-to-image"], prompts, deadline=170, clock=lambda: now[0])


def test_gemini_reimagine_uses_shared_deadline_for_call_timeouts(monkeypatch):
    from google import genai
    from core import reimagine

    now = [1000.0]
    timeouts = []

    class FakeClient:
        def __init__(self, **kwargs):
            self.models = self

        def generate_content(self, **kwargs):
            timeouts.append(kwargs["config"].http_options.timeout)
            now[0] += 100
            return object()

    monkeypatch.setattr(genai, "Client", FakeClient)
    monkeypatch.setattr(reimagine.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(reimagine, "first_inline_image", lambda response: b"image")
    monkeypatch.setattr(reimagine, "to_jpeg", lambda image: image)
    unchanged = iter([True, False])
    monkeypatch.setattr(reimagine, "looks_unchanged", lambda render, image: next(unchanged))
    run_with_fake_clock = reimagine.reimagine_with
    monkeypatch.setattr(reimagine, "reimagine_with", lambda call, render, urls, models, prompts, deadline=None:
                        run_with_fake_clock(call, render, urls, models, prompts, deadline=deadline, clock=lambda: now[0]))

    result = reimagine.make_google_reimagine(model="first", timeout_s=120)(_jpeg((1, 2, 3)), None, "room")
    assert result["model"] == "first"
    assert timeouts == [120_000, 85_000]

    def call_with_exhausted_budget(call, render, urls, models, prompts, deadline=None):
        now[0] = deadline - 4
        return call(models[0], {"prompt": prompts["full"]})

    monkeypatch.setattr(reimagine, "reimagine_with", call_with_exhausted_budget)
    with pytest.raises(TimeoutError, match="Google took too long to reimagine the room"):
        reimagine.make_google_reimagine(model="first", timeout_s=120)(_jpeg((1, 2, 3)), None, "room")


@pytest.mark.parametrize("message", [
    "Fal took too long to reimagine the room. Please try again.",
    "Google took too long to reimagine the room. Please try again.",
])
def test_reimagine_endpoint_maps_provider_timeout(tmp_path, message):
    import base64

    from fastapi.testclient import TestClient
    from core.api import create_app
    from core.storage import Store

    def too_long(*a):
        raise TimeoutError(message)
    client = TestClient(create_app(Store(tmp_path, {}), lambda j, p: None, demo_match, reimagine_fn=too_long))
    data = "data:image/jpeg;base64," + base64.b64encode(_jpeg((1, 2, 3))).decode()
    r = client.post("/reimagine", json={"render": data})
    assert r.status_code == 504 and r.json()["detail"] == message


def test_reimagine_endpoint_says_when_fal_refuses_the_key(tmp_path):
    import base64

    import httpx
    from fastapi.testclient import TestClient
    from core.api import create_app
    from core.storage import Store

    def refused(*a):
        req = httpx.Request("POST", "https://rest.fal.ai/storage/auth/token")
        raise httpx.HTTPStatusError("401", request=req, response=httpx.Response(401, request=req))
    client = TestClient(create_app(Store(tmp_path, {}), lambda j, p: None, demo_match, reimagine_fn=refused))
    data = "data:image/jpeg;base64," + base64.b64encode(_jpeg((1, 2, 3))).decode()
    r = client.post("/reimagine", json={"render": data})
    assert r.status_code == 502 and "FAL_KEY" in r.json()["detail"]


def test_fal_reimagine_through_fake_fal(monkeypatch):
    import types

    import httpx
    from core import reimagine

    render, redone, seen = _jpeg((200, 200, 200)), _jpeg((90, 60, 40)), []
    fake = types.SimpleNamespace(
        upload=lambda data, content_type: f"https://fal.test/{len(seen)}.jpg",
        subscribe=lambda model, arguments, client_timeout: seen.append((model, arguments, client_timeout)) or {"images": [{"url": "https://fal.test/out.jpg"}]},
    )
    monkeypatch.setitem(sys.modules, "fal_client", fake)
    monkeypatch.setattr(httpx, "get", lambda url, **kw: types.SimpleNamespace(content=redone, raise_for_status=lambda: None))
    monkeypatch.delenv("FAL_REIMAGINE_MODEL", raising=False)
    out = reimagine.make_fal_reimagine(budget=100)(render, render, "Kitchen", furniture=["a white island, in the centre, in the foreground"])
    assert out == {"image": redone, "unchanged": False, "model": reimagine.DEFAULT_MODEL}
    model, args, timeout = seen[0]
    assert len(args["image_urls"]) == 2 and "a white island" in args["prompt"] and 0 < timeout <= 100


def test_transparent_floor_plan_is_put_on_white_paper():
    """Agents' PNG plans often have a see-through background; it must reach the model as paper, not black."""
    from core.images import prepare_floor_plan

    for mode, ink in (("LA", (0, 255)), ("RGBA", (0, 0, 0, 255))):
        img = Image.new(mode, (200, 100), (0,) * len(ink))  # fully transparent sheet
        for x in range(20, 180):
            img.putpixel((x, 50), ink)  # one black wall
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        jpeg, media = prepare_floor_plan(buf.getvalue(), "plan.png", "image/png")
        out = np.asarray(Image.open(io.BytesIO(jpeg)).convert("L"))
        assert media == "image/jpeg"
        assert out[10, 100] > 240, mode  # paper is white
        assert out[50, 100] < 60, mode  # the wall is still dark


def test_rooms_boxed_by_their_captions_are_brought_together():
    # a 2 x 2 grid of 4 m rooms on an 8 m sheet, but the boxes are only round the names in the middle of each room
    def room(name, cx, cy):
        return {"name": name, "box_2d": [cy - 40, cx - 60, cy + 40, cx + 60], "width_m": 4, "depth_m": 4}
    raw = {"plan": {"rooms": [room("Kitchen", 250, 250), room("Living room", 750, 250), room("Bedroom 1", 250, 750), room("Bedroom 2", 750, 750)]}, "photos": []}
    plan = normalize(raw, [])["plan"]
    assert plan["width"] < 9 and plan["depth"] < 9, plan
    assert all(abs(r["width"] - 4) < 0.3 and abs(r["depth"] - 4) < 0.3 for r in plan["rooms"]), plan["rooms"]


def test_rooms_boxed_properly_are_left_where_they_are():
    def room(name, x, y):
        return {"name": name, "box_2d": [y, x, y + 480, x + 480], "width_m": 4, "depth_m": 4}
    raw = {"plan": {"rooms": [room("Kitchen", 10, 10), room("Living room", 510, 10), room("Bedroom 1", 10, 510), room("Bedroom 2", 510, 510)]}, "photos": []}
    rooms = {r["id"]: r for r in normalize(raw, [])["plan"]["rooms"]}
    assert abs(rooms["living-room"]["x"] - 4.1) < 0.3 and abs(rooms["bedroom-2"]["y"] - 4.1) < 0.3, rooms


def test_a_row_of_captioned_rooms_keeps_its_depth():
    # names boxed in the middle of three 4 m rooms side by side: closing the gaps across must not flatten the row
    def room(name, cx):
        return {"name": name, "box_2d": [440, cx - 30, 560, cx + 30], "width_m": 4, "depth_m": 4}
    rooms = normalize({"plan": {"rooms": [room("Kitchen", 150), room("Living room", 500), room("Bedroom", 850)]}, "photos": []}, [])["plan"]["rooms"]
    assert len(rooms) == 3 and all(abs(r["depth"] - 4) < 0.3 for r in rooms), rooms


def test_storeys_drawn_far_apart_keep_their_boxes():
    def room(name, x, y, floor):
        return {"name": name, "box_2d": [y, x, y + 150, x + 150], "width_m": 4, "depth_m": 4, "floor": floor}
    raw = {"plan": {"rooms": [room("Kitchen", 10, 10, 0), room("Living room", 160, 10, 0), room("Bedroom 1", 690, 840, 1), room("Bedroom 2", 840, 840, 1)]}, "photos": []}
    rooms = {r["id"]: r for r in normalize(raw, [])["plan"]["rooms"]}
    assert rooms["kitchen"]["box"] == [0.01, 0.01, 0.16, 0.16] and rooms["bedroom-2"]["box"] == [0.84, 0.84, 0.99, 0.99], rooms


def test_rooms_without_a_floor_count_as_ground_floor():
    # two dense pairs far apart on one storey: the same plan whether or not the model wrote floor 0 on all of them
    def room(name, x, y, **floor):
        return {"name": name, "box_2d": [y - 15, x - 30, y + 15, x + 30], "width_m": 4, "depth_m": 4, **floor}
    def plan(**floor):
        rooms = [room("Kitchen", 120, 120, floor=0), room("Hall", 240, 120, floor=0), room("Bedroom 1", 760, 880, **floor), room("Bedroom 2", 880, 880, **floor)]
        return [{k: v for k, v in r.items() if k != "floor"} for r in normalize({"plan": {"rooms": rooms}, "photos": []}, [])["plan"]["rooms"]]
    assert plan() == plan(floor=0)


def test_captioned_rooms_near_the_edge_of_the_sheet_keep_their_size():
    def room(name, cx, cy):
        return {"name": name, "box_2d": [cy - 60, cx - 30, cy + 60, cx + 30], "width_m": 4, "depth_m": 4}
    for spots in ([(150, 150), (500, 150), (850, 150)], [(150, 150), (850, 150), (150, 850), (850, 850)]):
        raw = {"plan": {"rooms": [room(f"Room {i}", *at) for i, at in enumerate(spots)]}, "photos": []}
        rooms = normalize(raw, [])["plan"]["rooms"]
        assert all(abs(r["width"] - 4) < 0.5 and abs(r["depth"] - 4) < 0.5 for r in rooms), rooms
        assert all(0 <= v <= 1 for r in rooms for v in r["box"]), rooms


def test_well_boxed_storey_does_not_hide_a_scattered_storey():
    # Ground floor: 4 well-boxed 5 x 5 m rooms in a tight 2 x 2 grid (100 m^2 filling 100 m^2).
    # First floor: 3 caption-boxed 3 x 3 m rooms scattered 8.5 m apart (27 m^2 across 132 m^2).
    # Combined coverage is 127 / 232 = 55% (>= 50%), so a sheet-wide check alone misses the first floor.
    ground = [
        {"name": "Kitchen", "box_2d": [50, 50, 250, 250], "width_m": 5, "depth_m": 5, "floor": 0},
        {"name": "Living room", "box_2d": [50, 250, 250, 450], "width_m": 5, "depth_m": 5, "floor": 0},
        {"name": "Dining room", "box_2d": [250, 50, 450, 250], "width_m": 5, "depth_m": 5, "floor": 0},
        {"name": "Study", "box_2d": [250, 250, 450, 450], "width_m": 5, "depth_m": 5, "floor": 0},
    ]
    first = [
        {"name": "Bedroom 1", "box_2d": [105, 560, 135, 600], "width_m": 3, "depth_m": 3, "floor": 1},
        {"name": "Bedroom 2", "box_2d": [105, 900, 135, 940], "width_m": 3, "depth_m": 3, "floor": 1},
        {"name": "Bedroom 3", "box_2d": [445, 560, 475, 600], "width_m": 3, "depth_m": 3, "floor": 1},
    ]
    rooms = {r["id"]: r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"]}
    # Ground floor keeps its boxes and 5 x 5 m dimensions untouched
    assert rooms["kitchen"]["box"] == [0.05, 0.05, 0.25, 0.25], rooms["kitchen"]
    assert all(abs(rooms[k]["width"] - 5) < 0.3 and abs(rooms[k]["depth"] - 5) < 0.3 for k in ("kitchen", "living-room", "dining-room", "study"))
    # First floor rooms are brought together at their written 3 x 3 m size
    f1 = [rooms[k] for k in ("bedroom-1", "bedroom-2", "bedroom-3")]
    assert all(abs(r["width"] - 3) < 0.3 and abs(r["depth"] - 3) < 0.3 for r in f1), f1
    span_x = max(r["x"] + r["width"] for r in f1) - min(r["x"] for r in f1)
    span_y = max(r["y"] + r["depth"] for r in f1) - min(r["y"] for r in f1)
    assert span_x < 7.0 and span_y < 7.0, (span_x, span_y, f1)


def test_caption_boxed_storey_expands_when_other_storey_sets_sheet_scale():
    # Ground floor: 4 well-boxed 4 x 4 m rooms (sets true sheet scale 20 m x 20 m).
    # First floor: 3 caption-boxed 4 x 4 m rooms already centered at true room spacing (200 units = 4 m).
    ground = [
        {"name": "Kitchen", "box_2d": [50, 50, 250, 250], "width_m": 4, "depth_m": 4, "floor": 0},
        {"name": "Living room", "box_2d": [50, 250, 250, 450], "width_m": 4, "depth_m": 4, "floor": 0},
        {"name": "Dining room", "box_2d": [250, 50, 450, 250], "width_m": 4, "depth_m": 4, "floor": 0},
        {"name": "Study", "box_2d": [250, 250, 450, 450], "width_m": 4, "depth_m": 4, "floor": 0},
    ]
    first = [
        {"name": "Bedroom 1", "box_2d": [130, 620, 170, 680], "width_m": 4, "depth_m": 4, "floor": 1},
        {"name": "Bedroom 2", "box_2d": [130, 820, 170, 880], "width_m": 4, "depth_m": 4, "floor": 1},
        {"name": "Bedroom 3", "box_2d": [330, 620, 370, 680], "width_m": 4, "depth_m": 4, "floor": 1},
    ]
    rooms = {r["id"]: r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"]}
    assert rooms["kitchen"]["box"] == [0.05, 0.05, 0.25, 0.25]
    f1 = [rooms[k] for k in ("bedroom-1", "bedroom-2", "bedroom-3")]
    assert all(abs(r["width"] - 4) < 0.3 and abs(r["depth"] - 4) < 0.3 for r in f1), f1


def test_two_scattered_storeys_with_different_spacing_both_close_up():
    # Ground floor captions are 150 units apart; first floor captions are 300 units apart (wider scatter).
    # Whole-sheet shrink stops when the ground floor meets, then per-storey repair closes the first floor too.
    def cap(name, cx, cy, floor):
        return {"name": name, "box_2d": [cy - 20, cx - 25, cy + 20, cx + 25], "width_m": 4, "depth_m": 4, "floor": floor}
    rooms_in = [
        cap("Kitchen", 120, 150, 0), cap("Living room", 270, 150, 0), cap("Dining room", 120, 300, 0),
        cap("Bedroom 1", 600, 150, 1), cap("Bedroom 2", 900, 150, 1), cap("Bedroom 3", 600, 450, 1),
    ]
    rooms = {r["id"]: r for r in normalize({"plan": {"rooms": rooms_in}, "photos": []}, [])["plan"]["rooms"]}
    for ids in (("kitchen", "living-room", "dining-room"), ("bedroom-1", "bedroom-2", "bedroom-3")):
        grp = [rooms[k] for k in ids]
        assert all(abs(r["width"] - 4) < 0.4 and abs(r["depth"] - 4) < 0.4 for r in grp), grp
        span_x = max(r["x"] + r["width"] for r in grp) - min(r["x"] for r in grp)
        span_y = max(r["y"] + r["depth"] for r in grp) - min(r["y"] for r in grp)
        assert span_x < 9.0 and span_y < 9.0, (ids, span_x, span_y, grp)


def test_well_boxed_sparse_storey_stays_where_it_is_drawn():
    def room(name, x, y, size, floor):
        return {"name": name, "box_2d": [y, x, y + size * 40, x + size * 40], "width_m": size, "depth_m": size, "floor": floor}
    ground = [room("Kitchen", 50, 50, 5, 0), room("Living room", 250, 50, 5, 0), room("Dining room", 50, 250, 5, 0), room("Study", 250, 250, 5, 0)]
    first = [room("Bedroom 1", 560, 50, 3, 1), room("Bedroom 2", 860, 50, 3, 1), room("Bedroom 3", 560, 350, 3, 1)]
    rooms = {r["id"]: r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"]}
    assert rooms["bedroom-1"]["box"] == [0.56, 0.05, 0.68, 0.17] and rooms["bedroom-2"]["box"] == [0.86, 0.05, 0.98, 0.17], rooms


def test_fixtures_move_with_the_rooms_of_a_scattered_storey():
    def room(name, x, y, w, d, size, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": size, "depth_m": size, "floor": floor}
    ground = [room("Kitchen", 50, 50, 200, 200, 5, 0), room("Living room", 250, 50, 200, 200, 5, 0),
              room("Dining room", 50, 250, 200, 200, 5, 0), room("Study", 250, 250, 200, 200, 5, 0)]
    first = [room("Bedroom 1", 560, 105, 40, 30, 3, 1), room("Bathroom", 900, 105, 40, 30, 3, 1), room("Bedroom 2", 560, 445, 40, 30, 3, 1)]
    fixtures = [{"type": "bath", "room": "Bathroom", "box_2d": [90, 930, 120, 970]}, {"type": "bed", "room": "Bedroom 2", "box_2d": [440, 550, 500, 600]},
                {"type": "island", "room": "Kitchen", "box_2d": [120, 120, 160, 200]}]
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]
    rooms = {r["id"]: r for r in plan["rooms"]}
    for f in plan["fixtures"]:
        r, cx, cy = rooms[f["room"]], f["x"] + f["width"] / 2, f["y"] + f["depth"] / 2
        assert r["x"] < cx < r["x"] + r["width"] and r["y"] < cy < r["y"] + r["depth"], (f, r)


def test_an_expanded_storey_stays_off_the_other_storeys():
    # upstairs names written near the gap between the drawings: at full size the rooms would reach over the ground floor
    def room(name, x, y, w, d, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": 4, "depth_m": 4, "floor": floor}
    ground = [room("Kitchen", 50, 50, 200, 200, 0), room("Living room", 250, 50, 200, 200, 0), room("Dining room", 50, 250, 200, 200, 0), room("Study", 250, 250, 200, 200, 0)]
    first = [room("Bedroom 1", 470, 130, 60, 40, 1), room("Bathroom", 670, 130, 60, 40, 1), room("Bedroom 2", 470, 330, 60, 40, 1)]
    bath = {"type": "bath", "room": "Bathroom", "box_2d": [130, 680, 160, 720]}
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [bath]}, "photos": []}, [])["plan"]
    up, down = ([r for r in plan["rooms"] if r["floor"] == n] for n in (1, 0))
    assert all(abs(r["width"] - 4) < 0.3 and abs(r["depth"] - 4) < 0.3 for r in plan["rooms"]), plan["rooms"]
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]
    f, r = plan["fixtures"][0], next(r for r in up if r["id"] == "bathroom")
    assert r["x"] < f["x"] + f["width"] / 2 < r["x"] + r["width"], (f, r)
    bx, by = (f["box"][0] + f["box"][2]) / 2, (f["box"][1] + f["box"][3]) / 2
    assert r["box"][0] < bx < r["box"][2] and r["box"][1] < by < r["box"][3], (f, r)


def test_fixture_box_moved_off_sheet_is_shifted_inside_sheet():
    def room(name, x, y, w, d, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": 4, "depth_m": 4, "floor": floor}

    ground = [room("Kitchen", 50, 50, 450, 450, 0), room("Living room", 500, 50, 450, 450, 0),
              room("Dining room", 50, 500, 450, 450, 0), room("Study", 500, 500, 450, 450, 0)]
    first = [room("Bedroom 1", 100, 100, 60, 40, 1), room("Bathroom", 750, 100, 60, 40, 1),
             room("Bedroom 2", 100, 750, 60, 40, 1)]
    bath = {"type": "bath", "room": "Bathroom", "box_2d": [102, 752, 138, 808]}

    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [bath]}, "photos": []}, [])["plan"]
    fixture = plan["fixtures"][0]

    box = fixture["box"]
    assert all(0 <= value <= 1 for value in box)
    assert all(key in fixture for key in ("x", "y", "width", "depth"))
    assert fixture["width"] > 0 and fixture["depth"] > 0
    kitchen = next(room for room in plan["rooms"] if room["id"] == "kitchen")
    scale_x = kitchen["width"] / (kitchen["box"][2] - kitchen["box"][0])
    scale_y = kitchen["depth"] / (kitchen["box"][3] - kitchen["box"][1])
    assert abs((box[2] - box[0]) - fixture["width"] / scale_x) < 0.001
    assert abs((box[3] - box[1]) - fixture["depth"] / scale_y) < 0.001


def test_storeys_stay_apart_when_the_whole_sheet_is_brought_together():
    def room(name, y0, x0, y1, x1, floor):
        return {"name": name, "box_2d": [y0, x0, y1, x1], "width_m": 4, "depth_m": 4, "floor": floor}
    rooms_in = [room("Kitchen", 50, 50, 230, 230, 0), room("Living room", 230, 50, 410, 230, 0), room("Dining room", 50, 230, 230, 410, 0), room("Study", 230, 230, 410, 410, 0),
                room("Bedroom 1", 117, 454, 147, 510, 1), room("Bedroom 2", 350, 457, 380, 513, 1), room("Bedroom 3", 166, 736, 196, 792, 1), room("Bathroom", 269, 628, 299, 684, 1)]
    rooms = normalize({"plan": {"rooms": rooms_in}, "photos": []}, [])["plan"]["rooms"]
    up, down = ([r for r in rooms if r["floor"] == n] for n in (1, 0))
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), rooms


def test_a_scattered_storey_with_wide_shallow_captions_is_brought_together():
    # upstairs names run the full width of each 3 m room but only about half its depth
    def room(name, x, y, w, d, size, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": size, "depth_m": size, "floor": floor}
    ground = [room("Kitchen", 50, 50, 200, 200, 5, 0), room("Living room", 250, 50, 200, 200, 5, 0),
              room("Dining room", 50, 250, 200, 200, 5, 0), room("Study", 250, 250, 200, 200, 5, 0)]
    first = [room("Bedroom 1", 520, 90, 120, 65, 3, 1), room("Bedroom 2", 860, 90, 120, 65, 3, 1), room("Bedroom 3", 520, 430, 120, 65, 3, 1)]
    rooms = [r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"] if r["floor"] == 1]
    assert all(abs(r["width"] - 3) < 0.3 and abs(r["depth"] - 3) < 0.3 for r in rooms), rooms
    assert max(r["x"] + r["width"] for r in rooms) - min(r["x"] for r in rooms) < 7 and max(r["y"] + r["depth"] for r in rooms) - min(r["y"] for r in rooms) < 7, rooms


def test_a_scattered_storey_with_wide_and_tall_captions_is_brought_together():
    # half the upstairs names run across their 3 m rooms and half run down them: neither side looks short on its own
    def room(name, x, y, w, d, size, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": size, "depth_m": size, "floor": floor}
    ground = [room("Kitchen", 50, 50, 200, 200, 5, 0), room("Living room", 250, 50, 200, 200, 5, 0),
              room("Dining room", 50, 250, 200, 200, 5, 0), room("Study", 250, 250, 200, 200, 5, 0)]
    first = [room("Bedroom 1", 520, 90, 120, 54, 3, 1), room("Bedroom 2", 860, 90, 54, 120, 3, 1),
             room("Bedroom 3", 520, 430, 54, 120, 3, 1), room("Bedroom 4", 860, 430, 120, 54, 3, 1)]
    rooms = [r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"] if r["floor"] == 1]
    assert all(abs(r["width"] - 3) < 0.3 and abs(r["depth"] - 3) < 0.3 for r in rooms), rooms
    assert max(r["x"] + r["width"] for r in rooms) - min(r["x"] for r in rooms) < 7 and max(r["y"] + r["depth"] for r in rooms) - min(r["y"] for r in rooms) < 7, rooms


@pytest.mark.parametrize("label", [{"room": "Bedroom 2"}, {}])
@pytest.mark.parametrize("scale", [0.7, 0.6])
def test_a_storey_outlined_at_a_smaller_scale_keeps_its_gaps(scale, label):
    # upstairs is outlined room by room, only drawn smaller than the ground floor: its rooms keep their written
    # sizes, a 1 m gap isn't shrunk below plan_tidy's 0.6 m threshold, fixtures stay in their rooms, and the
    # grown storey stays clear of the ground floor
    def room(name, x, y, w, d, floor, left, k, sized=True):
        r = {"name": name, "box_2d": [60 + y * k, left + x * k, 60 + (y + d) * k, left + (x + w) * k], "floor": floor}
        if sized:
            r["width_m"], r["depth_m"] = w, d
        return r
    ground = [room("Kitchen", 0, 0, 5, 5, 0, 50, 40), room("Living room", 5, 0, 5, 5, 0, 50, 40),
              room("Dining room", 0, 5, 5, 5, 0, 50, 40), room("Study", 5, 5, 5, 5, 0, 50, 40)]
    k = 40 * scale
    first = [room("Bedroom 1", 0, 0, 4, 3, 1, 520, k), room("Bedroom 2", 5, 0, 3, 2.5, 1, 520, k),
             room("Bedroom 3", 0, 4, 3, 2.5, 1, 520, k), room("Landing", 3, 4, 2, 2.5, 1, 520, k, sized=False)]
    bed = {"type": "bed", **label, "box_2d": [60 + 0.3 * k, 520 + 5.5 * k, 60 + 2.3 * k, 520 + 7.5 * k]}
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [bed]}, "photos": []}, [])["plan"]
    r = {x["name"]: x for x in plan["rooms"]}
    one, two, three, landing = r["Bedroom 1"], r["Bedroom 2"], r["Bedroom 3"], r["Landing"]
    assert abs(one["width"] - 4) < 0.2 and abs(one["depth"] - 3) < 0.2, one
    assert abs(two["width"] - 3) < 0.2 and abs(two["depth"] - 2.5) < 0.2, two
    assert abs(three["width"] - 3) < 0.2 and abs(three["depth"] - 2.5) < 0.2, three
    assert abs(landing["width"] - 2) < 0.2 and abs(landing["depth"] - 2.5) < 0.2, landing
    assert two["x"] - one["x"] - one["width"] > 0.8 and three["y"] - one["y"] - one["depth"] > 0.8, r
    up, down = ([x for x in plan["rooms"] if x["floor"] == n] for n in (1, 0))
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]
    f = plan["fixtures"][0]
    assert abs(f["width"] - 2) < 0.2 and abs(f["depth"] - 2) < 0.2, f
    assert two["x"] < f["x"] + f["width"] / 2 < two["x"] + two["width"] and two["y"] < f["y"] + f["depth"] / 2 < two["y"] + two["depth"], (f, two)


def test_equal_room_count_storeys_at_different_scales_both_keep_their_written_sizes():
    def room(name, x, y, w, d, floor, left, k):
        return {"name": name, "box_2d": [60 + y * k, left + x * k, 60 + (y + d) * k, left + (x + w) * k], "width_m": w, "depth_m": d, "floor": floor}
    ground = [room("Kitchen", 0, 0, 5, 4, 0, 40, 40), room("Living room", 5, 0, 4, 4, 0, 40, 40), room("Dining room", 0, 4, 3, 3, 0, 40, 40)]
    first = [room("Bedroom 1", 0, 0, 4, 3, 1, 520, 24), room("Bedroom 2", 4, 0, 3, 3, 1, 520, 24), room("Bathroom", 0, 3, 2, 2.5, 1, 520, 24)]
    plan = normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]
    r = {x["name"]: x for x in plan["rooms"]}
    for name, w, d in [("Kitchen", 5, 4), ("Living room", 4, 4), ("Dining room", 3, 3), ("Bedroom 1", 4, 3), ("Bedroom 2", 3, 3), ("Bathroom", 2, 2.5)]:
        assert abs(r[name]["width"] - w) < 0.25 and abs(r[name]["depth"] - d) < 0.25, (name, r[name])
    up, down = ([x for x in plan["rooms"] if x["floor"] == n] for n in (1, 0))
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]


def test_same_sized_captions_on_same_sized_rooms_are_still_names():
    # every room is 3 m square and every name box the same shape: boxes that all fall short alike prove nothing here
    def room(name, x, y, w, d, size, floor):
        return {"name": name, "box_2d": [y, x, y + d, x + w], "width_m": size, "depth_m": size, "floor": floor}
    ground = [room("Kitchen", 50, 50, 200, 200, 5, 0), room("Living room", 250, 50, 200, 200, 5, 0),
              room("Dining room", 50, 250, 200, 200, 5, 0), room("Study", 250, 250, 200, 200, 5, 0)]
    first = [room("Bedroom 1", 520, 90, 70, 65, 3, 1), room("Bedroom 2", 860, 90, 70, 65, 3, 1), room("Bedroom 3", 520, 430, 70, 65, 3, 1)]
    rooms = [r for r in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"] if r["floor"] == 1]
    assert all(abs(r["width"] - 3) < 0.3 and abs(r["depth"] - 3) < 0.3 for r in rooms), rooms
    assert max(r["x"] + r["width"] for r in rooms) - min(r["x"] for r in rooms) < 7 and max(r["y"] + r["depth"] for r in rooms) - min(r["y"] for r in rooms) < 7, rooms


@pytest.mark.parametrize("label", [{"room": "Bedroom 2"}, {}])
@pytest.mark.parametrize("scale", [1.5, 1.7])
def test_a_storey_outlined_at_a_larger_scale_keeps_its_gaps(scale, label):
    # upstairs is outlined at a larger scale than the ground floor: whole-sheet caption repair must not trigger
    # and close real 1 m gaps on either storey; rooms, unsized landing and fixtures keep their true sizes
    def room(name, x, y, w, d, floor, left, k, sized=True):
        r = {"name": name, "box_2d": [60 + y * k, left + x * k, 60 + (y + d) * k, left + (x + w) * k], "floor": floor}
        if sized:
            r["width_m"], r["depth_m"] = w, d
        return r
    ground = [room("Kitchen", 0, 0, 4, 3, 0, 30, 24), room("Living room", 5, 0, 4, 3, 0, 30, 24),
              room("Dining room", 0, 4, 4, 3, 0, 30, 24), room("Study", 5, 4, 4, 3, 0, 30, 24)]
    k = 24 * scale
    first = [room("Bedroom 1", 0, 0, 4, 3, 1, 350, k), room("Bedroom 2", 5, 0, 3, 2.5, 1, 350, k),
             room("Bedroom 3", 0, 4, 3, 2.5, 1, 350, k), room("Landing", 3, 4, 2, 2.5, 1, 350, k, sized=False)]
    bed = {"type": "bed", **label, "box_2d": [60 + 0.3 * k, 350 + 5.5 * k, 60 + 2.3 * k, 350 + 7.5 * k]}
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [bed]}, "photos": []}, [])["plan"]
    r = {x["name"]: x for x in plan["rooms"]}
    kitchen, living = r["Kitchen"], r["Living room"]
    one, two, three, landing = r["Bedroom 1"], r["Bedroom 2"], r["Bedroom 3"], r["Landing"]
    assert abs(one["width"] - 4) < 0.2 and abs(one["depth"] - 3) < 0.2, one
    assert abs(two["width"] - 3) < 0.2 and abs(two["depth"] - 2.5) < 0.2, two
    assert abs(three["width"] - 3) < 0.2 and abs(three["depth"] - 2.5) < 0.2, three
    assert abs(landing["width"] - 2) < 0.2 and abs(landing["depth"] - 2.5) < 0.2, landing
    assert living["x"] - kitchen["x"] - kitchen["width"] > 0.8, r
    assert two["x"] - one["x"] - one["width"] > 0.8 and three["y"] - one["y"] - one["depth"] > 0.8, r
    up, down = ([x for x in plan["rooms"] if x["floor"] == n] for n in (1, 0))
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]
    f = plan["fixtures"][0]
    assert abs(f["width"] - 2) < 0.2 and abs(f["depth"] - 2) < 0.2, f
    assert two["x"] < f["x"] + f["width"] / 2 < two["x"] + two["width"] and two["y"] < f["y"] + f["depth"] / 2 < two["y"] + two["depth"], (f, two)


def test_equal_room_count_storeys_with_larger_scale_keep_their_gaps():
    def room(name, x, y, w, d, floor, left, k):
        return {"name": name, "box_2d": [60 + y * k, left + x * k, 60 + (y + d) * k, left + (x + w) * k], "width_m": w, "depth_m": d, "floor": floor}
    ground = [room("Kitchen", 0, 0, 5, 4, 0, 30, 24), room("Living room", 6, 0, 4, 4, 0, 30, 24), room("Dining room", 0, 5, 3, 3, 0, 30, 24)]
    first = [room("Bedroom 1", 0, 0, 4, 3, 1, 350, 40), room("Bedroom 2", 5, 0, 3, 3, 1, 350, 40), room("Bathroom", 0, 4, 2, 2.5, 1, 350, 40)]
    plan = normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]
    r = {x["name"]: x for x in plan["rooms"]}
    for name, w, d in [("Kitchen", 5, 4), ("Living room", 4, 4), ("Dining room", 3, 3), ("Bedroom 1", 4, 3), ("Bedroom 2", 3, 3), ("Bathroom", 2, 2.5)]:
        assert abs(r[name]["width"] - w) < 0.25 and abs(r[name]["depth"] - d) < 0.25, (name, r[name])
    assert r["Living room"]["x"] - r["Kitchen"]["x"] - r["Kitchen"]["width"] > 0.8, r
    assert r["Bedroom 2"]["x"] - r["Bedroom 1"]["x"] - r["Bedroom 1"]["width"] > 0.8, r
    up, down = ([x for x in plan["rooms"] if x["floor"] == n] for n in (1, 0))
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]


def test_a_sparse_storey_outlined_at_a_smaller_scale_gets_its_written_sizes():
    # upstairs rooms fill under 30 % of the rectangle round them, but nothing on the sheet is a caption
    def room(name, x, y, w, d, floor, left, k):
        return {"name": name, "box_2d": [40 + y * k, left + x * k, 40 + (y + d) * k, left + (x + w) * k], "width_m": w, "depth_m": d, "floor": floor}
    ground = [room("Kitchen", 0, 0, 5, 5, 0, 30, 40), room("Living room", 5, 0, 5, 5, 0, 30, 40), room("Dining room", 0, 5, 5, 5, 0, 30, 40),
              room("Study", 5, 5, 5, 5, 0, 30, 40), room("Hall", 0, 10, 10, 3, 0, 30, 40)]
    first = [room("Bedroom 1", 0, 0, 4, 3, 1, 520, 24), room("Bedroom 2", 10, 0, 3, 3, 1, 520, 24), room("Bathroom", 0, 9, 2, 2.5, 1, 520, 24)]
    r = {x["name"]: x for x in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"]}
    for name, w, d in [("Kitchen", 5, 5), ("Bedroom 1", 4, 3), ("Bedroom 2", 3, 3), ("Bathroom", 2, 2.5)]:
        assert abs(r[name]["width"] - w) < 0.25 and abs(r[name]["depth"] - d) < 0.25, (name, r[name])
    assert abs(r["Bedroom 2"]["x"] - r["Bedroom 1"]["x"] - 10) < 0.3 and abs(r["Bathroom"]["y"] - r["Bedroom 1"]["y"] - 9) < 0.3, r


@pytest.mark.parametrize("k", [20, 28])
def test_an_outlined_storey_keeps_its_gaps_when_another_is_boxed_by_its_names(k):
    # upstairs boxes are round the room names, far apart; downstairs is outlined, with real 1 m gaps and an unsized hall
    def room(name, x, y, w, d, sized=True):
        r = {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "floor": 0}
        return {**r, "width_m": w, "depth_m": d} if sized else r
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 10, x - 10, y + 10, x + 10], "width_m": w, "depth_m": d, "floor": 1}
    ground = [room("Kitchen", 0, 0, 5, 4), room("Living room", 6, 0, 3, 4), room("Dining room", 0, 5, 5, 3), room("Hall", 6, 5, 3, 3, sized=False)]
    first = [name_box("Bedroom 1", 450, 100, 4, 4), name_box("Bedroom 2", 940, 100, 4, 4), name_box("Bathroom", 450, 800, 3, 3)]
    table = {"type": "table", "room": "Dining room", "box_2d": [40 + 6 * k, 30 + 1 * k, 40 + 7 * k, 30 + 3 * k]}
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [table]}, "photos": []}, [])["plan"]
    r = {x["name"]: x for x in plan["rooms"]}
    kitchen, table = r["Kitchen"], plan["fixtures"][0]
    for name, x, y, w, d in [("Living room", 6, 0, 3, 4), ("Dining room", 0, 5, 5, 3), ("Hall", 6, 5, 3, 3)]:
        got = [r[name]["x"] - kitchen["x"], r[name]["y"] - kitchen["y"], r[name]["width"], r[name]["depth"]]
        assert all(abs(a - b) < 0.25 for a, b in zip(got, (x, y, w, d))), (name, got)
    assert abs(table["x"] - kitchen["x"] - 1) < 0.25 and abs(table["y"] - kitchen["y"] - 6) < 0.25 and abs(table["width"] - 2) < 0.2, table
    for name, w, d in [("Bedroom 1", 4, 4), ("Bedroom 2", 4, 4), ("Bathroom", 3, 3)]:
        assert abs(r[name]["width"] - w) < 0.25 and abs(r[name]["depth"] - d) < 0.25, (name, r[name])


@pytest.mark.parametrize("bath_at", [(900, 100), (620, 100), (450, 700), (900, 700)])
@pytest.mark.parametrize("k", [20, 28, 40])
def test_two_rooms_boxed_by_their_names_are_brought_together_beside_an_outlined_storey(k, bath_at):
    def room(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 10, x - 10, y + 10, x + 10], "width_m": w, "depth_m": d, "floor": 1}
    ground = [room("Kitchen", 0, 0, 5, 4), room("Living room", 6, 0, 3, 4), room("Dining room", 0, 5, 5, 3), room("Study", 6, 5, 3, 3)]
    first = [name_box("Bedroom", 450, 100, 4, 4), name_box("Bathroom", *bath_at, 3, 3)]
    r = {x["name"]: x for x in normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]["rooms"]}
    a, b = r["Bedroom"], r["Bathroom"]
    apart = [max(a[p], b[p]) - min(a[p] + a[s], b[p] + b[s]) for p, s in (("x", "width"), ("y", "depth"))]
    assert max(apart) < 0.3, (apart, a, b)
    assert abs(a["width"] - 4) < 0.25 and abs(b["width"] - 3) < 0.25, (a, b)
    assert abs(r["Living room"]["x"] - r["Kitchen"]["x"] - 6) < 0.25 and abs(r["Dining room"]["y"] - r["Kitchen"]["y"] - 5) < 0.25, r


@pytest.mark.parametrize("labelled", [True, False])
@pytest.mark.parametrize("bath_at", [(900, 100), (620, 100), (450, 700), (900, 700)])
@pytest.mark.parametrize("third", [False, True])
def test_drawn_fixtures_keep_their_size_when_rooms_boxed_by_their_names_are_brought_together(third, bath_at, labelled):
    k = 28
    def room(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 10, x - 10, y + 10, x + 10], "width_m": w, "depth_m": d, "floor": 1}
    def fixture(kind, name, x, y, w, d):
        return {"type": kind, "box_2d": [y - d * k / 2, x - w * k / 2, y + d * k / 2, x + w * k / 2], **({"room": name} if labelled else {})}
    ground = [room("Kitchen", 0, 0, 5, 4), room("Living room", 6, 0, 3, 4), room("Dining room", 0, 5, 5, 3), room("Study", 6, 5, 3, 3)]
    first = [name_box("Bedroom", 450, 100, 4, 4), name_box("Bathroom", *bath_at, 3, 3)] + ([name_box("Box room", 700, 400, 3, 3)] if third else [])
    fixtures = [fixture("bed", "Bedroom", 450, 120, 1.5, 2), fixture("bath", "Bathroom", bath_at[0], bath_at[1] + 25, 1.7, 0.7), fixture("basin", "Bathroom", bath_at[0] + 25, bath_at[1] - 25, 0.5, 0.4)]
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]
    rooms = {r["name"]: r for r in plan["rooms"]}
    for f, (name, w, d) in zip(plan["fixtures"], [("Bedroom", 1.5, 2), ("Bathroom", 1.7, 0.7), ("Bathroom", 0.5, 0.4)]):
        r = rooms[name]
        assert abs(f["width"] - w) < 0.05 and abs(f["depth"] - d) < 0.05, f
        assert r["x"] - 0.2 < f["x"] and f["x"] + f["width"] < r["x"] + r["width"] + 0.2, (f, r)
        assert r["y"] - 0.2 < f["y"] and f["y"] + f["depth"] < r["y"] + r["depth"] + 0.2, (f, r)


@pytest.mark.parametrize("labelled", [True, False])
@pytest.mark.parametrize("drawn_at", [1, 1.4])
@pytest.mark.parametrize("name_at", [(-30, 0), (30, 0), (0, -30), (0, 30)])
def test_fixtures_moved_inside_a_room_boxed_by_its_name_do_not_land_on_each_other(name_at, drawn_at, labelled):
    # the name is written off the middle of the bathroom, so its fixtures start out partly outside the walls it is given
    k = 28
    def room(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 10, x - 10, y + 10, x + 10], "width_m": w, "depth_m": d, "floor": 1}
    ground = [room("Kitchen", 0, 0, 5, 4), room("Living room", 6, 0, 3, 4), room("Dining room", 0, 5, 5, 3), room("Study", 6, 5, 3, 3)]
    bx, by, s = 800, 400, k * drawn_at
    first = [name_box("Bedroom", 450, 100, 4, 4), name_box("Bathroom", bx + name_at[0], by + name_at[1], 2.5, 2.5)]
    # a bath, basin and WC round the walls of a 2.5 m bathroom, with 0.1 m or more between them
    fixtures = [{"type": t, "box_2d": [by + y0 * s, bx + x0 * s, by + y1 * s, bx + x1 * s], **({"room": "Bathroom"} if labelled else {})}
                for t, x0, y0, x1, y1 in (("bath", -1.25, -1.25, 0.45, -0.55), ("basin", 0.75, -1.25, 1.25, -0.85), ("wc", -1.25, -0.45, -0.55, -0.05), ("shower", 0.35, 0.35, 1.25, 1.25))]
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]
    r, fs = next(r for r in plan["rooms"] if r["name"] == "Bathroom"), plan["fixtures"]
    assert len(fs) == 4
    for i, a in enumerate(fs):
        assert min(a["width"], a["depth"]) > 0.35, a
        assert r["x"] - 0.2 < a["x"] and a["x"] + a["width"] < r["x"] + r["width"] + 0.2 and r["y"] - 0.2 < a["y"] and a["y"] + a["depth"] < r["y"] + r["depth"] + 0.2, (a, r)
        for b in fs[:i]:
            assert a["x"] >= b["x"] + b["width"] or b["x"] >= a["x"] + a["width"] or a["y"] >= b["y"] + b["depth"] or b["y"] >= a["y"] + a["depth"], (a, b)


@pytest.mark.parametrize("sideways", [False, True])
def test_fixtures_of_a_room_moved_off_the_sheet_stay_apart_on_the_image(sideways):
    # upstairs is written along the sheet's edge, so at full size its bathroom reaches past it
    def turn(b):
        return [b[1], b[0], b[3], b[2]] if sideways else b
    def room(name, x, y, w, d, floor):
        return {"name": name, "box_2d": turn([y, x, y + d, x + w]), "width_m": 4, "depth_m": 4, "floor": floor}
    ground = [room("Kitchen", 50, 50, 450, 450, 0), room("Living room", 500, 50, 450, 450, 0),
              room("Dining room", 50, 500, 450, 450, 0), room("Study", 500, 500, 450, 450, 0)]
    first = [room("Bedroom 1", 100, 100, 60, 40, 1), room("Bathroom", 750, 100, 60, 40, 1), room("Bedroom 2", 100, 750, 60, 40, 1)]
    fixtures = [{"type": t, "room": "Bathroom", "box_2d": turn(b)} for t, b in
                (("bath", [40, 700, 80, 780]), ("basin", [40, 790, 80, 820]), ("wc", [90, 700, 130, 740]), ("shower", [90, 790, 130, 840]))]
    boxes = [f["box"] for f in normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]["fixtures"]]
    assert len(boxes) == 4 and all(0 <= v <= 1 for b in boxes for v in b), boxes
    for i, a in enumerate(boxes):
        for b in boxes[:i]:
            assert a[0] >= b[2] or b[0] >= a[2] or a[1] >= b[3] or b[1] >= a[3], (a, b)


@pytest.mark.parametrize("shift", [(2.5, 0), (-2.5, 0), (0, 2.5), (0, -2.5)])
def test_misplaced_fixture_in_name_boxed_room_does_not_shrink_the_others(shift):
    # one fixture drawn 2.5 m away (e.g. in another room) is labelled with the bathroom:
    # the bathroom's real fixtures must keep their drawn sizes and stay non-overlapping
    k = 28
    def room(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 10, x - 10, y + 10, x + 10], "width_m": w, "depth_m": d, "floor": 1}
    ground = [room("Kitchen", 0, 0, 5, 4), room("Living room", 6, 0, 3, 4), room("Dining room", 0, 5, 5, 3), room("Study", 6, 5, 3, 3)]
    bx, by = 700, 400
    first = [name_box("Bedroom", 450, 100, 4, 4), name_box("Bathroom", bx + 15, by - 10, 2.5, 2.5)]
    real_specs = [("bath", -1.25, -1.25, 0.45, -0.55), ("basin", 0.75, -1.25, 1.25, -0.85), ("wc", -1.25, -0.45, -0.55, -0.05)]
    dx, dy = shift
    fixtures = [
        {"type": t, "room": "Bathroom", "box_2d": [by + y0 * k, bx + x0 * k, by + y1 * k, bx + x1 * k]}
        for t, x0, y0, x1, y1 in real_specs
    ] + [
        {"type": "shower", "room": "Bathroom", "box_2d": [by + (0.35 + dy) * k, bx + (0.35 + dx) * k, by + (1.25 + dy) * k, bx + (1.25 + dx) * k]}
    ]
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]
    r, fs = next(r for r in plan["rooms"] if r["name"] == "Bathroom"), plan["fixtures"]
    assert len(fs) == 4
    real = fs[:3]
    for f, (_, x0, y0, x1, y1) in zip(real, real_specs):
        assert abs(f["width"] - (x1 - x0)) < 0.05 and abs(f["depth"] - (y1 - y0)) < 0.05, f
        assert r["x"] - 0.2 < f["x"] and f["x"] + f["width"] < r["x"] + r["width"] + 0.2, (f, r)
        assert r["y"] - 0.2 < f["y"] and f["y"] + f["depth"] < r["y"] + r["depth"] + 0.2, (f, r)
    for i, a in enumerate(real):
        for b in real[:i]:
            assert a["x"] >= b["x"] + b["width"] or b["x"] >= a["x"] + a["width"] or a["y"] >= b["y"] + b["depth"] or b["y"] >= a["y"] + a["depth"], (a, b)
    # misplaced fixture itself also keeps its drawn size and is placed inside the room
    extra = fs[3]
    assert abs(extra["width"] - 0.9) < 0.05 and abs(extra["depth"] - 0.9) < 0.05, extra
    assert r["x"] - 0.2 < extra["x"] and extra["x"] + extra["width"] < r["x"] + r["width"] + 0.2, (extra, r)
    assert r["y"] - 0.2 < extra["y"] and extra["y"] + extra["depth"] < r["y"] + r["depth"] + 0.2, (extra, r)


@pytest.mark.parametrize("sx,sy", [(1, 1), (-1, 1), (1, -1), (-1, -1)])
def test_fixtures_drawn_larger_round_an_off_centre_name_stay_apart(sx, sy):
    # a bathroom drawn at 1.4x whose name is well off its middle: the bath is outside the room put on the name, but not misplaced
    room = [0.0, 0.0, 2.0, 2.0]
    drawn = [[0.0, 0.0, 0.7, 1.7], [1.1, 0.0, 2.0, 0.9], [1.4, 1.5, 1.95, 1.95]]   # bath, shower, basin
    boxes = []
    for x0, y0, x1, y1 in drawn:
        xs = sorted(1 + sx * (1.4 * (v - 1) - 1.2) for v in (x0, x1))
        ys = sorted(1 + sy * 1.4 * (v - 1) for v in (y0, y1))
        boxes.append([xs[0], ys[0], xs[1], ys[1]])
    _fit_inside(boxes, room)
    for i, a in enumerate(boxes):
        assert a[0] >= -1e-6 and a[1] >= -1e-6 and a[2] <= 2 + 1e-6 and a[3] <= 2 + 1e-6, a
        for b in boxes[:i]:
            assert a[0] >= b[2] - 1e-6 or b[0] >= a[2] - 1e-6 or a[1] >= b[3] - 1e-6 or b[1] >= a[3] - 1e-6, (a, b)


@pytest.mark.parametrize("equal_ground", [False, True])
@pytest.mark.parametrize("labelled", [True, False])
def test_many_name_boxed_rooms_do_not_skew_outlined_storey_or_fixtures(equal_ground, labelled):
    # 5 name-boxed rooms upstairs outnumber 4 outlined rooms downstairs, with wide text-label captions
    k = 28
    def room(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d):
        return {"name": name, "box_2d": [y - 7, x - 18, y + 7, x + 18], "width_m": w, "depth_m": d, "floor": 1}
    def fixture(kind, name, x, y, w, d):
        return {"type": kind, "box_2d": [y - d * k / 2, x - w * k / 2, y + d * k / 2, x + w * k / 2], **({"room": name} if labelled else {})}
    gw, gd = (4, 4) if equal_ground else (5, 4)
    gw2, gd2 = (4, 4) if equal_ground else (3.5, 3)
    ground = [
        room("Kitchen", 0, 0, gw, gd),
        room("Living room", gw, 0, gw2, gd),
        room("Dining room", 0, gd, gw, gd2),
        room("Study", gw, gd, gw2, gd2),
    ]
    specs = [("Bedroom 1", 460, 150, 4, 3.5), ("Bedroom 2", 620, 150, 3.5, 3.5), ("Bedroom 3", 780, 150, 3.2, 3),
             ("Bathroom", 460, 330, 3, 2.8), ("En suite", 620, 330, 2.6, 2.5)]
    first = [name_box(*s) for s in specs]
    fixtures = [
        fixture("bed", "Bedroom 1", 460, 165, 1.5, 2.0),
        fixture("bath", "Bathroom", 460, 345, 1.7, 0.7),
        fixture("basin", "Bathroom", 485, 315, 0.5, 0.4),
    ]
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": fixtures}, "photos": []}, [])["plan"]
    rooms = {r["name"]: r for r in plan["rooms"]}
    assert abs(rooms["Kitchen"]["width"] - gw) < 0.1 and abs(rooms["Kitchen"]["depth"] - gd) < 0.1, rooms["Kitchen"]
    for f, (rname, fw, fd) in zip(plan["fixtures"], [("Bedroom 1", 1.5, 2.0), ("Bathroom", 1.7, 0.7), ("Bathroom", 0.5, 0.4)]):
        r = rooms[rname]
        assert abs(f["width"] - fw) < 0.05 and abs(f["depth"] - fd) < 0.05, f
        assert r["x"] - 0.2 <= f["x"] and f["x"] + f["width"] <= r["x"] + r["width"] + 0.2, (f, r)
        assert r["y"] - 0.2 <= f["y"] and f["y"] + f["depth"] <= r["y"] + r["depth"] + 0.2, (f, r)


def test_all_name_boxed_sheet_keeps_fixtures_inside_their_rooms():
    # whole-sheet caption repair (no outlined storey): fixtures drawn near the room's wall stay inside the room
    k = 28
    def name_box(name, x, y, w, d, floor):
        return {"name": name, "box_2d": [y - 8, x - 18, y + 8, x + 18], "width_m": w, "depth_m": d, "floor": floor}
    rooms_in = [
        name_box("Kitchen", 120, 140, 4, 3.5, 0),
        name_box("Living room", 340, 140, 4.5, 3.5, 0),
        name_box("Dining room", 120, 360, 4, 3.2, 0),
        name_box("Bedroom", 600, 140, 4, 3.5, 1),
        name_box("Bathroom", 820, 140, 3, 2.8, 1),
        name_box("Study", 600, 360, 3.2, 3, 1),
    ]
    # bath drawn 1.6 m below the Bathroom caption (well outside the caption box, near the room wall)
    fx, fy = 820, 140 + 1.6 * k
    fixtures = [{"type": "bath", "room": "Bathroom", "box_2d": [fy - 0.35 * k, fx - 0.85 * k, fy + 0.35 * k, fx + 0.85 * k]}]
    plan = normalize({"plan": {"rooms": rooms_in, "fixtures": fixtures}, "photos": []}, [])["plan"]
    r = next(r for r in plan["rooms"] if r["name"] == "Bathroom")
    f = plan["fixtures"][0]
    assert r["x"] - 0.2 <= f["x"] and f["x"] + f["width"] <= r["x"] + r["width"] + 0.2, (f, r)
    assert r["y"] - 0.2 <= f["y"] and f["y"] + f["depth"] <= r["y"] + r["depth"] + 0.2, (f, r)


def test_an_outlined_storey_with_uneven_estimates_still_sets_the_scale():
    # each room's own estimate is within 25 % of the others, but across and down together are not
    k = 28
    def room(name, x, y, sx, sy):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + 3) * k, 30 + (x + 4) * k], "width_m": 4 * sx, "depth_m": 3 * sy, "floor": 0}
    ground = [room("Kitchen", 0, 0, 1, 1), room("Living room", 4, 0, 1, 0.9), room("Dining room", 0, 3, 1.2, 1.1)]
    first = [{"name": n, "box_2d": [593, x - 18, 607, x + 18], "width_m": 4, "depth_m": 3, "floor": 1} for n, x in (("Bedroom 1", 500), ("Bedroom 2", 700))]
    plan = normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]
    kitchen = next(r for r in plan["rooms"] if r["name"] == "Kitchen")
    assert abs(kitchen["width"] - 4) < 0.1 and abs(kitchen["depth"] - 3) < 0.1, kitchen


def test_a_row_of_same_sized_bedroom_names_does_not_set_the_scale():
    # names as wide as their rooms but half as deep look like outlines; two storeys of real outlines agree on another scale
    k = 22
    def room(name, floor, x, y, w, d, deep=1.0):
        cy = y + d / 2
        return {"name": name, "box_2d": [20 + (cy - d * deep / 2) * k, 20 + x * k, 20 + (cy + d * deep / 2) * k, 20 + (x + w) * k],
                "width_m": w, "depth_m": d, "floor": floor}
    rooms_in = [room("Kitchen", 0, 0, 0, 5, 4), room("Living room", 0, 5, 0, 3.5, 4), room("Dining room", 0, 0, 4, 5, 3),
                room("Study", 1, 22, 0, 3, 4), room("Snug", 1, 25, 0, 4.5, 4)]
    rooms_in += [room(f"Bedroom {i + 1}", 2, i * 3.5, 16, 3.5, 3.5, deep=0.55) for i in range(5)]
    plan = normalize({"plan": {"rooms": rooms_in}, "photos": []}, [])["plan"]
    for q in rooms_in[:5]:
        r = next(r for r in plan["rooms"] if r["name"] == q["name"])
        assert abs(r["width"] - q["width_m"]) < 0.1 and abs(r["depth"] - q["depth_m"]) < 0.1, r


def test_an_unlabelled_fixture_stays_in_its_room_when_the_next_rooms_name_is_nearer():
    k = 28
    def name_box(name, floor, x, y, w, d):
        cx, cy = 40 + (x + w / 2) * k, 40 + (y + d / 2) * k
        return {"name": name, "box_2d": [cy - 8, cx - 20, cy + 8, cx + 20], "width_m": w, "depth_m": d, "floor": floor}
    rooms_in = [name_box("Bedroom", 0, 0, 0, 5, 4), name_box("Study", 0, 5, 0, 2.5, 4),
                name_box("Kitchen", 0, 0, 4, 5, 3), name_box("Bathroom", 0, 5, 4, 2.5, 3),
                name_box("Loft", 1, 14, 14, 5, 4), name_box("Store", 1, 19, 14, 2.5, 4)]
    x, y = 40 + 4.6 * k, 40 + 2 * k   # a basin 0.4 m inside the bedroom, nearer the study's name
    fixtures = [{"type": "basin", "box_2d": [y - 0.2 * k, x - 0.25 * k, y + 0.2 * k, x + 0.25 * k]}]
    plan = normalize({"plan": {"rooms": rooms_in, "fixtures": fixtures}, "photos": []}, [])["plan"]
    r = next(r for r in plan["rooms"] if r["name"] == "Bedroom")
    f = plan["fixtures"][0]
    assert r["x"] <= f["x"] and f["x"] + f["width"] <= r["x"] + r["width"], (f, r)
    assert r["y"] <= f["y"] and f["y"] + f["depth"] <= r["y"] + r["depth"], (f, r)


def test_off_centre_room_names_beside_an_outlined_storey_keep_their_sizes_and_stay_apart():
    # upstairs names are shifted toward each other inside their rooms so written-size boxes overlap by > 5 %
    k = 28
    def outlined(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    def name_box(name, x, y, w, d, jx, jy):
        cx = 360 + (x + w * (0.5 + jx)) * k
        cy = 40 + (y + d * (0.5 + jy)) * k
        return {"name": name, "box_2d": [cy - 0.3 * k, cx - 0.7 * k, cy + 0.3 * k, cx + 0.7 * k], "width_m": w, "depth_m": d, "floor": 1}
    ground = [
        outlined("Kitchen", 0, 0, 5, 4),
        outlined("Living room", 5, 0, 4, 4),
        outlined("Dining room", 0, 4, 5, 3),
        outlined("Study", 5, 4, 4, 3),
    ]
    first = [
        name_box("Bedroom 1", 0, 0, 4, 3.5, 0.25, 0.2),
        name_box("Bedroom 2", 4, 0, 3.5, 3.5, -0.25, 0.2),
        name_box("Bathroom", 0, 3.5, 4, 3, 0.25, -0.2),
        name_box("En suite", 4, 3.5, 3.5, 3, -0.25, -0.2),
    ]
    fx, fy = 360 + 2 * k, 40 + 1.75 * k
    bed = {"type": "bed", "room": "Bedroom 1", "box_2d": [fy - 1.0 * k, fx - 0.75 * k, fy + 1.0 * k, fx + 0.75 * k]}
    plan = normalize({"plan": {"rooms": ground + first, "fixtures": [bed]}, "photos": []}, [])["plan"]
    rooms = {r["name"]: r for r in plan["rooms"]}
    up = [r for r in plan["rooms"] if r["floor"] == 1]
    down = [r for r in plan["rooms"] if r["floor"] == 0]
    for q in first:
        r = rooms[q["name"]]
        assert abs(r["width"] - q["width_m"]) < 0.25 and abs(r["depth"] - q["depth_m"]) < 0.25, (q["name"], r)
    for i, a in enumerate(up):
        for b in up[i + 1:]:
            assert a["x"] >= b["x"] + b["width"] - 0.05 or b["x"] >= a["x"] + a["width"] - 0.05 or a["y"] >= b["y"] + b["depth"] - 0.05 or b["y"] >= a["y"] + a["depth"] - 0.05, (a, b)
    assert not any(a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["depth"] and b["y"] < a["y"] + a["depth"] for a in up for b in down), plan["rooms"]
    f, r = plan["fixtures"][0], rooms["Bedroom 1"]
    assert abs(f["width"] - 1.5) < 0.05 and abs(f["depth"] - 2.0) < 0.05, f
    assert r["x"] - 0.1 <= f["x"] and f["x"] + f["width"] <= r["x"] + r["width"] + 0.1, (f, r)
    assert r["y"] - 0.1 <= f["y"] and f["y"] + f["depth"] <= r["y"] + r["depth"] + 0.1, (f, r)


def test_single_row_off_centre_room_names_keep_their_sizes_and_stay_apart():
    k = 28
    def outlined(name, x, y, w, d):
        return {"name": name, "box_2d": [40 + y * k, 30 + x * k, 40 + (y + d) * k, 30 + (x + w) * k], "width_m": w, "depth_m": d, "floor": 0}
    ground = [outlined("Kitchen", 0, 0, 5, 4), outlined("Living room", 5, 0, 4, 4), outlined("Dining room", 0, 4, 5, 3)]
    # two rooms in a row at the same y, names shifted toward their shared wall
    first = [
        {"name": "Bedroom 1", "box_2d": [110, 360 + 2.6 * k, 128, 360 + 4.0 * k], "width_m": 4, "depth_m": 3.5, "floor": 1},
        {"name": "Bedroom 2", "box_2d": [110, 360 + 4.5 * k, 128, 360 + 5.9 * k], "width_m": 3.5, "depth_m": 3.5, "floor": 1},
    ]
    plan = normalize({"plan": {"rooms": ground + first}, "photos": []}, [])["plan"]
    up = {r["name"]: r for r in plan["rooms"] if r["floor"] == 1}
    assert abs(up["Bedroom 1"]["width"] - 4) < 0.25 and abs(up["Bedroom 1"]["depth"] - 3.5) < 0.25, up["Bedroom 1"]
    assert abs(up["Bedroom 2"]["width"] - 3.5) < 0.25 and abs(up["Bedroom 2"]["depth"] - 3.5) < 0.25, up["Bedroom 2"]
    a, b = up["Bedroom 1"], up["Bedroom 2"]
    assert a["x"] + a["width"] <= b["x"] + 0.05 or b["x"] + b["width"] <= a["x"] + 0.05, (a, b)


def test_a_bathroom_pushed_off_its_neighbours_still_shares_wall_for_a_doorway():
    rows = [
        ("Kitchen", [20, 20, 95, 86], 3.0, 3.4, 0), ("Hall", [20, 86, 95, 180], 4.3, 3.4, 0),
        ("Living room", [95, 20, 186, 86], 3.0, 4.1, 0), ("Dining room", [95, 86, 186, 180], 4.3, 4.1, 0),
        # upstairs only the names are boxed, well off the middle of their rooms
        ("Bathroom", [431, 449, 444, 480], 1.9, 3.0, 1), ("Bedroom 1", [375, 561, 388, 591], 3.9, 3.0, 1),
        ("Bedroom 2", [408, 598, 421, 629], 2.8, 3.0, 1), ("Bedroom 3", [479, 565, 492, 596], 8.7, 2.2, 1),
    ]
    rooms = [{"name": n, "box_2d": b, "width_m": w, "depth_m": d, "floor": f} for n, b, w, d, f in rows]
    plan = normalize({"plan": {"rooms": rooms}, "photos": []}, [])["plan"]
    up = {r["name"]: r for r in plan["rooms"] if r["floor"] == 1}

    def shared(a, b):
        x = min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"])
        y = min(a["y"] + a["depth"], b["y"] + b["depth"]) - max(a["y"], b["y"])
        assert min(x, y) < 0.05, (a, b)
        return max(x, y) if min(x, y) > -3 else 0

    bath = up.pop("Bathroom")
    assert abs(bath["width"] - 1.9) < 0.25 and abs(bath["depth"] - 3.0) < 0.25, bath
    assert max([shared(bath, r) for r in up.values()]) >= 0.9, (bath, up)
