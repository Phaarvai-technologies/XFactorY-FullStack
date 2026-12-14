"""End-to-end test of the Visionaries portal API against a real Postgres loaded with
XY_Database_Schema.sql + migrations (including 012_visionary_portal.sql).

Covers: the four flow steps, manufacturer discovery, request drafts, sending a request,
the manufacturer seeing and answering it in its own dashboard, persistence across
sign-ins, validation, and ownership/permission checks.

Run:  E2E_DATABASE_URL=postgresql+asyncpg://postgres@localhost:5433/xy \
      PYTHONPATH=. python -m pytest tests/test_visionary_e2e.py -q
Skipped automatically when E2E_DATABASE_URL is not set.
"""
import uuid

import pytest

from test_e2e_local import DB, PNG, approve_company, approve_user, client  # noqa: F401  (shared fixture)

pytestmark = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")

ACCOUNT = {"firstName": "Meera", "lastName": "Iyer", "contact": "meera.iyer@gmail.com", "dob": "1990-01-15",
           "companyName": "Kaveri Moulding Works", "companyType": "Consumer Products",
           "country": "India", "phone": "+91 98765 43210", "capacity": "12,500 units/month"}
PROFILE = {
    "company": {"name": "Kaveri Moulding Works", "logo": PNG, "cover": None, "about": "Injection moulded cups.",
                "vision": "", "estYear": "2009", "employees": "80", "businessType": "Private Limited",
                "orgSize": "Medium (50–249 employees)"},
    "location": {"address": "7 SIDCO Estate", "city": "Chennai", "state": "Tamil Nadu", "country": "India",
                 "zip": "600032", "pin": None, "sez": "Not in SEZ", "serviceableAreas": []},
    "certifications": [{"name": "ISO 9001", "body": "BSI", "fileName": "", "status": "Pending"}],
    "infra": {"electricity": "400 kVA", "water": "", "storage": "", "packaging": "", "waste": "", "qa": ""},
    "faqs": [{"q": "MOQ?", "a": "500 cups"}],
}
MACHINE = {"industry": "Packaging", "subcategory": "Paper cups", "type": "Injection Moulding", "capacity": "5000",
           "age": "3", "condition": "Good", "technical": "Engel 220T", "images": [], "rawMatStatus": "",
           "materialDetails": "PP", "laborType": "", "workerCount": "", "workerRoles": "", "logistics": [],
           "logisticsPartner": "", "pricing": {"hour": "", "day": "", "month": "", "unit": "", "batch": ""},
           "insurance": ""}
VISIONARY = {"name": "Priya Raman", "role": "Entrepreneur", "org": "Brew Co", "location": "Chennai",
             "intro": "Cups for cafés."}
IDEA = {"project": "Customized Coffee Cups", "idea": "Branded cups for cafés.",
        "product": "Printed paper coffee cups", "industry": "Food & Beverage"}
NEEDS = {"manufacturing_location": "Chennai", "quantity": {"value": 1000, "unit": "units"},
         "budget": {"amount": 200000, "currency": "INR"}, "timeline": "1_3_months",
         "additional_requirements": "Food-grade ink"}


def auth(client, sub):
    return {"Authorization": f"Bearer {client.token_for(sub)}"}


async def make_manufacturer(client, publish=True, approve=True):
    """The fixture's own user becomes a manufacturer with a published machine: details approved
    by an admin and the profile 100% complete (both are needed to be visible to Visionaries)."""
    assert (await client.post("/manufacturer/account", json=ACCOUNT)).status_code == 201
    await approve_user(client)
    assert (await client.put("/manufacturer/profile", json=PROFILE)).status_code == 200
    if publish:
        r = await client.post("/manufacturer/machinery", json={**MACHINE, "status": "Published"})
        assert r.status_code == 201, r.text
        r = await client.post("/manufacturer/machinery", json={**MACHINE, "type": "Lathe", "status": "Draft"})
        assert r.status_code == 201, r.text
    org = (await client.sql("""SELECT o.id FROM organizations o JOIN memberships m ON m.organization_id=o.id
                               JOIN users u ON u.id=m.user_id WHERE u.clerk_user_id=:c
                               AND o.organization_type='manufacturer'""", c=client.user))[0][0]
    if approve:
        r = await approve_company(client, str(org))
        assert r.status_code == 200, r.text
    return str(org)


async def test_visionary_flow_end_to_end(client):
    org = await make_manufacturer(client)
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")

    # --- signed out
    assert (await client.get("/visionary/me", headers={"Authorization": ""})).status_code == 401

    # --- first visit: nothing saved yet
    r = await client.get("/visionary/me", headers=v)
    assert r.status_code == 200, r.text
    assert r.json() == {"profile": None, "idea": None, "stage": "", "requirements": None, "projects": [], "requests": []}

    # --- step 1: validation, then save
    r = await client.put("/visionary/profile", headers=v, json={**VISIONARY, "name": "  "})
    assert r.status_code == 422
    r = await client.put("/visionary/profile", headers=v, json={**VISIONARY, "intro": "x" * 301})
    assert r.status_code == 422
    r = await client.put("/visionary/profile", headers=v, json=VISIONARY)
    assert r.status_code == 200, r.text
    assert r.json()["profile"] == VISIONARY

    # --- step 2: "Save & Next" needs all fields; "Previous" keeps partial input
    r = await client.put("/visionary/project/idea", headers=v, json={**IDEA, "product": "", "complete": True})
    assert r.status_code == 422
    r = await client.put("/visionary/project/stage", headers=v, json={"stage": "Design Stage"})
    assert r.status_code == 409  # no project yet
    r = await client.put("/visionary/project/idea", headers=v, json={**IDEA, "product": "", "complete": False})
    assert r.status_code == 200 and r.json()["idea"]["product"] == ""
    r = await client.put("/visionary/project/idea", headers=v, json=IDEA)
    assert r.status_code == 200 and r.json()["idea"] == IDEA

    # --- step 3
    assert (await client.put("/visionary/project/stage", headers=v, json={"stage": "Someday"})).status_code == 422
    r = await client.put("/visionary/project/stage", headers=v, json={"stage": "Prototype Stage"})
    assert r.status_code == 200 and r.json()["stage"] == "Prototype Stage"

    # --- step 4
    r = await client.put("/visionary/project/requirements", headers=v, json={**NEEDS, "timeline": ""})
    assert r.status_code == 422
    r = await client.put("/visionary/project/requirements", headers=v,
                         json={**NEEDS, "quantity": {"value": -5, "unit": "units"}})
    assert r.status_code == 422
    r = await client.put("/visionary/project/requirements", headers=v, json=NEEDS)
    assert r.status_code == 200, r.text
    assert r.json()["requirements"] == {**NEEDS, "machines": []}
    assert r.json()["projects"][0]["stage"] == "Prototype Stage"
    assert r.json()["projects"][0]["status"] == "Draft"
    status = await client.sql("""SELECT op.status FROM opportunities op JOIN visionary_projects vp
                                 ON vp.opportunity_id=op.id WHERE op.title='Customized Coffee Cups'
                                 ORDER BY op.created_at DESC LIMIT 1""")
    assert status[0][0] == "active"

    # --- find a manufacturer: only published machines, public fields only
    r = await client.get("/visionary/manufacturers", headers=v)
    assert r.status_code == 200, r.text
    card = next(m for m in r.json() if m["id"] == org)
    assert card["name"] == "Kaveri Moulding Works" and card["location"] == "Chennai, Tamil Nadu"
    assert card["machines"] == ["Injection Moulding"] and card["products"] == ["Paper cups"]
    assert card["capabilities"] == "Packaging" and card["category"] == "Consumer Products"
    assert card["capacity"] == 12500 and card["availability"] == "Available" and card["verified"] is False
    assert card["logo"].startswith("https://proj.supabase.co/storage/v1/object/public/")
    r = await client.get(f"/visionary/manufacturers/{org}", headers=v)
    assert r.status_code == 200
    profile = r.json()["profile"]
    assert profile["address"] == "" and "7 SIDCO" not in r.text and "9876543210" not in r.text
    assert profile["established"] == "2009" and profile["materials"] == ["PP"]
    assert profile["certifications"] == [{"name": "ISO 9001", "body": "BSI", "status": "Pending"}]
    assert (await client.get(f"/visionary/manufacturers/{uuid.uuid4()}", headers=v)).status_code == 404
    assert (await client.get("/visionary/manufacturers/not-a-uuid", headers=v)).status_code == 404

    # --- request form "Save" (draft), kept on the server
    assert (await client.get(f"/visionary/manufacturers/{org}/draft", headers=v)).json() is None
    r = await client.put(f"/visionary/manufacturers/{org}/draft", headers=v,
                         json={"machine": "Injection Moulding", "quantity": {"value": 500, "unit": "units"},
                               "required_duration": "", "manufacturing_location": "Chennai",
                               "budget": {"amount": 0, "currency": "INR"}, "timeline": "",
                               "additional_requirements": ""})
    assert r.status_code == 200, r.text
    draft = (await client.get(f"/visionary/manufacturers/{org}/draft", headers=v)).json()
    assert draft["machine"] == "Injection Moulding" and draft["quantity"]["value"] == 500

    # --- send: validation
    send = {"manufacturer_id": org, "machine": "Injection Moulding", "quantity": {"value": 1000, "unit": "units"},
            "required_duration": "1_month", "manufacturing_location": "Chennai",
            "budget": {"amount": 200000, "currency": "INR"}, "timeline": "1_3_months",
            "additional_requirements": "Food-grade ink"}
    assert (await client.post("/visionary/requests", headers=v,
                              json={**send, "machine": "Lathe"})).status_code == 422  # unpublished machine
    assert (await client.post("/visionary/requests", headers=v,
                              json={**send, "required_duration": "forever"})).status_code == 422
    assert (await client.post("/visionary/requests", headers=v,
                              json={**send, "budget": {"amount": 0, "currency": "INR"}})).status_code == 422
    assert (await client.post("/visionary/requests", headers=v,
                              json={**send, "manufacturer_id": str(uuid.uuid4())})).status_code == 404

    # --- send
    r = await client.post("/visionary/requests", headers=v, json=send)
    assert r.status_code == 201, r.text
    sent = r.json()
    assert sent["status"] == "submitted" and sent["request_id"].startswith("REQ-")
    assert sent["manufacturer_name"] == "Kaveri Moulding Works" and sent["visionary"] == "Priya Raman"
    assert sent["project_name"] == "Customized Coffee Cups" and sent["quantity"] == {"value": 1000, "unit": "units"}
    assert (await client.get(f"/visionary/manufacturers/{org}/draft", headers=v)).json() is None
    me_after_send = (await client.get("/visionary/me", headers=v)).json()
    assert me_after_send["projects"][0]["status"] == "Request sent"
    assert me_after_send["projects"][0]["stage"] == "Prototype Stage"

    # --- the manufacturer sees it in its existing dashboard and accepts it
    r = await client.get("/manufacturer/bootstrap")
    booking = r.json()["state"]["bookings"][0]
    assert booking["buyer"] == "Brew Co" and booking["status"] == "New"
    assert booking["item"] == "Injection Moulding — Customized Coffee Cups (1,000 units)"
    r = await client.patch(f"/manufacturer/booking-requests/{booking['id']}", json={"status": "accepted"})
    assert r.status_code == 200, r.text

    # --- persisted: a new sign-in (new token) gets everything back, with the new status
    r = await client.get("/visionary/me", headers=v)
    me = r.json()
    assert me["profile"] == VISIONARY and me["idea"] == IDEA and me["stage"] == "Prototype Stage"
    assert me["requirements"] == {**NEEDS, "machines": []}
    assert [x["status"] for x in me["requests"]] == ["Accepted"]
    assert me["projects"][0]["status"] == "In discussion"
    assert me["projects"][0]["stage"] == "Prototype Stage"
    assert (await client.get(f"/visionary/requests/{sent['id']}", headers=v)).json()["status"] == "Accepted"

    # --- database: request linked to engagement, opportunity and both organizations
    row = (await client.sql("""
        SELECT e.request_type, e.opportunity_id IS NOT NULL, demand.organization_type, br.unit_code,
               br.requested_capacity, op.status, d.machine_id IS NOT NULL,
               (SELECT count(*) FROM engagement_participants ep WHERE ep.engagement_id=e.id),
               (SELECT count(*) FROM marketplace_role_selections s JOIN users u ON u.id=s.user_id
                 JOIN visionary_profiles p ON p.user_id=u.id
                 WHERE p.organization_id=demand.id AND s.role_selected='demand_requester' AND s.status='active')
        FROM manufacturer_booking_requests br
        JOIN engagements e ON e.id=br.engagement_id
        JOIN organizations demand ON demand.id=br.demand_organization_id
        JOIN visionary_request_details d ON d.booking_request_id=br.id
        JOIN opportunities op ON op.id=e.opportunity_id
        WHERE br.id=:id""", id=sent["id"]))[0]
    assert tuple(row) == ("availability_request", True, "buyer", "units", 1000, "matched", True, 2, 1)

    # --- other Visionaries cannot see or touch it
    w = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    assert (await client.get(f"/visionary/requests/{sent['id']}", headers=w)).status_code == 404
    assert (await client.get("/visionary/requests", headers=w)).json() == []
    assert (await client.get("/visionary/me", headers=w)).json()["profile"] is None
    assert (await client.get(f"/visionary/manufacturers/{org}/draft", headers=w)).json() is None


async def test_permissions_and_discovery_rules(client):
    org = await make_manufacturer(client)

    # A manufacturer cannot send a request to its own company.
    assert (await client.put("/visionary/profile", json=VISIONARY)).status_code == 200
    assert (await client.put("/visionary/project/idea", json=IDEA)).status_code == 200
    r = await client.post("/visionary/requests", json={
        "manufacturer_id": org, "machine": "Injection Moulding", "quantity": {"value": 10, "unit": "units"},
        "required_duration": "1_week", "manufacturing_location": "Chennai",
        "budget": {"amount": 1000, "currency": "INR"}, "timeline": "immediately"})
    assert r.status_code == 403

    # No project yet -> request refused with a clear message.
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    r = await client.post("/visionary/requests", headers=v, json={
        "manufacturer_id": org, "machine": "Injection Moulding", "quantity": {"value": 10, "unit": "units"},
        "required_duration": "1_week", "manufacturing_location": "Chennai",
        "budget": {"amount": 1000, "currency": "INR"}, "timeline": "immediately"})
    assert r.status_code == 409 and "project" in r.json()["detail"]

    # Archived by an admin -> no longer listed; suspended owner -> no longer listed.
    ids = lambda resp: {m["id"] for m in resp.json()}  # noqa: E731
    assert org in ids(await client.get("/visionary/manufacturers", headers=v))
    await client.sql("UPDATE organizations SET is_archived=true WHERE id=CAST(:o AS uuid)", o=org)
    assert org not in ids(await client.get("/visionary/manufacturers", headers=v))
    assert (await client.get(f"/visionary/manufacturers/{org}", headers=v)).status_code == 404
    await client.sql("UPDATE organizations SET is_archived=false WHERE id=CAST(:o AS uuid)", o=org)
    await client.sql("UPDATE users SET status='suspended' WHERE clerk_user_id=:c", c=client.user)
    assert org not in ids(await client.get("/visionary/manufacturers", headers=v))
    # ...and a suspended user cannot use the Visionary API either.
    assert (await client.get("/visionary/me")).status_code == 403
    await client.sql("UPDATE users SET status='active' WHERE clerk_user_id=:c", c=client.user)


async def test_manufacturer_without_machines_offers_catalog(client):
    org = await make_manufacturer(client, publish=False)
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    assert (await client.put("/visionary/project/idea", headers=v, json=IDEA)).status_code == 200
    card = next(m for m in (await client.get("/visionary/manufacturers", headers=v)).json() if m["id"] == org)
    assert card["machines"] == []
    send = {"manufacturer_id": org, "machine": "CNC Milling", "quantity": {"value": 5, "unit": "units"},
            "required_duration": "2_weeks", "manufacturing_location": "Pune",
            "budget": {"amount": 5000, "currency": "INR"}, "timeline": "within_1_month"}
    r = await client.post("/visionary/requests", headers=v, json=send)
    assert r.status_code == 201, r.text
    # No visionary profile saved: the user's name is used as the requester.
    assert r.json()["visionary"] == "Jordan Lee"
    assert (await client.post("/visionary/requests", headers=v,
                              json={**send, "machine": "Teleporter"})).status_code == 422


# ---------------------------------------------------------------- Find a Manufacturer: matching
async def _manufacturer(client, sub, name, city, state, machines, approve=True):
    """A manufacturer owned by `sub`: details approved, profile 100% complete, the given machines
    ({"type", "subcategory", "status"}) saved; company approved unless approve=False."""
    h = auth(client, sub)
    r = await client.post("/manufacturer/account", headers=h, json={**ACCOUNT, "companyName": name,
                                                                      "contact": f"{sub}@example.com"})
    assert r.status_code == 201, r.text
    org = await approve_user(client, sub)
    profile = {**PROFILE, "company": {**PROFILE["company"], "name": name},
               "location": {**PROFILE["location"], "city": city, "state": state}}
    assert (await client.put("/manufacturer/profile", headers=h, json=profile)).status_code == 200
    for m in machines:
        r = await client.post("/manufacturer/machinery", headers=h,
                              json={**MACHINE, "type": m["type"], "subcategory": m.get("subcategory", ""),
                                    "status": m.get("status", "Published")})
        assert r.status_code == 201, r.text
    if approve:
        assert (await approve_company(client, org)).status_code == 200
    return org


async def test_find_a_manufacturer_matches_saved_requirements(client):
    t = uuid.uuid4().hex[:6]
    chennai = await _manufacturer(client, f"m1_{t}", f"Chennai Moulders {t}", "Chennai", "Tamil Nadu",
                                  [{"type": "Injection Moulding"}, {"type": "Lathe", "status": "Draft"}])
    both = await _manufacturer(client, f"m2_{t}", f"Chennai Precision {t}", "chennai ", "Tamil Nadu",
                               [{"type": "Injection Moulding"}, {"type": "5-axis mill", "subcategory": "CNC machining"}])
    furniture = await _manufacturer(client, f"m3_{t}", f"Tec Info {t}", "KANCHIPURAM", "Tamil Nadu",
                                    [{"type": "Wood Router", "subcategory": "Furniture"}])
    hidden = await _manufacturer(client, f"m4_{t}", f"Archived CNC {t}", "Chennai", "Tamil Nadu",
                                 [{"type": "CNC Machining"}])
    # not visible to Visionaries (archived by an admin): never matched, even with the right city / machine
    await client.sql("UPDATE organizations SET is_archived=true WHERE id=CAST(:o AS uuid)", o=hidden)
    ours = {chennai, both, furniture, hidden}
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")

    async def find():
        r = await client.get("/visionary/manufacturers/matches", headers=v)
        assert r.status_code == 200, r.text
        return r.json()

    # nothing saved yet: no list at all (never an unfiltered fallback)
    assert await find() == {"requirements": None, "applied": [], "notCompared": [], "manufacturers": [],
                            "listings": [], "listingsTotal": 0, "mode": "verified"}

    assert (await client.put("/visionary/project/idea", headers=v, json=IDEA)).status_code == 200
    screenshot = {**NEEDS, "budget": {"amount": 2000, "currency": "INR"}, "timeline": "immediately",
                  "machines": ["Injection Moulding", "CNC Machining", " injection moulding ", ""]}
    r = await client.put("/visionary/project/requirements", headers=v, json=screenshot)
    assert r.status_code == 200, r.text
    assert r.json()["requirements"]["machines"] == ["Injection Moulding", "CNC Machining"]  # cleaned, saved

    res = await find()
    assert res["requirements"]["machines"] == ["Injection Moulding", "CNC Machining"]
    assert res["requirements"]["manufacturing_location"] == "Chennai"
    assert res["applied"] == ["location", "machines"]
    assert [n["field"] for n in res["notCompared"]] == ["quantity", "budget", "timeline"]
    mine = [m for m in res["manufacturers"] if m["id"] in ours]
    # Kanchipuram furniture maker and the archived company are excluded; the maker offering both
    # machines (one via its subcategory, case-insensitive) comes before the one offering one.
    assert [m["id"] for m in mine] == [both, chennai]
    assert mine[0]["matchedMachines"] == ["Injection Moulding", "CNC Machining"]
    assert mine[1]["matchedMachines"] == ["Injection Moulding"]
    for m in res["manufacturers"]:  # every listed manufacturer satisfies both filters
        assert m["location"].lower().startswith("chennai") and m["matchedMachines"]

    # a draft (unpublished) machine is not offered; nothing else matches → empty
    r = await client.put("/visionary/project/requirements", headers=v, json={**screenshot, "machines": ["Lathe"]})
    assert r.status_code == 200
    assert chennai not in {m["id"] for m in (await find())["manufacturers"]}

    # the full location as shown on the card, other case / punctuation
    await client.put("/visionary/project/requirements", headers=v,
                     json={**screenshot, "manufacturing_location": "  chennai,tamil nadu ", "machines": ["cnc  MACHINING"]})
    assert [m["id"] for m in (await find())["manufacturers"] if m["id"] in ours] == [both]

    # requirements changed: Kanchipuram, no machines selected → location only; old machines gone
    await client.put("/visionary/project/requirements", headers=v,
                     json={**screenshot, "manufacturing_location": "Kanchipuram", "machines": []})
    res = await find()
    assert res["applied"] == ["location"] and res["requirements"]["machines"] == []
    assert [m["id"] for m in res["manufacturers"] if m["id"] in ours] == [furniture]
    assert (await client.get("/visionary/me", headers=v)).json()["requirements"]["machines"] == []  # refresh

    # no manufacturer in that city
    await client.put("/visionary/project/requirements", headers=v,
                     json={**screenshot, "manufacturing_location": f"Nowhere {t}"})
    assert (await find())["manufacturers"] == []

    # too many machines / too long a name are refused
    r = await client.put("/visionary/project/requirements", headers=v,
                         json={**screenshot, "machines": [f"M{i}" for i in range(31)]})
    assert r.status_code == 422
    r = await client.put("/visionary/project/requirements", headers=v, json={**screenshot, "machines": ["x" * 161]})
    assert r.status_code == 422


async def _imported(client, name, city, record_type="REAL", archived=False):
    """A company as the database import creates it: no owner, not approved, profile incomplete."""
    org = str(uuid.uuid4())
    await client.sql("""INSERT INTO organizations(id, display_name, organization_type, entry_source, status,
                                                  record_type, is_archived)
                        VALUES (CAST(:id AS uuid), :n, 'manufacturer', 'IMPORTED', 'claim_pending', :rt, :arch)""",
                     id=org, n=name, rt=record_type, arch=archived)
    await client.sql("""INSERT INTO organization_profiles(organization_id, country_name, company_category)
                        VALUES (CAST(:id AS uuid), 'India', 'Automotive & Machinery')""", id=org)
    await client.sql("""INSERT INTO facilities(organization_id, name, is_headquarters, city, state_province, country_name)
                        VALUES (CAST(:id AS uuid), 'HQ', true, :c, 'Tamil Nadu', 'India')""", id=org, c=city)
    return org


async def test_not_yet_verified_listings_from_the_import(client, monkeypatch):
    from app.core.config import get_settings

    t = uuid.uuid4().hex[:6]
    city = f"Listcity {t}"
    verified = await _manufacturer(client, f"lv_{t}", f"Verified Maker {t}", city, "Tamil Nadu",
                                   [{"type": "CNC Machining"}])
    imported = [await _imported(client, f"Imp {i:02d} {t}", city) for i in range(26)]
    wild = await _imported(client, f"A_1% Works {t}", city)
    ab1x = await _imported(client, f"AB1x Works {t}", city)                  # must not match "A_1%"
    demo = await _imported(client, f"Demo Imp {t}", city, record_type="DEMO")
    gone = await _imported(client, f"Archived Imp {t}", city, archived=True)
    elsewhere = await _imported(client, f"Elsewhere Imp {t}", f"Othercity {t}")
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    assert (await client.put("/visionary/project/idea", headers=v, json=IDEA)).status_code == 200
    needs = {**NEEDS, "manufacturing_location": city, "machines": ["CNC Machining", "Welding"]}
    assert (await client.put("/visionary/project/requirements", headers=v, json=needs)).status_code == 200

    async def find(**params):
        r = await client.get("/visionary/manufacturers/matches", headers=v, params=params)
        assert r.status_code == 200, r.text
        return r.json()

    # default (VISIONARY_SHOW_UNVERIFIED_LISTINGS off): verified manufacturers only, no listings
    res = await find()
    assert [m["id"] for m in res["manufacturers"]] == [verified]
    assert res["listings"] == [] and res["listingsTotal"] == 0

    monkeypatch.setattr(get_settings(), "visionary_show_unverified_listings", True)
    res = await find()
    # verified match first and separately; listings: same city, REAL, not archived, not the verified one
    assert [m["id"] for m in res["manufacturers"]] == [verified]
    assert res["listingsTotal"] == 28                                        # 26 + "A_1%" + "AB1x"
    ids = [m["id"] for m in res["listings"]]
    assert len(ids) == 24 and verified not in ids
    assert not {demo, gone, elsewhere} & set(ids)
    first = res["listings"][0]
    assert first["listing"] is True and first["verified"] is False and first["availability"] == "Not yet verified"
    assert first["machines"] == [] and first["matchedMachines"] == [] and first["location"] == f"{city}, Tamil Nadu"
    page2 = await find(listings_offset=24)
    assert len(page2["listings"]) == 4 and not set(ids) & {m["id"] for m in page2["listings"]}
    assert set(ids) | {m["id"] for m in page2["listings"]} == set(imported) | {wild, ab1x}
    # name search (server side), wildcards are literal
    assert [m["id"] for m in (await find(q="a_1%"))["listings"]] == [wild]
    assert (await find(q="imp 03"))["listingsTotal"] == 1
    # a listing is not a manufacturer profile and cannot receive requests
    assert (await client.get(f"/visionary/manufacturers/{imported[0]}", headers=v)).status_code == 404
    send = {"manufacturer_id": imported[0], "machine": "CNC Machining", "quantity": {"value": 10, "unit": "units"},
            "required_duration": "1_week", "manufacturing_location": city,
            "budget": {"amount": 1000, "currency": "INR"}, "timeline": "immediately"}
    assert (await client.post("/visionary/requests", headers=v, json=send)).status_code == 404


async def test_temporary_testing_mode_shows_unverified_manufacturers_that_match(client, monkeypatch):
    """VISIONARY_SHOW_UNVERIFIED_MANUFACTURERS=true (temporary, for testing): every signed-up
    manufacturer (approved or not, any % complete, Real or Demo) that matches the Visionary's
    location and machines is shown and can be selected; the "Not yet verified" imported listings
    (Real or Demo, same city) can be selected too. Each card says why it would be hidden under the real rule. Archived stays hidden.
    Off = the real rule."""
    from app.core.config import get_settings

    t = uuid.uuid4().hex[:6]
    city = f"Tempcity {t}"
    approved = await _manufacturer(client, f"ta_{t}", f"Approved Maker {t}", city, "Tamil Nadu",
                                   [{"type": "CNC Machining"}])
    pending = await _manufacturer(client, f"tp_{t}", f"Pending Maker {t}", city, "Tamil Nadu",
                                  [{"type": "CNC Machining"}])
    # signed up, but not approved and its profile not complete (no FAQ answers)
    await client.sql("UPDATE manufacturer_onboarding SET status='submitted' WHERE organization_id=CAST(:o AS uuid)",
                     o=pending)
    await client.sql("DELETE FROM manufacturer_faq_answers WHERE organization_id=CAST(:o AS uuid)", o=pending)
    demo_signed = await _manufacturer(client, f"td_{t}", f"Demo Maker {t}", city, "Tamil Nadu",
                                      [{"type": "CNC Machining"}])
    await client.sql("UPDATE organizations SET record_type='DEMO' WHERE id=CAST(:o AS uuid)", o=demo_signed)
    far = await _manufacturer(client, f"tf_{t}", f"Far Maker {t}", f"Farcity {t}", "Kerala",
                              [{"type": "Welding"}])
    listing = await _imported(client, f"Imported Maker {t}", city)
    demo_listing = await _imported(client, f"Demo Imported {t}", city, record_type="DEMO")
    gone = await _imported(client, f"Archived Imported {t}", city, archived=True)
    v = auth(client, f"vis_{uuid.uuid4().hex[:10]}")
    assert (await client.put("/visionary/project/idea", headers=v, json=IDEA)).status_code == 200
    needs = {**NEEDS, "manufacturing_location": city, "machines": ["CNC Machining"]}
    assert (await client.put("/visionary/project/requirements", headers=v, json=needs)).status_code == 200

    async def find():
        r = await client.get("/visionary/manufacturers/matches", headers=v)
        assert r.status_code == 200, r.text
        return r.json()

    # off (default): the real rule
    res = await find()
    assert [m["id"] for m in res["manufacturers"]] == [approved]
    assert res["listings"] == []                      # unverified listings hidden by default
    assert "testingNote" not in res["manufacturers"][0]

    # on: the same filters (city + machines), any approval / completeness / Real or Demo
    monkeypatch.setattr(get_settings(), "visionary_show_unverified_manufacturers", True)
    res = await find()
    ids = [m["id"] for m in res["manufacturers"]]
    assert sorted(ids) == sorted([approved, pending, demo_signed])       # not "far": other city / machine
    notes = {m["id"]: m["testingNote"] for m in res["manufacturers"]}
    assert notes[approved] == ""
    assert notes[pending] == "Testing only: Not approved · Profile 92% complete"
    assert notes[demo_signed] == "Testing only: Demo record"
    assert {m["id"] for m in res["listings"]} == {listing, demo_listing}
    assert all(m["selectable"] for m in res["listings"])
    assert {m["testingNote"] for m in res["listings"]} == {
        "Testing only: Imported company, not verified",
        "Testing only: Imported company, not verified · Demo record"}
    for org in (pending, demo_signed, listing, demo_listing):
        assert (await client.get(f"/visionary/manufacturers/{org}", headers=v)).status_code == 200
    assert (await client.get(f"/visionary/manufacturers/{gone}", headers=v)).status_code == 404
    send = {"manufacturer_id": demo_listing, "machine": "CNC Machining", "quantity": {"value": 10, "unit": "units"},
            "required_duration": "1_week", "manufacturing_location": city,
            "budget": {"amount": 1000, "currency": "INR"}, "timeline": "immediately"}
    r = await client.post("/visionary/requests", headers=v, json=send)
    assert r.status_code in (200, 201), r.text
    send["manufacturer_id"] = gone
    assert (await client.post("/visionary/requests", headers=v, json=send)).status_code == 404
