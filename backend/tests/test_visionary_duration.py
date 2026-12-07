"""XF-06: the request form's "Required duration" is stored on the Visionary's project (no
manufacturer needed), survives sign-in again, and each project keeps its own.

Run:  E2E_DATABASE_URL=postgresql+asyncpg://postgres@localhost:5433/xy \
      PYTHONPATH=. python -m pytest tests/test_visionary_duration.py -q
"""
import pytest

from test_e2e_local import DB, client  # noqa: F401  (shared fixture)

pytestmark = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")

VISIONARY = {"name": "Priya Raman", "role": "Entrepreneur", "org": "Brew Co", "location": "Chennai",
             "intro": "Cups for cafés."}
IDEA = {"project": "Customized Coffee Cups", "idea": "Branded cups for cafés.",
        "product": "Printed paper coffee cups", "industry": "Food & Beverage"}
NEEDS = {"manufacturing_location": "Chennai", "quantity": {"value": 1000, "unit": "units"},
         "budget": {"amount": 200000, "currency": "INR"}, "timeline": "1_3_months",
         "additional_requirements": "Food-grade ink"}


async def start_project(client):
    assert (await client.put("/visionary/profile", json=VISIONARY)).status_code == 200
    assert (await client.put("/visionary/project/idea", json={**IDEA, "complete": True})).status_code == 200


async def test_duration_is_saved_on_the_project_and_survives_sign_in(client):
    await start_project(client)
    me = (await client.get("/visionary/me")).json()
    assert "required_duration" not in me and me["projects"][0]["required_duration"] == ""

    # Chosen on the request screen before any manufacturer is picked: nothing else changes.
    r = await client.put("/visionary/project/requirements", json={
        "manufacturing_location": "", "quantity": {"value": 0, "unit": "units"},
        "budget": {"amount": 0, "currency": "INR"}, "timeline": "", "additional_requirements": "",
        "machines": [], "required_duration": "1_month", "complete": False})
    assert r.status_code == 200, r.text
    assert r.json()["required_duration"] == "1_month"
    assert r.json()["requirements"] is None  # the duration alone does not count as saved requirements
    assert r.json()["projects"][0]["required_duration"] == "1_month"

    # Sign out and in again (new token), refresh: still there.
    client.headers["Authorization"] = f"Bearer {client.make_token()}"
    me = (await client.get("/visionary/me")).json()
    assert me["required_duration"] == "1_month"
    assert me["projects"][0]["required_duration"] == "1_month"


async def test_manufacturing_needs_step_does_not_wipe_the_duration(client):
    await start_project(client)
    await client.put("/visionary/project/requirements", json={**NEEDS, "required_duration": "2_months",
                                                               "complete": False})
    # Step 4 knows nothing about the duration: it must be left as it is.
    r = await client.put("/visionary/project/requirements", json={**NEEDS, "machines": ["CNC Machining"]})
    assert r.status_code == 200, r.text
    assert r.json()["requirements"] == {**NEEDS, "machines": ["CNC Machining"]}
    assert r.json()["required_duration"] == "2_months"


async def test_duration_can_be_changed_and_cleared_and_is_validated(client):
    await start_project(client)

    def body(duration):
        return {**NEEDS, "required_duration": duration, "complete": False}

    assert (await client.put("/visionary/project/requirements", json=body("6_months"))).json()[
        "required_duration"] == "6_months"
    assert (await client.put("/visionary/project/requirements", json=body("1_week"))).json()[
        "required_duration"] == "1_week"
    assert (await client.put("/visionary/project/requirements", json=body("10_years"))).status_code == 422
    assert (await client.get("/visionary/me")).json()["required_duration"] == "1_week"
    r = await client.put("/visionary/project/requirements", json=body(""))
    assert r.status_code == 200 and "required_duration" not in r.json()


async def test_each_project_keeps_its_own_duration(client):
    await start_project(client)
    await client.put("/visionary/project/requirements", json={**NEEDS, "required_duration": "3_months",
                                                               "complete": False})

    # "+ New Project": the new (current) project starts without a duration.
    r = await client.put("/visionary/project/idea", json={
        "project": "Steel Bottles", "idea": "Insulated bottles", "product": "Bottle", "industry": "Consumer",
        "complete": True, "create_new": True})
    assert r.status_code == 200, r.text
    me = r.json()
    assert "required_duration" not in me
    by_name = {p["project"]: p["required_duration"] for p in me["projects"]}
    assert by_name == {"Customized Coffee Cups": "3_months", "Steel Bottles": ""}

    await client.put("/visionary/project/requirements", json={**NEEDS, "required_duration": "1_week",
                                                               "complete": False})
    by_name = {p["project"]: p["required_duration"] for p in (await client.get("/visionary/me")).json()["projects"]}
    assert by_name == {"Customized Coffee Cups": "3_months", "Steel Bottles": "1_week"}
