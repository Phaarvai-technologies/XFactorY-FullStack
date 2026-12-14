"""XF-09: "Find a Manufacturer" is deterministic. The same requirements on the same data and
configuration give the same manufacturers in the same order, on every call; equal scores are
ordered by name then id; listing pages neither skip nor repeat companies; data changes show up.

The ranking test needs no database. The others run with
  E2E_DATABASE_URL=postgresql+asyncpg://postgres@localhost:5433/xy \
  PYTHONPATH=. python -m pytest tests/test_matching_stability.py -q
"""
import itertools
import uuid

import pytest

from app.visionary.service import VisionaryService, rank_matches


def _rec(id_, name, matched):
    return {"id": id_, "name": name, "matchedMachines": matched}


RECORDS = [
    _rec("c", "beta works", ["CNC"]),
    _rec("a", "Alpha Works", ["CNC"]),
    _rec("b", "Alpha Works", ["CNC"]),            # same name and score: id decides
    _rec("d", "Zeta Tools", ["CNC", "Welding"]),  # more machines matched: first
    _rec("e", "ACME", []),
]


def test_best_match_order_is_score_then_name_then_id():
    ranked = [r["id"] for r in rank_matches(RECORDS)]
    # score 2 first; then score 1 by name (case-insensitive) then id; then score 0
    assert ranked == ["d", "a", "b", "c", "e"]


def test_input_order_never_changes_the_ranking():
    expected = [r["id"] for r in rank_matches(RECORDS)]
    for perm in itertools.permutations(RECORDS):
        assert [r["id"] for r in rank_matches(list(perm))] == expected


def test_ranking_does_not_modify_its_input():
    original = list(RECORDS)
    rank_matches(RECORDS)
    assert RECORDS == original


def test_listing_page_size_is_fixed():
    assert VisionaryService.LISTINGS_PAGE == 24


# ---------------------------------------------------------------- over HTTP, real database
from test_e2e_local import DB, client  # noqa: E402,F401  (shared fixture)
from test_visionary_e2e import IDEA, NEEDS, _imported, _manufacturer, auth  # noqa: E402


@pytest.fixture(autouse=True)
def _show_unverified_listings(monkeypatch):
    """Listings are hidden by default since the visibility rule (VISIONARY_SHOW_UNVERIFIED_LISTINGS);
    these tests check the listings themselves, so they turn them on."""
    from app.core.config import get_settings
    monkeypatch.setattr(get_settings(), "visionary_show_unverified_listings", True)


needs_db = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")


async def _setup(client, t, city):
    makers = [await _manufacturer(client, f"st{i}_{t}", f"{name} {t}", city, "Tamil Nadu", machines)
              for i, (name, machines) in enumerate([
                  ("Gamma Fab", [{"type": "CNC Machining"}]),
                  ("alpha fab", [{"type": "CNC Machining"}]),
                  ("Beta Fab", [{"type": "CNC Machining"}, {"type": "Welding"}]),
              ])]
    listings = [await _imported(client, f"Listing {i:02d} {t}", city) for i in range(30)]
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    assert (await client.put("/visionary/project/idea", headers=v, json=IDEA)).status_code == 200
    needs = {**NEEDS, "manufacturing_location": city, "machines": ["CNC Machining", "Welding"]}
    assert (await client.put("/visionary/project/requirements", headers=v, json=needs)).status_code == 200
    return makers, listings, v


async def _find(client, v, **params):
    r = await client.get("/visionary/manufacturers/matches", headers=v, params=params)
    assert r.status_code == 200, r.text
    return r.json()


@needs_db
async def test_same_requirements_give_the_same_list_and_ranking_every_time(client):
    t = uuid.uuid4().hex[:6]
    (gamma, alpha, beta), _, v = await _setup(client, t, f"Stablecity {t}")
    first = await _find(client, v)
    assert first["mode"] == "verified"
    # two machines matched first; equal scores by name, case-insensitive (alpha before Gamma)
    assert [m["id"] for m in first["manufacturers"]] == [beta, alpha, gamma]
    for _ in range(5):
        again = await _find(client, v)
        assert [m["id"] for m in again["manufacturers"]] == [m["id"] for m in first["manufacturers"]]
        assert [m["id"] for m in again["listings"]] == [m["id"] for m in first["listings"]]
        assert again["listingsTotal"] == first["listingsTotal"]


@needs_db
async def test_listing_pages_neither_skip_nor_repeat(client):
    t = uuid.uuid4().hex[:6]
    _, listings, v = await _setup(client, t, f"Pagecity {t}")
    seen: list[str] = []
    offset = 0
    while True:
        page = await _find(client, v, listings_offset=offset)
        ids = [m["id"] for m in page["listings"]]
        if not ids:
            break
        seen += ids
        offset += len(ids)
    assert len(seen) == len(set(seen)) == 30
    assert set(seen) == set(listings)
    names = sorted(f"Listing {i:02d} {t}" for i in range(30))
    by_id = {org: f"Listing {i:02d} {t}" for i, org in enumerate(listings)}
    assert [by_id[i] for i in seen] == names        # name order across pages


@needs_db
async def test_search_matches_name_or_city(client):
    t = uuid.uuid4().hex[:6]
    city = f"Searchcity {t}"
    _, listings, v = await _setup(client, t, city)
    assert (await _find(client, v, q="listing 07"))["listingsTotal"] == 1
    assert (await _find(client, v, q=city.lower()))["listingsTotal"] == 30
    assert (await _find(client, v, q=f"nothing {t}"))["listingsTotal"] == 0


@needs_db
async def test_changes_in_the_data_are_reflected(client):
    t = uuid.uuid4().hex[:6]
    city = f"Changecity {t}"
    (gamma, alpha, beta), listings, v = await _setup(client, t, city)
    before = await _find(client, v)
    newcomer = await _imported(client, f"AAA Newcomer {t}", city)
    await client.sql("UPDATE organizations SET is_archived=true WHERE id=CAST(:o AS uuid)", o=gamma)
    after = await _find(client, v)
    assert after["listingsTotal"] == before["listingsTotal"] + 1
    assert after["listings"][0]["id"] == newcomer                    # first by name
    assert [m["id"] for m in after["manufacturers"]] == [beta, alpha]  # archived one gone
