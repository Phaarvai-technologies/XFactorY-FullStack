"""XF-03: saved roles survive sign-out / sign-in, and saving one role's workspace never
removes another role. Runs against the real Postgres used by the other e2e tests.

Run:  E2E_DATABASE_URL=postgresql+asyncpg://postgres@localhost:5433/xy \
      PYTHONPATH=. python -m pytest tests/test_role_persistence.py -q
"""
import pytest

from test_e2e_local import ACCOUNT, DB, client  # noqa: F401  (shared fixture)

pytestmark = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")

VISIONARY = {"name": "Priya Raman", "role": "Entrepreneur", "org": "Brew Co", "location": "Chennai",
             "intro": "Cups for cafés."}
IDEA = {"project": "Customized Coffee Cups", "idea": "Branded cups for cafés.",
        "product": "Printed paper coffee cups", "industry": "Food & Beverage"}


async def active_roles(c, sub=None) -> list[str]:
    rows = await c.sql("""
        SELECT r.role_selected FROM marketplace_role_selections r JOIN users u ON u.id = r.user_id
        WHERE u.clerk_user_id = :sub AND r.status = 'active' ORDER BY r.role_selected
    """, sub=sub or c.user)
    return [row[0] for row in rows]


def sign_in_again(c, sub=None):
    """Sign out + sign in: a brand-new session token for the same Clerk user."""
    c.headers["Authorization"] = f"Bearer {c.make_token() if sub is None else c.token_for(sub)}"


async def test_manufacturer_and_visionary_survive_logout_login_with_their_data(client):
    # New account: no roles yet -> onboarding.
    assert _without_user((await client.get("/identity/me")).json()) == {"roles": [], "manufacturerAccountExists": False}

    # Roles page: select Manufacturer + Visionary, Continue (persisted before the response).
    r = await client.put("/identity/me/roles", json={"roles": ["visionary", "manufacturer"]})
    assert r.status_code == 200, r.text
    assert r.json()["roles"] == ["manufacturer", "visionary"]
    assert await active_roles(client) == ["demand_requester", "manufacturer"]

    # Manufacturer onboarding: saving the details must not remove Visionary.
    r = await client.post("/manufacturer/account", json=ACCOUNT)
    assert r.status_code == 201, r.text
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]

    # Visionary workflow: saving the profile and a project must not remove Manufacturer.
    assert (await client.put("/visionary/profile", json=VISIONARY)).status_code == 200
    assert (await client.put("/visionary/project/idea", json={**IDEA, "complete": True})).status_code == 200
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]

    # Sign out, sign in again.
    sign_in_again(client)
    me = (await client.get("/identity/me")).json()
    assert _without_user(me) == {"roles": ["manufacturer", "visionary"], "manufacturerAccountExists": True}
    assert await active_roles(client) == ["demand_requester", "manufacturer"]

    # Manufacturer Dashboard still has the saved details.
    boot = (await client.get("/manufacturer/bootstrap")).json()
    assert boot["accountExists"] is True
    assert boot["state"]["account"]["companyName"] == "Raman Precision"

    # Visionary projects are still there.
    vis = (await client.get("/visionary/me")).json()
    assert vis["profile"] == VISIONARY
    assert [p["project"] for p in vis["projects"]] == ["Customized Coffee Cups"]

    # Re-saving roles from the roles page (restored selection) keeps both, no duplicates.
    r = await client.put("/identity/me/roles", json={"roles": ["manufacturer", "visionary"]})
    assert _without_user(r.json()) == {"roles": ["manufacturer", "visionary"], "manufacturerAccountExists": True}
    assert await active_roles(client) == ["demand_requester", "manufacturer"]

    # Updating the Visionary profile after sign-in still keeps Manufacturer (no duplicate rows).
    assert (await client.put("/visionary/profile", json={**VISIONARY, "org": "Brew Co Ltd"})).status_code == 200
    assert _without_user((await client.get("/identity/me")).json()) == {"roles": ["manufacturer", "visionary"],
                                                         "manufacturerAccountExists": True}
    assert await active_roles(client) == ["demand_requester", "manufacturer"]
    sign_in_again(client)
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]


async def test_empty_or_invalid_role_save_never_clears_saved_roles(client):
    await client.put("/identity/me/roles", json={"roles": ["manufacturer", "visionary"]})

    for bad in ({"roles": []}, {"roles": ["not-a-role"]}, {}):
        r = await client.put("/identity/me/roles", json=bad)
        assert r.status_code == 422, (bad, r.text)
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]
    assert await active_roles(client) == ["demand_requester", "manufacturer"]


async def test_manufacturer_only_account(client):
    sub = "user_mfg_only_" + client.user[-6:]
    sign_in_again(client, sub)
    await client.put("/identity/me/roles", json={"roles": ["manufacturer"]})
    assert (await client.post("/manufacturer/account", json=ACCOUNT)).status_code == 201

    sign_in_again(client, sub)
    assert _without_user((await client.get("/identity/me")).json()) == {"roles": ["manufacturer"], "manufacturerAccountExists": True}
    assert await active_roles(client, sub) == ["manufacturer"]


async def test_visionary_only_account_needs_no_manufacturer_account(client):
    sub = "user_vis_only_" + client.user[-6:]
    sign_in_again(client, sub)
    await client.put("/identity/me/roles", json={"roles": ["visionary"]})
    assert (await client.put("/visionary/profile", json=VISIONARY)).status_code == 200
    assert (await client.put("/visionary/project/idea", json={**IDEA, "complete": True})).status_code == 200

    sign_in_again(client, sub)
    assert _without_user((await client.get("/identity/me")).json()) == {"roles": ["visionary"], "manufacturerAccountExists": False}
    assert await active_roles(client, sub) == ["demand_requester"]
    vis = (await client.get("/visionary/me")).json()
    assert [p["project"] for p in vis["projects"]] == ["Customized Coffee Cups"]


async def test_visionary_profile_alone_records_the_visionary_role_without_dropping_manufacturer(client):
    # Account that picked only Manufacturer, then started the Visionary workflow.
    await client.put("/identity/me/roles", json={"roles": ["manufacturer"]})
    assert (await client.put("/visionary/profile", json=VISIONARY)).status_code == 200
    sign_in_again(client)
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]


async def test_roles_are_per_user(client):
    await client.put("/identity/me/roles", json={"roles": ["manufacturer", "visionary"]})
    other = "user_other_" + client.user[-6:]
    sign_in_again(client, other)
    assert (await client.get("/identity/me")).json()["roles"] == []
    await client.put("/identity/me/roles", json={"roles": ["vendor"]})
    sign_in_again(client)
    assert (await client.get("/identity/me")).json()["roles"] == ["manufacturer", "visionary"]


def _without_user(me: dict) -> dict:
    """/identity/me also returns the signed-in "user"; these tests check roles + account only."""
    return {k: v for k, v in me.items() if k != "user"}
