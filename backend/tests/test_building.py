"""Surveyed building heights, against made-up survey tiles and map data (no network)."""
import io
import json
import re
import sys
import urllib.parse
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import building
from core.api import create_app

LAT, LNG = 51.50665, -0.1442
E, N = building.to_grid(LAT, LNG)


def near(e, n):   # grid metres back to a latitude and longitude, near enough over a street
    return {"lat": LAT + (n - N) / 111250, "lon": LNG + (e - E) / 69420}


def survey(roof=31.0, ground=12.0, mast=True, block=True, outline=True, gaps=False):
    calls = []

    def fetch(url, body, timeout):
        calls.append(url)
        if "interpreter" in url:
            ring = [near(E + x, N + y) for x, y in ((-20, -12), (20, -12), (20, 12), (-20, 12), (-20, -12))]
            return json.dumps({"elements": [{"type": "way", "geometry": ring}] if outline else []}).encode()
        q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        (e0, e1), (n0, n1) = ([int(v) for v in re.findall(r"-?\d+", s)] for s in q["subset"])
        a = np.full((n1 - n0, e1 - e0), ground, np.float32)
        if building.SURFACE[0] in url and block:
            for r in range(a.shape[0]):
                for c in range(a.shape[1]):
                    x, y = e0 + c + 0.5 - E, n1 - r - 0.5 - N
                    if abs(x) < 20 and abs(y) < 12:
                        a[r, c] = ground if abs(x) < 4 and abs(y) < 3 else ground + roof   # with a light well
                        if mast and abs(x - 10) < 1.5 and abs(y - 6) < 1.5:
                            a[r, c] = ground + roof + 9
        if gaps:
            a[:3] = -3.4e38
        out = io.BytesIO()
        Image.fromarray(a, mode="F").save(out, "TIFF")
        return out.getvalue()

    fetch.calls = calls
    return fetch


def test_grid_matches_the_ordnance_surveys_worked_example():
    e, n = building.to_grid(52.65798005, 1.71605397)
    assert abs(e - 651409.8) < 1 and abs(n - 313177.3) < 1


def test_measures_the_main_roof_not_the_mast_or_the_light_well():
    got = building.measure(LAT, LNG, survey())
    assert got["height"] == pytest.approx(31, abs=0.2) and got["ground"] == pytest.approx(12, abs=0.1) and got["outline"]


def test_gaps_in_the_survey_are_ignored():
    assert building.measure(LAT, LNG, survey(gaps=True))["height"] == pytest.approx(31, abs=0.2)


def test_without_an_outline_it_measures_round_the_address():
    got = building.measure(LAT, LNG, survey(outline=False, mast=False))
    assert got["height"] == pytest.approx(31, abs=0.2) and not got["outline"]


def test_nothing_standing_there_or_outside_england():
    assert building.measure(LAT, LNG, survey(block=False)) is None
    fetch = survey()
    assert building.measure(40.7, -74.0, fetch) is None and not fetch.calls


def test_answers_are_remembered_but_failures_are_not():
    fetch = survey()
    h = building.Heights(fetch)
    h(LAT, LNG)
    n = len(fetch.calls)
    assert h(LAT, LNG)["height"] > 30 and len(fetch.calls) == n
    state = {"down": True}
    good = survey()

    def flaky(*a):
        if state["down"]:
            raise OSError("busy")
        return good(*a)

    h = building.Heights(flaky)
    with pytest.raises(OSError):
        h(LAT, LNG)
    state["down"] = False
    assert h(LAT, LNG)["height"] > 30


def test_the_endpoint():
    make = lambda fn: TestClient(create_app(None, None, None, building_fn=fn))
    q = {"lat": LAT, "lng": LNG}
    assert make(building.Heights(survey())).get("/building", params=q).json()["height"] > 30
    assert make(lambda a, b: None).get("/building", params=q).status_code == 404
    assert make(lambda a, b: 1 / 0).get("/building", params=q).status_code == 503
    assert make(lambda a, b: None).get("/building", params={"lat": 200, "lng": 0}).status_code == 422
