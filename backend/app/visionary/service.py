"""Visionaries portal: business rules and the JSON shapes the screens use.

Response shapes match the frontend types in src/lib/visionary/storage.ts
(VisionaryProfile, VisionaryIdea, VisionaryRequirements, ManufacturerRecord,
ManufacturingRequest) and src/lib/manufacturer/publicProfile.ts
(PublicManufacturerProfile), so the screens render the server data unchanged.
"""
import json
import logging
import re
from decimal import Decimal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.schema_check import MIGRATION_HINT
from app.identity.context import ActorContext
from app.storage.supabase import SupabaseStorage
from app.visionary.repository import VisionaryRepository, _uuid
from app.visionary.schemas import MACHINE_CATALOG

log = logging.getLogger("xy.visionary")

SCHEMA_ERROR_CODES = {"42703", "42P01", "42883"}

# manufacturer_booking_requests.status -> what the Visionary sees. "submitted" is shown as
# "Request Sent" by the screens (same as before).
REQUEST_STATUS = {
    "new": "submitted", "returned": "Returned", "accepted": "Accepted",
    "confirmation_pending": "Accepted", "confirmed": "Accepted", "booked": "Accepted",
    "declined": "Declined", "cancelled": "Cancelled",
}

# Project lifecycle shown on My Projects (separate from project_stage maturity).
PROJECT_STATUS_DRAFT = "Draft"
PROJECT_STATUS_REQUEST_SENT = "Request sent"
PROJECT_STATUS_IN_DISCUSSION = "In discussion"
PROJECT_STATUS_CLOSED = "Closed"
ACCEPTED_REQUEST_STATUSES = frozenset({"accepted", "confirmation_pending", "confirmed", "booked"})
OPEN_REQUEST_STATUSES = frozenset({"new", "returned"})


def _clean(value) -> str:
    return str(value or "").strip()


def _unique(values) -> list[str]:
    return list(dict.fromkeys(v.strip() for v in values if v and str(v).strip()))


def _int(value) -> int:
    if value is None:
        return 0
    return int(Decimal(value))


def _json(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return None
    return value


def _testing_note(org: dict, approval: str | None, completeness: int, imported: bool = False) -> str:
    """TEMPORARY testing mode: why this manufacturer would NOT be shown under the real rule
    (empty when it meets it): "Testing only: Not approved · Profile 60% complete · Demo record"."""
    parts = ["Imported company, not verified"] if imported else []
    if not imported and approval != "approved":
        parts.append("Not approved")
    if not imported and int(completeness or 0) < 100:
        parts.append(f"Profile {int(completeness or 0)}% complete")
    if (org.get("record_type") or "REAL") != "REAL":
        parts.append(f'{org["record_type"].title()} record')
    return f'Testing only: {" · ".join(parts)}' if parts else ""


def match_key(value) -> str:
    """Matching key (same rule as repository._KEY): case, spacing and , . / ( ) _ - ignored."""
    return re.sub(r"[\s,./()_-]+", " ", str(value or "").lower()).strip()


def rank_matches(records: list[dict]) -> list[dict]:
    """"Best Match" order: more of the required machines first; equal scores by company name
    (case-insensitive), then id. A total order computed here, so the ranking never depends on the
    database's collation or on the order rows happened to arrive in."""
    return sorted(records, key=lambda r: (-len(r.get("matchedMachines") or []),
                                          str(r.get("name") or "").casefold(), str(r.get("id") or "")))


# Requirements the database cannot evaluate: shown to the Visionary, never used to filter.
NOT_COMPARED = {
    "quantity": "Manufacturers record a monthly production capacity but no minimum or maximum order size, "
                "so the quantity is not used to filter.",
    "budget": "Manufacturer prices are optional and set per machine (per hour, day, unit or batch), so "
              "they cannot be compared with a project budget; the budget is not used to filter.",
    "timeline": "Manufacturer availability calendars do not record a start date that can be compared "
                "with the timeline, so it is not used to filter.",
}


def _location(row: dict) -> str:
    region = _clean(row.get("state_province")) or _clean(row.get("country"))
    return ", ".join(p for p in (_clean(row.get("city")), region) if p)


def _cert_status(value: str) -> str:
    if value == "verified":
        return "Verified"
    if value in {"expired", "suspended"}:
        return "Rejected"
    return "Pending"


def _availability(pref: dict | None) -> tuple[str, str, bool]:
    """(availability, note, has_any) with the rules the Visionary screens used."""
    pref = pref or {}
    calendar = list((_json(pref.get("calendar")) or {}).values())
    recurring = _json(pref.get("recurring")) or None
    plan = _json(pref.get("capacity")) or None
    days = (recurring or {}).get("days") or []
    has_any = bool(days) or bool(calendar) or bool((plan or {}).get("start"))
    blocked_only = bool(calendar) and "available" not in calendar and not days
    note = ""
    if days:
        window = "–".join(p for p in ((recurring or {}).get("start"), (recurring or {}).get("end")) if p)
        note = f'Available {", ".join(days)}{", " + window if window else ""}'
    elif plan and (plan.get("start") or plan.get("end")):
        note = " ".join(p for p in (f'Available from {plan["start"]}' if plan.get("start") else "",
                                    f'until {plan["end"]}' if plan.get("end") else "") if p)
    return ("Contact for availability" if blocked_only else "Currently available"), note, has_any


class VisionaryService:
    def __init__(self, session: AsyncSession, settings: Settings):
        self.repo = VisionaryRepository(session, settings.visionary_show_unverified_manufacturers)
        self.settings = settings
        self.storage = SupabaseStorage(settings)

    async def _run(self, coro):
        """Database / rule errors -> HTTP errors (same conventions as the Manufacturer API)."""
        try:
            return await coro
        except HTTPException:
            raise
        except LookupError as exc:
            raise HTTPException(404 if "not found" in str(exc).lower() else 409, str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except IntegrityError as exc:
            await self.repo.db.rollback()
            log.warning("Integrity error: %s", exc.orig)
            raise HTTPException(409, "The data conflicts with existing records") from exc
        except DBAPIError as exc:
            await self.repo.db.rollback()
            code = getattr(exc.orig, "pgcode", None) or ""
            detail = str(getattr(exc.orig, "args", [exc])[0]).split(">: ", 1)[-1]
            show = self.settings.environment.lower() != "production"
            if code in SCHEMA_ERROR_CODES:
                log.error("Database schema is out of date: %s. %s", detail, MIGRATION_HINT)
                raise HTTPException(500, f"Database schema is out of date ({detail}). {MIGRATION_HINT}" if show
                                    else "The server is being updated. Please try again shortly.") from exc
            if code.startswith("22") or code == "23514":
                raise HTTPException(422, f"Invalid value: {detail}" if show
                                    else "One of the values is not valid. Please check and try again.") from exc
            log.exception("Database error")
            raise HTTPException(500, f"Database error: {detail}" if show
                                else "Something went wrong on our side. Please try again.") from exc

    # ---------------------------------------------------------------- views
    @staticmethod
    def _profile_view(row: dict | None) -> dict | None:
        if not row:
            return None
        return {"name": row["full_name"], "role": row["role_title"], "org": row["organization_name"] or "",
                "location": row["location"], "intro": row["introduction"] or ""}

    @staticmethod
    def _idea_view(project: dict | None) -> dict | None:
        if not project:
            return None
        return {"project": project["project_name"] or "", "idea": project["idea_description"] or "",
                "product": project["product"] or "", "industry": project["industry"] or ""}

    @staticmethod
    def _project_lifecycle_status(project: dict) -> str:
        """Map opportunity + request state to the four My Projects statuses.

        Stage (Idea / Design / Prototype / Ready) stays on project_stage and is
        never mixed into this field.
        """
        opportunity_status = (project.get("opportunity_status") or "").lower()
        if opportunity_status in {"closed", "cancelled"}:
            return PROJECT_STATUS_CLOSED
        if project.get("has_accepted_request"):
            return PROJECT_STATUS_IN_DISCUSSION
        latest = (project.get("latest_request_status") or "").lower()
        if opportunity_status == "matched" or latest in OPEN_REQUEST_STATUSES | ACCEPTED_REQUEST_STATUSES:
            return PROJECT_STATUS_REQUEST_SENT
        return PROJECT_STATUS_DRAFT

    def _project_card(self, project: dict) -> dict:
        created = project.get("created_at")
        return {
            "id": str(project["id"]),
            "project": project["project_name"] or "",
            "idea": project["idea_description"] or "",
            "product": project["product"] or "",
            "industry": project["industry"] or "",
            "stage": project.get("project_stage") or "",
            "status": self._project_lifecycle_status(project),
            "requirements": self._requirements_view(project),
            "required_duration": project.get("required_duration") or "",
            "created_at": created.isoformat() if hasattr(created, "isoformat") else (created or ""),
        }

    @staticmethod
    def _requirements_view(project: dict | None) -> dict | None:
        if not project or not (project["requirements_saved_at"] or project["manufacturing_location"]
                               or project["quantity"] or project["budget_amount"] or project["timeline"]
                               # added from an accepted AI Guide suggestion, before the requirements step
                               or project.get("required_machines") or project["additional_requirements"]):
            return None
        return {"machines": list(project.get("required_machines") or []),
                "manufacturing_location": project["manufacturing_location"] or "",
                "quantity": {"value": project["quantity"] or 0, "unit": "units"},
                "budget": {"amount": _int(project["budget_amount"]), "currency": "INR"},
                "timeline": project["timeline"] or "",
                "additional_requirements": project["additional_requirements"] or ""}

    @staticmethod
    def _project_was_edited(row: dict) -> bool:
        updated = row.get("project_updated_at")
        created = row.get("created_at")
        return bool(updated and created and updated > created)

    @staticmethod
    def _request_view(row: dict) -> dict:
        status = REQUEST_STATUS.get(row["status"], row["status"])
        # A later edit of the project shows on the request. A withdrawn request stays Cancelled.
        if status == "submitted" and VisionaryService._project_was_edited(row):
            status = "Edited"
        return {
            "id": str(row["id"]), "request_id": row["request_number"],
            "manufacturer_id": str(row["manufacturer_organization_id"]),
            "manufacturer_name": row["manufacturer_name"], "project_name": row["project_name"],
            "visionary": row["visionary_name"], "machine": row["machine_name"],
            "quantity": {"value": _int(row["requested_capacity"]), "unit": "units"},
            "required_duration": row["required_duration"],
            "manufacturing_location": row["manufacturing_location"],
            "budget": {"amount": _int(row["budget_amount"]), "currency": "INR"},
            "timeline": row["timeline"], "additional_requirements": row["additional_requirements"] or "",
            "status": status,
            "created_at": row["created_at"].isoformat(),
        }

    def _group(self, details: dict) -> tuple[dict, dict, dict]:
        machines: dict = {}
        for m in details["machines"]:
            m["specs"] = _json(m["specs"]) or {}
            machines.setdefault(m["organization_id"], []).append(m)
        certs: dict = {}
        for c in details["certs"]:
            certs.setdefault(c["organization_id"], []).append(c)
        availability = {a["organization_id"]: a for a in details["availability"]}
        return machines, certs, availability

    def _record(self, org: dict, machines: list, certs: list, pref: dict | None) -> dict:
        """ManufacturerRecord (results cards)."""
        availability, _, _ = _availability(pref)
        capacity = org["stated_production_capacity"]
        return {
            "id": str(org["id"]), "name": org["display_name"], "location": _location(org),
            "category": _clean(org["company_category"]),
            "capabilities": " • ".join(_unique(m["specs"].get("industry") for m in machines)),
            "about": _clean(org["about_company"]),
            "machines": _unique(m["name"] for m in machines),
            "products": _unique(m["specs"].get("subcategory") or m["specs"].get("industry") for m in machines),
            "capacity": int(capacity) if capacity is not None else 0,
            "moq": 0,
            "availability": "Contact for availability" if availability.startswith("Contact") else "Available",
            "logo": self.storage.public_url(org["logo_object_key"]),
            "verified": org["verification_status"] == "verified" or any(c["status"] == "verified" for c in certs),
            "status": "active",
        }

    def _listing(self, org: dict) -> dict:
        """ManufacturerRecord for a not-yet-verified imported company (no machines, not bookable)."""
        record = self._record(org, [], [], None)
        record.update({"verified": False, "listing": True, "matchedMachines": [],
                       "availability": "Not yet verified",
                       # TEMPORARY testing mode: the listing can be selected (Settings flag).
                       "selectable": self.settings.visionary_show_unverified_manufacturers})
        if self.settings.visionary_show_unverified_manufacturers:
            record["testingNote"] = _testing_note(org, None, 0, imported=True)
        return record

    def _public_profile(self, org: dict, machines: list, certs: list, pref: dict | None) -> dict:
        """PublicManufacturerProfile (Manufacturer Profile page). Public fields only: no contact
        details, owner details or street address."""
        availability, note, has_any = _availability(pref)
        plan = _json((pref or {}).get("capacity")) or {}
        capacity = org["production_capacity_label"] or (
            f'{org["stated_production_capacity"]:g}' if org["stated_production_capacity"] is not None else "")

        def machine(m: dict) -> dict:
            specs = m["specs"]
            return {
                "name": _clean(m["name"]) or _clean(specs.get("subcategory")) or "Machine",
                "type": _clean(m["name"]),
                "image": self.storage.public_url(m["image_key"]),
                "capacity": _clean(specs.get("capacity")),
                "quantity": _clean(plan.get("count")) if _clean(plan.get("machine")) == _clean(m["name"]) else "",
                "availability": "Available",
                "specifications": " · ".join(p for p in (_clean(specs.get("condition")), _clean(specs.get("age")),
                                                          _clean(m["description"])) if p),
                "industry": _clean(specs.get("industry")),
            }

        return {
            "id": str(org["id"]), "name": org["display_name"],
            "logo": self.storage.public_url(org["logo_object_key"]),
            "about": _clean(org["about_company"]), "companyType": _clean(org["business_type"]),
            "industry": _clean(org["company_category"]),
            "established": str(org["establishment_year"] or ""),
            "companySize": _clean(org["organization_size"]) or (
                str(org["employee_count"]) if org["employee_count"] is not None else ""),
            "location": _location(org), "address": "",
            "processes": _unique(m["name"] for m in machines),
            "products": _unique(m["specs"].get("subcategory") for m in machines),
            "industries": _unique(m["specs"].get("industry") for m in machines),
            "materials": _unique(m["specs"].get("materialDetails") for m in machines),
            "machines": [machine(m) for m in machines],
            "capacityText": capacity,
            "availability": availability if has_any else "",
            "availabilityNote": note if has_any else "",
            "certifications": [{"name": c["name"], "body": c["body"] or "", "status": _cert_status(c["status"])}
                               for c in certs if _clean(c["name"])],
            "verified": any(c["status"] == "verified" for c in certs) or org["verification_status"] == "verified",
        }

    # ---------------------------------------------------------------- reads
    async def overview(self, actor: ActorContext) -> dict:
        """Everything the flow needs to resume where the Visionary left off."""
        async def load():
            profile = await self.repo.profile(actor.user_id)
            # Dashboard lists every project (including Closed); the wizard still
            # resumes the newest open project only.
            projects = await self.repo.projects(actor.user_id, include_closed=True)
            open_projects = [
                item for item in projects
                if (item.get("opportunity_status") or "").lower() not in {"closed", "cancelled"}
            ]
            project = open_projects[0] if open_projects else None
            requests = await self.repo.requests(actor.user_id)
            data = {
                "profile": self._profile_view(profile),
                "idea": self._idea_view(project),
                "stage": (project or {}).get("project_stage") or "",
                "requirements": self._requirements_view(project),
                "projects": [self._project_card(item) for item in projects],
                "requests": [self._request_view(r) for r in requests],
            }
            # The current project's request-form duration; only present once one is chosen.
            if (project or {}).get("required_duration"):
                data["required_duration"] = project["required_duration"]
            return data
        return await self._run(load())

    async def manufacturers(self) -> list[dict]:
        async def load():
            orgs = await self.repo.manufacturers()
            machines, certs, availability = self._group(
                await self.repo.manufacturer_details([o["id"] for o in orgs]))
            return [self._record(o, machines.get(o["id"], []), certs.get(o["id"], []), availability.get(o["id"]))
                    for o in orgs]
        return await self._run(load())

    LISTINGS_PAGE = 24

    async def matches(self, actor: ActorContext, q: str = "", listings_offset: int = 0) -> dict:
        """"Find a Manufacturer": manufacturers matching the Visionary's SAVED requirements.

        Applied in the database: location (headquarters city) and required machines (at least one
        selected machine published; manufacturers with more of them first). Quantity, budget and
        timeline are returned as `notCompared` with the reason (the database has no data to compare
        them with). Without saved requirements nothing is listed (never an unfiltered list)."""
        async def load():
            requirements = self._requirements_view(await self.repo.project(actor.user_id))
            # Which visibility rule produced the list (the TEMPORARY testing switch changes the set of
            # manufacturers that can match), so two result sets can be compared like for like.
            mode = "testing" if self.settings.visionary_show_unverified_manufacturers else "verified"
            if not requirements:
                return {"requirements": None, "applied": [], "notCompared": [], "manufacturers": [],
                        "listings": [], "listingsTotal": 0, "mode": mode}
            wanted = {match_key(m): m for m in requirements["machines"] if match_key(m)}
            location = match_key(requirements["manufacturing_location"])
            testing = self.settings.visionary_show_unverified_manufacturers
            # Same filters as always (the Visionary's location and machines). In the TEMPORARY testing
            # mode the repository also lets unapproved / incomplete / Demo manufacturers match.
            orgs = await self.repo.matching_manufacturers(location, list(wanted))
            if testing:
                statuses = await self.repo.testing_status([o["id"] for o in orgs])
            machines, certs, availability = self._group(
                await self.repo.manufacturer_details([o["id"] for o in orgs]))
            records = []
            for org in orgs:
                own = machines.get(org["id"], [])
                record = self._record(org, own, certs.get(org["id"], []), availability.get(org["id"]))
                offered = {match_key(m["name"]) for m in own} | {match_key(m["specs"].get("subcategory")) for m in own}
                record["matchedMachines"] = [name for key, name in wanted.items() if key in offered]
                if testing:
                    approval, completeness = statuses.get(org["id"], (None, 0))
                    record["testingNote"] = _testing_note(org, approval, completeness)
                records.append(record)
            records = rank_matches(records)
            applied = (["location"] if location else []) + (["machines"] if wanted else [])
            given = {"quantity": requirements["quantity"]["value"], "budget": requirements["budget"]["amount"],
                     "timeline": requirements["timeline"]}
            # Not-yet-verified directory listings (imported companies) in the same city, after the
            # verified matches. They carry no machines, so a machine requirement is not compared.
            listings, listings_total = [], 0
            if location and (testing or self.settings.visionary_show_unverified_listings):
                rows, listings_total = await self.repo.imported_listings(
                    location, " ".join(q.split())[:100], self.LISTINGS_PAGE, max(0, listings_offset))
                listings = [self._listing(row) for row in rows]
            return {"requirements": requirements, "applied": applied,
                    "notCompared": [{"field": f, "reason": NOT_COMPARED[f]} for f in ("quantity", "budget", "timeline")
                                    if given[f]],
                    "manufacturers": records, "listings": listings, "listingsTotal": listings_total,
                    "mode": mode}
        return await self._run(load())

    async def _manufacturer_org(self, manufacturer_id: str) -> dict:
        """The manufacturer's organization row, under the same visibility rule as everywhere else
        (404 otherwise). Enough for drafts, which need no machines, certificates or availability."""
        org_id = _uuid(manufacturer_id)
        orgs = await self.repo.manufacturers(str(org_id)) if org_id else []
        if not orgs:
            raise LookupError("Manufacturer not found")
        return orgs[0]

    async def _manufacturer(self, manufacturer_id: str) -> tuple[dict, list, list, dict | None]:
        org = await self._manufacturer_org(manufacturer_id)
        machines, certs, availability = self._group(await self.repo.manufacturer_details([org["id"]]))
        return org, machines.get(org["id"], []), certs.get(org["id"], []), availability.get(org["id"])

    async def manufacturer(self, manufacturer_id: str) -> dict:
        """{record, profile}: the card data and the public profile of one manufacturer."""
        async def load():
            org, machines, certs, pref = await self._manufacturer(manufacturer_id)
            return {"record": self._record(org, machines, certs, pref),
                    "profile": self._public_profile(org, machines, certs, pref)}
        return await self._run(load())

    async def requests(self, actor: ActorContext) -> list[dict]:
        return await self._run(self._requests(actor))

    async def _requests(self, actor):
        return [self._request_view(r) for r in await self.repo.requests(actor.user_id)]

    async def request(self, actor: ActorContext, request_id: UUID) -> dict:
        async def load():
            rows = await self.repo.requests(actor.user_id, request_id)
            if not rows:  # unknown id, or someone else's request
                raise LookupError("Request not found")
            return self._request_view(rows[0])
        return await self._run(load())

    # ---------------------------------------------------------------- writes
    async def save_profile(self, actor: ActorContext, data: dict) -> dict:
        await self._run(self.repo.save_profile(actor.user_id, data))
        return await self.overview(actor)

    async def save_idea(self, actor: ActorContext, data: dict, complete: bool, create_new: bool = False) -> dict:
        await self._run(self.repo.save_idea(actor.user_id, data, complete, create_new))
        return await self.overview(actor)

    async def save_stage(self, actor: ActorContext, stage: str) -> dict:
        await self._run(self.repo.save_stage(actor.user_id, stage))
        return await self.overview(actor)

    async def save_requirements(self, actor: ActorContext, data: dict, complete: bool) -> dict:
        await self._run(self.repo.save_requirements(actor.user_id, data, complete))
        return await self.overview(actor)

    async def update_project(self, actor: ActorContext, project_id: UUID, data: dict) -> dict:
        await self._run(self.repo.update_project(actor.user_id, project_id, data))
        return await self.overview(actor)

    async def cancel_request(self, actor: ActorContext, request_id: UUID) -> dict:
        await self._run(self.repo.cancel_request(actor.user_id, request_id))
        return await self.overview(actor)

    @staticmethod
    def _draft_view(org_id, row: dict | None) -> dict | None:
        if not row:
            return None
        return {"manufacturer_id": str(org_id), "machine": row["machine_name"] or "",
                "quantity": {"value": row["quantity"] or 0, "unit": "units"},
                "required_duration": row["required_duration"] or "",
                "manufacturing_location": row["manufacturing_location"] or "",
                "budget": {"amount": _int(row["budget_amount"]), "currency": "INR"},
                "timeline": row["timeline"] or "",
                "additional_requirements": row["additional_requirements"] or "",
                "status": "draft"}

    async def draft(self, actor: ActorContext, manufacturer_id: str) -> dict | None:
        async def load():
            org = await self._manufacturer_org(manufacturer_id)
            return self._draft_view(org["id"], await self.repo.draft(actor.user_id, org["id"]))
        return await self._run(load())

    async def save_draft(self, actor: ActorContext, manufacturer_id: str, data: dict) -> dict | None:
        async def save():
            org = await self._manufacturer_org(manufacturer_id)
            await self.repo.save_draft(actor.user_id, org["id"], data)
            return self._draft_view(org["id"], await self.repo.draft(actor.user_id, org["id"]))
        return await self._run(save())

    async def create_request(self, actor: ActorContext, data: dict) -> dict:
        async def create():
            org, machines, _, _ = await self._manufacturer(data["manufacturer_id"])
            if await self.repo.is_member_of(actor.user_id, org["id"]):
                raise PermissionError("You cannot send a manufacturing request to your own company.")
            if not await self.repo.booking_allowed(org["id"]):
                # Central rule (app/core/eligibility.py); separate from visibility so it can differ later.
                raise LookupError("Manufacturer not found")
            project = await self.repo.project(actor.user_id)
            if not project or not project["project_name"]:
                raise LookupError("Add your project details before sending a request.")
            # Same choice the form offers: the manufacturer's published machines, or the
            # general catalog while it has none.
            names = {m["name"].strip(): m["id"] for m in machines if m["name"]}
            allowed = names or {name: None for name in MACHINE_CATALOG}
            if data["machine"] not in allowed:
                raise ValueError("Please select one of the machines this manufacturer has available.")
            profile = await self.repo.profile(actor.user_id)
            user = await self.repo.user_row(actor.user_id)
            visionary = (profile or {}).get("full_name") or user.get("display_name") or ""
            return await self.repo.create_request(actor.user_id, org["id"], project, org, visionary, data,
                                                  allowed[data["machine"]])
        request_id = await self._run(create())
        return await self.request(actor, request_id)
