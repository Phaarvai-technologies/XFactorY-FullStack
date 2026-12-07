"""Database access for the Visionaries portal.

Every query that reads or changes a Visionary's own data is scoped by the signed-in
user's id (record ownership). Manufacturer data is only read, and only the public
fields of manufacturers that are discoverable (see DISCOVERABLE).
"""
import secrets
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import eligibility

# A manufacturer is listed for Visionaries (search, recommendations, profile page, booking
# drafts) only when the central eligibility rule allows it (app/core/eligibility.py: admin
# approval AND a 100% complete profile), while the organization is active, not archived by
# an admin, real data (not a DEMO / TEST record), and its owner's account is not suspended.
# The owner row is picked with a full tie-break (user id last): two memberships created in the same
# instant must not let the database pick a different "owner" (and visibility) from one call to the next.
_DISCOVERABLE_BASE = """
    FROM organizations o
    JOIN LATERAL (
        SELECT u.status FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = o.id AND m.status = 'active'
        ORDER BY (m.membership_role = 'owner') DESC, m.created_at, m.user_id LIMIT 1
    ) owner_user ON owner_user.status = 'active'
    LEFT JOIN organization_profiles op ON op.organization_id = o.id
    LEFT JOIN facilities f ON f.organization_id = o.id AND f.is_headquarters AND f.status <> 'suspended'
    LEFT JOIN files logo ON logo.id = op.logo_file_id
    WHERE o.organization_type = 'manufacturer' AND o.status = 'active'
      AND NOT o.is_archived AND o.record_type = 'REAL'
"""
DISCOVERABLE = _DISCOVERABLE_BASE + f"""      AND {eligibility.sql_condition("visionary_visible")}
"""
# TEMPORARY testing mode (settings.visionary_show_unverified_manufacturers): every signed-up
# manufacturer with an active owner - approved or not, complete or not, Real, Demo or Test - can
# match the Visionary's location and machines (the filters still apply). Archived, suspended /
# closed companies and suspended owners stay hidden.
DISCOVERABLE_TESTING = """
    FROM organizations o
    JOIN LATERAL (
        SELECT u.status FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = o.id AND m.status = 'active'
        ORDER BY (m.membership_role = 'owner') DESC, m.created_at, m.user_id LIMIT 1
    ) owner_user ON owner_user.status = 'active'
    LEFT JOIN organization_profiles op ON op.organization_id = o.id
    LEFT JOIN facilities f ON f.organization_id = o.id AND f.is_headquarters AND f.status <> 'suspended'
    LEFT JOIN files logo ON logo.id = op.logo_file_id
    WHERE o.organization_type = 'manufacturer' AND o.status IN ('active', 'claim_pending')
      AND NOT o.is_archived
"""

# TEMPORARY testing mode: one company by id, including "Not yet verified" imported listings
# (no owner yet) and Demo / Test records, so a Visionary can open and select it. Never archived.
ANY_MANUFACTURER_TESTING = """
    FROM organizations o
    LEFT JOIN organization_profiles op ON op.organization_id = o.id
    LEFT JOIN facilities f ON f.organization_id = o.id AND f.is_headquarters AND f.status <> 'suspended'
    LEFT JOIN files logo ON logo.id = op.logo_file_id
    WHERE o.organization_type = 'manufacturer' AND NOT o.is_archived
      AND o.status IN ('claim_pending', 'active')
"""

# Same normalisation as service.match_key: lower case, runs of spaces / , . / ( ) _ - become one
# space, trimmed ("CNC Turning/Lathe" = "cnc turning / lathe"; "Chennai, Tamil Nadu" = "chennai tamil nadu").
_KEY = "btrim(regexp_replace(lower(COALESCE({}, '')), '[[:space:],./()_-]+', ' ', 'g'))"

ORG_COLUMNS = """
    o.id, o.display_name, o.verification_status, op.company_category, op.about_company,
    op.stated_production_capacity, op.production_capacity_label, op.business_type,
    op.organization_size, op.employee_count, op.establishment_year,
    COALESCE(f.country_name, op.country_name) country, f.city, f.state_province,
    logo.object_key logo_object_key, o.record_type
"""


def _uuid(value: str) -> UUID | None:
    try:
        return UUID(str(value))
    except (TypeError, ValueError):
        return None


def request_number() -> str:
    return f"REQ-{datetime.now(timezone.utc):%Y%m%d}-{secrets.token_hex(3).upper()}"


class VisionaryRepository:
    def __init__(self, session: AsyncSession, show_unverified: bool = False):
        self.db = session
        # TEMPORARY testing switch (see Settings.visionary_show_unverified_manufacturers).
        self.show_unverified = show_unverified

    @property
    def _visible(self) -> str:
        return DISCOVERABLE_TESTING if self.show_unverified else DISCOVERABLE

    # ------------------------------------------------------------------ identity
    async def user_row(self, user_id: UUID) -> dict:
        row = (await self.db.execute(text(
            "SELECT id, display_name, email FROM users WHERE id=:u"), {"u": user_id})).mappings().first()
        return dict(row) if row else {}

    async def organization_id(self, user_id: UUID) -> UUID | None:
        """The Visionary's own 'buyer' organization, if it exists yet."""
        org = await self.db.scalar(text(
            "SELECT organization_id FROM visionary_profiles WHERE user_id=:u"), {"u": user_id})
        if org:
            return org
        return await self.db.scalar(text("""
            SELECT o.id FROM organizations o
            JOIN memberships m ON m.organization_id=o.id AND m.user_id=:u AND m.status='active'
            WHERE o.organization_type='buyer' AND o.created_by_user_id=:u AND o.status<>'closed'
            ORDER BY o.created_at LIMIT 1
        """), {"u": user_id})

    async def ensure_organization(self, user_id: UUID, display_name: str) -> UUID:
        """Creates the Visionary's buyer organization + owner membership on first save,
        and records the 'visionary' persona (demand_requester) for the user."""
        await self.db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                              {"k": f"xy-visionary-org:{user_id}"})
        org_id = await self.organization_id(user_id)
        if org_id is None:
            org_id = await self.db.scalar(text("""
                INSERT INTO organizations(display_name, organization_type, status, created_by_user_id)
                VALUES (:name, 'buyer', 'active', :u) RETURNING id
            """), {"name": display_name or "Visionary", "u": user_id})
            await self.db.execute(text("""
                INSERT INTO memberships(user_id, organization_id, membership_role, status, accepted_at)
                VALUES (:u, :o, 'owner', 'active', now())
                ON CONFLICT (organization_id, user_id) DO UPDATE SET status='active'
            """), {"u": user_id, "o": org_id})
        await self.db.execute(text("""
            INSERT INTO marketplace_role_selections(user_id, role_selected, status)
            SELECT :u, 'demand_requester', 'active'
            WHERE NOT EXISTS (SELECT 1 FROM marketplace_role_selections
                              WHERE user_id=:u AND role_selected='demand_requester' AND status='active')
        """), {"u": user_id})
        return org_id

    # ------------------------------------------------------------------ profile
    async def profile(self, user_id: UUID) -> dict | None:
        row = (await self.db.execute(text("""
            SELECT full_name, role_title, organization_name, location, introduction
            FROM visionary_profiles WHERE user_id=:u
        """), {"u": user_id})).mappings().first()
        return dict(row) if row else None

    async def save_profile(self, user_id: UUID, data: dict) -> None:
        display = data["org"] or data["name"]
        org_id = await self.ensure_organization(user_id, display)
        await self.db.execute(text("""
            INSERT INTO visionary_profiles(user_id, organization_id, full_name, role_title,
                                           organization_name, location, introduction)
            VALUES (:u, :o, :name, :role, NULLIF(:org,''), :location, NULLIF(:intro,''))
            ON CONFLICT (user_id) DO UPDATE SET full_name=EXCLUDED.full_name,
              role_title=EXCLUDED.role_title, organization_name=EXCLUDED.organization_name,
              location=EXCLUDED.location, introduction=EXCLUDED.introduction
        """), {"u": user_id, "o": org_id, **data})
        # The organization's name is what manufacturers see as the requester.
        await self.db.execute(text("""
            UPDATE organizations SET display_name=:name, primary_geography=:location, updated_at=now()
            WHERE id=:o AND organization_type='buyer'
        """), {"o": org_id, "name": display, "location": data["location"]})
        await self.db.commit()

    # ------------------------------------------------------------------ project
    async def projects(self, user_id: UUID, *, include_closed: bool = False) -> list[dict]:
        """Every project owned by this Visionary, newest first.

        Stage (product maturity) lives on visionary_projects.project_stage.
        Lifecycle status comes from opportunities.status plus the latest booking
        request for that project. Closed opportunities are omitted by default so
        the wizard still resumes the newest open project; the My Projects
        dashboard passes include_closed=True.
        """
        closed_filter = "" if include_closed else "AND op.status NOT IN ('closed','cancelled')"
        rows = (await self.db.execute(text(f"""
            SELECT vp.*, op.title project_name, op.narrative idea_description, op.status opportunity_status,
              (
                SELECT br.status FROM manufacturer_booking_requests br
                JOIN visionary_request_details d ON d.booking_request_id=br.id
                WHERE d.project_id=vp.id
                ORDER BY br.created_at DESC, br.id DESC
                LIMIT 1
              ) AS latest_request_status,
              EXISTS (
                SELECT 1 FROM manufacturer_booking_requests br
                JOIN visionary_request_details d ON d.booking_request_id=br.id
                WHERE d.project_id=vp.id
                  AND br.status IN ('accepted','confirmation_pending','confirmed','booked')
              ) AS has_accepted_request
            FROM visionary_projects vp JOIN opportunities op ON op.id=vp.opportunity_id
            WHERE vp.user_id=:u {closed_filter}
            ORDER BY vp.created_at DESC, vp.id DESC
        """), {"u": user_id})).mappings()
        return [dict(row) for row in rows]

    async def project(self, user_id: UUID) -> dict | None:
        """The Visionary's current (most recent open) project."""
        rows = await self.projects(user_id, include_closed=False)
        return rows[0] if rows else None

    async def _insert_project(self, user_id: UUID, title: str) -> None:
        user = await self.user_row(user_id)
        org_id = await self.ensure_organization(user_id, user.get("display_name") or "Visionary")
        opportunity_id = await self.db.scalar(text("""
            INSERT INTO opportunities(organization_id, created_by_user_id, owner_user_id, title, status)
            VALUES (:o, :u, :u, :title, 'draft') RETURNING id
        """), {"o": org_id, "u": user_id, "title": title})
        await self.db.execute(text("""
            INSERT INTO visionary_projects(opportunity_id, user_id) VALUES (:op, :u)
        """), {"op": opportunity_id, "u": user_id})

    async def _ensure_project(self, user_id: UUID, title: str) -> dict | None:
        current = await self.project(user_id)
        if current or not title:
            return current
        await self._insert_project(user_id, title)
        return await self.project(user_id)

    async def save_idea(self, user_id: UUID, data: dict, complete: bool, create_new: bool = False) -> None:
        if create_new:
            # "Add Project" must not overwrite the project already on the page.
            title = (data.get("project") or "").strip()
            if not title:
                await self.db.commit()
                return
            await self._insert_project(user_id, title)
            project = await self.project(user_id)
        else:
            project = await self._ensure_project(user_id, data["project"])
        if project is None:  # "Previous" before any project name was typed: nothing to keep
            await self.db.commit()
            return
        await self.db.execute(text("""
            UPDATE opportunities SET title=COALESCE(NULLIF(:title,''), title),
              narrative=NULLIF(:idea,''), updated_at=now(), version=version+1
            WHERE id=:op AND owner_user_id=:u
        """), {"op": project["opportunity_id"], "u": user_id, "title": data["project"], "idea": data["idea"]})
        await self.db.execute(text("""
            UPDATE visionary_projects SET product=NULLIF(:product,''), industry=NULLIF(:industry,''),
              idea_saved_at=CASE WHEN :complete THEN now() ELSE idea_saved_at END
            WHERE id=:id AND user_id=:u
        """), {"id": project["id"], "u": user_id, "product": data["product"],
               "industry": data["industry"], "complete": complete})
        await self.db.commit()

    async def save_stage(self, user_id: UUID, stage: str) -> None:
        project = await self.project(user_id)
        if project is None:
            raise LookupError("Tell us about your idea first")
        await self.db.execute(text("""
            UPDATE visionary_projects SET project_stage=:stage, stage_saved_at=now()
            WHERE id=:id AND user_id=:u
        """), {"id": project["id"], "u": user_id, "stage": stage})
        await self.db.commit()

    async def save_requirements(self, user_id: UUID, data: dict, complete: bool) -> None:
        project = await self.project(user_id)
        if project is None:
            raise LookupError("Tell us about your idea first")
        duration = data.get("required_duration")
        # The column is written only when the request form sends a duration, so the
        # Manufacturing needs step keeps working on a database without migration 031.
        duration_sql = "" if duration is None else "required_duration=NULLIF(:duration,''),"
        await self.db.execute(text(f"""
            UPDATE visionary_projects SET manufacturing_location=NULLIF(:location,''),
              quantity=NULLIF(:quantity,0), budget_amount=NULLIF(:budget,0), timeline=NULLIF(:timeline,''),
              additional_requirements=NULLIF(:additional,''), required_machines=CAST(:machines AS text[]),
              {duration_sql}
              requirements_saved_at=CASE WHEN :complete THEN now() ELSE requirements_saved_at END
            WHERE id=:id AND user_id=:u
        """), {"id": project["id"], "u": user_id, "location": data["manufacturing_location"],
               "quantity": data["quantity"]["value"], "budget": data["budget"]["amount"],
               "timeline": data["timeline"], "additional": data["additional_requirements"],
               "machines": list(data.get("machines") or []), "complete": complete,
               **({} if duration is None else {"duration": duration})})
        if complete:
            await self.db.execute(text("""
                UPDATE opportunities SET status='active', updated_at=now()
                WHERE id=:op AND owner_user_id=:u AND status IN ('draft','structuring')
            """), {"op": project["opportunity_id"], "u": user_id})
        await self.db.commit()

    # ------------------------------------------------------------------ manufacturers
    async def manufacturers(self, org_id: str | None = None) -> list[dict]:
        sql = f"SELECT {ORG_COLUMNS} {self._visible}"
        params: dict = {}
        if org_id is not None:
            sql += " AND o.id = :org"
            params["org"] = org_id
        sql += " ORDER BY o.display_name, o.id"
        rows = [dict(r) for r in (await self.db.execute(text(sql), params)).mappings()]
        if not rows and org_id is not None and self.show_unverified:
            # TEMPORARY testing mode: a "Not yet verified" listing can be opened and selected too.
            rows = [dict(r) for r in (await self.db.execute(
                text(f"SELECT {ORG_COLUMNS} {ANY_MANUFACTURER_TESTING} AND o.id = :org"), params)).mappings()]
        return rows

    async def matching_manufacturers(self, location: str, machines: list[str]) -> list[dict]:
        """Discoverable manufacturers (same visibility / approval rule as the list) that match the
        Visionary's saved requirements. Both values arrive normalised by the service (match_key):
        - location: the headquarters city, or "city, state" (as shown on the card), equals it;
          a manufacturer without a recorded city never matches a location requirement;
        - machines: at least one PUBLISHED machine whose name or subcategory equals one of them.
        An empty value means that requirement was not given (no filter)."""
        sql = f"SELECT {ORG_COLUMNS} {self._visible}"
        params: dict = {}
        if location:
            sql += f"""
              AND ({_KEY.format("f.city")} = :loc
                   OR {_KEY.format("concat_ws(' ', f.city, COALESCE(NULLIF(btrim(f.state_province), ''), f.country_name, op.country_name))")} = :loc)"""
            params["loc"] = location
        if machines:
            sql += f"""
              AND EXISTS (SELECT 1 FROM machines mm
                          LEFT JOIN machine_specs sub ON sub.machine_id = mm.id AND sub.spec_code = 'subcategory'
                          WHERE mm.organization_id = o.id AND mm.publication_status = 'published'
                            AND mm.status <> 'archived'
                            AND ({_KEY.format("mm.name")} = ANY(:machines)
                                 OR {_KEY.format("sub.value_text")} = ANY(:machines)))"""
            params["machines"] = machines
        sql += " ORDER BY o.display_name, o.id"
        return [dict(r) for r in (await self.db.execute(text(sql), params)).mappings()]

    async def imported_listings(self, location: str, q: str, limit: int, offset: int) -> tuple[list[dict], int]:
        """Directory listings: companies brought in by the database import (REAL records) that are
        NOT visible as verified manufacturers yet (not claimed / approved / complete). Matched on
        the headquarters city only (same rule as matching_manufacturers): the import holds no
        machines, prices or availability. Optional `q`: company name or city contains it. Read-only:
        requests are still only possible to verified manufacturers (see booking / DISCOVERABLE)."""
        where = f"""
            FROM organizations o
            LEFT JOIN organization_profiles op ON op.organization_id = o.id
            LEFT JOIN facilities f ON f.organization_id = o.id AND f.is_headquarters AND f.status <> 'suspended'
            LEFT JOIN files logo ON logo.id = op.logo_file_id
            WHERE o.organization_type = 'manufacturer' AND o.entry_source = 'IMPORTED'
              AND (o.record_type = 'REAL' OR :any_type) AND NOT o.is_archived
              AND o.status IN ('claim_pending', 'active')
              AND NOT (o.id = ANY(:verified))
              AND ({_KEY.format("f.city")} = :loc
                   OR {_KEY.format("concat_ws(' ', f.city, COALESCE(NULLIF(btrim(f.state_province), ''), f.country_name, op.country_name))")} = :loc)
              AND (:q = '' OR o.display_name ILIKE :like ESCAPE '\\' OR f.city ILIKE :like ESCAPE '\\')
        """
        # Companies that ARE visible as verified manufacturers (only approved ones can be: a short
        # list), so the listings can leave them out without evaluating the overview view per row.
        if self.show_unverified:
            # TEMPORARY testing mode: signed-up companies are already in the matches (any approval).
            verified = list((await self.db.execute(text(f"SELECT o.id {DISCOVERABLE_TESTING}"))).scalars())
        else:
            verified = list((await self.db.execute(text(f"""
                SELECT o.id FROM organizations o
                JOIN manufacturer_onboarding mo ON mo.organization_id = o.id AND mo.status = 'approved'
                WHERE o.organization_type = 'manufacturer' AND {eligibility.sql_condition("visionary_visible")}
            """))).scalars())
        params = {"loc": location, "q": q, "verified": verified, "any_type": self.show_unverified,
                  "like": "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"}
        total = await self.db.scalar(text(f"SELECT count(*) {where}"), params)
        rows = (await self.db.execute(text(f"""
            SELECT {ORG_COLUMNS} {where} ORDER BY o.display_name, o.id LIMIT :limit OFFSET :offset
        """), {**params, "limit": limit, "offset": offset})).mappings()
        return [dict(r) for r in rows], int(total or 0)

    async def testing_status(self, org_ids: list[UUID]) -> dict:
        """TEMPORARY testing mode: {organization id: (approval status, completeness %)} for the notes
        on the cards ("Not approved", "Profile 60% complete")."""
        if not org_ids:
            return {}
        rows = await self.db.execute(text("""
            SELECT organization_id, onboarding_raw_status, completeness
            FROM admin_manufacturer_overview WHERE organization_id = ANY(:ids)
        """), {"ids": org_ids})
        return {r.organization_id: (r.onboarding_raw_status, r.completeness) for r in rows}

    async def manufacturer_details(self, org_ids: list[UUID]) -> dict:
        """Published machinery, certifications and availability for the given manufacturers."""
        if not org_ids:
            return {"machines": [], "certs": [], "availability": []}
        p = {"ids": org_ids}
        machines = await self.db.execute(text("""
            SELECT m.organization_id, m.id, m.name, m.description,
                   COALESCE(jsonb_object_agg(ms.spec_code, ms.value_text)
                            FILTER (WHERE ms.spec_code IS NOT NULL), '{}'::jsonb) specs,
                   (SELECT f.object_key FROM machine_images mi JOIN files f ON f.id=mi.file_id
                    WHERE mi.machine_id=m.id ORDER BY mi.display_order LIMIT 1) image_key
            FROM machines m LEFT JOIN machine_specs ms ON ms.machine_id=m.id
            WHERE m.organization_id = ANY(:ids) AND m.publication_status='published' AND m.status<>'archived'
            GROUP BY m.id ORDER BY m.created_at, m.id
        """), p)
        certs = await self.db.execute(text("""
            SELECT oc.organization_id, ct.name, COALESCE(oc.issuer, ct.issuer) body, oc.status
            FROM organization_certifications oc JOIN certification_types ct ON ct.id=oc.certification_type_id
            WHERE oc.organization_id = ANY(:ids) ORDER BY oc.created_at, oc.id
        """), p)
        availability = await self.db.execute(text("""
            SELECT organization_id, calendar, recurring, capacity
            FROM manufacturer_availability_preferences WHERE organization_id = ANY(:ids)
        """), p)
        return {"machines": [dict(r) for r in machines.mappings()],
                "certs": [dict(r) for r in certs.mappings()],
                "availability": [dict(r) for r in availability.mappings()]}

    async def booking_allowed(self, org_id: UUID) -> bool:
        """Central booking rule (approval + 100% complete profile), checked when a request is sent."""
        if self.show_unverified:
            # TEMPORARY testing mode: any non-archived manufacturer can receive a request.
            return bool(await self.db.scalar(text(f"SELECT EXISTS(SELECT 1 {ANY_MANUFACTURER_TESTING} AND o.id = :org)"),
                                             {"org": org_id}))
        return bool(await self.db.scalar(text(f"""
            SELECT {eligibility.sql_condition("booking")} FROM organizations o WHERE o.id = :org
        """), {"org": org_id}))

    async def is_member_of(self, user_id: UUID, org_id: UUID) -> bool:
        return bool(await self.db.scalar(text("""
            SELECT EXISTS(SELECT 1 FROM memberships WHERE user_id=:u AND organization_id=:o AND status='active')
        """), {"u": user_id, "o": org_id}))

    # ------------------------------------------------------------------ drafts
    async def draft(self, user_id: UUID, org_id: UUID) -> dict | None:
        row = (await self.db.execute(text("""
            SELECT machine_name, quantity, required_duration, manufacturing_location, budget_amount,
                   timeline, additional_requirements, updated_at
            FROM visionary_request_drafts WHERE user_id=:u AND manufacturer_organization_id=:o
        """), {"u": user_id, "o": org_id})).mappings().first()
        return dict(row) if row else None

    async def save_draft(self, user_id: UUID, org_id: UUID, data: dict) -> None:
        await self.db.execute(text("""
            INSERT INTO visionary_request_drafts(user_id, manufacturer_organization_id, machine_name, quantity,
              required_duration, manufacturing_location, budget_amount, timeline, additional_requirements)
            VALUES (:u, :o, NULLIF(:machine,''), NULLIF(:quantity,0), NULLIF(:duration,''), NULLIF(:location,''),
                    NULLIF(:budget,0), NULLIF(:timeline,''), NULLIF(:additional,''))
            ON CONFLICT (user_id, manufacturer_organization_id) DO UPDATE SET
              machine_name=EXCLUDED.machine_name, quantity=EXCLUDED.quantity,
              required_duration=EXCLUDED.required_duration, manufacturing_location=EXCLUDED.manufacturing_location,
              budget_amount=EXCLUDED.budget_amount, timeline=EXCLUDED.timeline,
              additional_requirements=EXCLUDED.additional_requirements
        """), {"u": user_id, "o": org_id, "machine": data["machine"], "quantity": data["quantity"]["value"],
               "duration": data["required_duration"], "location": data["manufacturing_location"],
               "budget": data["budget"]["amount"], "timeline": data["timeline"],
               "additional": data["additional_requirements"]})
        await self.db.commit()

    # ------------------------------------------------------------------ requests
    async def create_request(self, user_id: UUID, org_id: UUID, project: dict, manufacturer: dict,
                             visionary_name: str, data: dict, machine_id: UUID | None) -> UUID:
        demand_org = await self.ensure_organization(user_id, visionary_name)
        engagement_id = await self.db.scalar(text("""
            INSERT INTO engagements(opportunity_id, demand_organization_id, supply_organization_id,
                                    request_type, type, status, created_by_user_id)
            VALUES (:op, :demand, :supply, 'availability_request', 'sourcing', 'sent', :u) RETURNING id
        """), {"op": project["opportunity_id"], "demand": demand_org, "supply": org_id, "u": user_id})
        await self.db.execute(text("""
            INSERT INTO engagement_participants(engagement_id, organization_id, user_id, role)
            VALUES (:e, :demand, :u, 'demand'), (:e, :supply, NULL, 'supply')
        """), {"e": engagement_id, "demand": demand_org, "supply": org_id, "u": user_id})
        quantity = data["quantity"]["value"]
        # What the Manufacturer dashboard shows in its booking list ("item").
        summary = f'{data["machine"]} — {project["project_name"]} ({quantity:,} units)'
        request_id = await self.db.scalar(text("""
            INSERT INTO manufacturer_booking_requests(request_number, engagement_id, demand_organization_id,
              manufacturer_organization_id, requested_by_user_id, requested_capacity, unit_code,
              requirements, status)
            VALUES (:number, :e, :demand, :supply, :u, :quantity, 'units', :summary, 'new') RETURNING id
        """), {"number": request_number(), "e": engagement_id, "demand": demand_org, "supply": org_id,
               "u": user_id, "quantity": quantity, "summary": summary})
        await self.db.execute(text("""
            INSERT INTO visionary_request_details(booking_request_id, project_id, machine_name, machine_id,
              required_duration, manufacturing_location, budget_amount, timeline, additional_requirements,
              project_name, visionary_name)
            VALUES (:r, :project, :machine, :machine_id, :duration, :location, :budget, :timeline,
                    NULLIF(:additional,''), :project_name, :visionary)
        """), {"r": request_id, "project": project["id"], "machine": data["machine"], "machine_id": machine_id,
               "duration": data["required_duration"], "location": data["manufacturing_location"],
               "budget": data["budget"]["amount"], "timeline": data["timeline"],
               "additional": data["additional_requirements"], "project_name": project["project_name"],
               "visionary": visionary_name})
        await self.db.execute(text("""
            DELETE FROM visionary_request_drafts WHERE user_id=:u AND manufacturer_organization_id=:o
        """), {"u": user_id, "o": org_id})
        await self.db.execute(text("""
            UPDATE opportunities SET status='matched', updated_at=now()
            WHERE id=:op AND owner_user_id=:u AND status IN ('draft','structuring','active')
        """), {"op": project["opportunity_id"], "u": user_id})
        await self.db.commit()
        return request_id

    async def requests(self, user_id: UUID, request_id: UUID | None = None) -> list[dict]:
        """The Visionary's own requests, oldest first (the screens show the latest)."""
        sql = """
            SELECT br.id, br.request_number, br.manufacturer_organization_id, br.requested_capacity,
                   br.status, br.created_at, br.cancellation_reason, o.display_name manufacturer_name,
                   d.machine_name, d.required_duration, d.manufacturing_location, d.budget_amount,
                   d.budget_currency, d.timeline, d.additional_requirements, d.project_name,
                   d.visionary_name, vp.updated_at project_updated_at
            FROM manufacturer_booking_requests br
            JOIN visionary_request_details d ON d.booking_request_id=br.id
            JOIN organizations o ON o.id=br.manufacturer_organization_id
            LEFT JOIN visionary_projects vp ON vp.id=d.project_id
            WHERE br.requested_by_user_id=:u
        """
        params: dict = {"u": user_id}
        if request_id is not None:
            sql += " AND br.id=:id"
            params["id"] = request_id
        sql += " ORDER BY br.created_at, br.id"
        return [dict(r) for r in (await self.db.execute(text(sql), params)).mappings()]

    async def update_project(self, user_id: UUID, project_id: UUID, data: dict) -> None:
        """Save an edit of one project. Unchanged values are left as stored."""
        row = (await self.db.execute(text("""
            SELECT vp.*, op.title project_name, op.narrative idea_description
            FROM visionary_projects vp JOIN opportunities op ON op.id=vp.opportunity_id
            WHERE vp.id=:id AND vp.user_id=:u AND op.status NOT IN ('closed','cancelled')
        """), {"id": project_id, "u": user_id})).mappings().first()
        if row is None:
            raise LookupError("Project not found")
        current = dict(row)
        title = data["project"].strip()
        idea = data["idea"].strip()
        product = data["product"].strip()
        industry = data["industry"].strip()
        stage = data["stage"].strip()
        location = data["manufacturing_location"].strip()
        additional = data["additional_requirements"].strip()
        quantity = int(data["quantity"] or 0)
        budget = int(data["budget"] or 0)
        timeline = data["timeline"] or ""
        same = (
            (current["project_name"] or "") == title
            and (current["idea_description"] or "") == idea
            and (current["product"] or "") == product
            and (current["industry"] or "") == industry
            and (current["project_stage"] or "") == stage
            and (current["manufacturing_location"] or "") == location
            and (current["additional_requirements"] or "") == additional
            and int(current["quantity"] or 0) == quantity
            and int(current["budget_amount"] or 0) == budget
            and (current["timeline"] or "") == timeline
        )
        if same:
            await self.db.commit()
            return
        await self.db.execute(text("""
            UPDATE opportunities SET title=:title, narrative=NULLIF(:idea,''), updated_at=now(), version=version+1
            WHERE id=:op AND owner_user_id=:u
        """), {"op": current["opportunity_id"], "u": user_id, "title": title, "idea": idea})
        await self.db.execute(text("""
            UPDATE visionary_projects SET product=NULLIF(:product,''), industry=NULLIF(:industry,''),
              project_stage=NULLIF(:stage,''), manufacturing_location=NULLIF(:location,''),
              quantity=NULLIF(:quantity,0), budget_amount=NULLIF(:budget,0), timeline=NULLIF(:timeline,''),
              additional_requirements=NULLIF(:additional,'')
            WHERE id=:id AND user_id=:u
        """), {"id": project_id, "u": user_id, "product": product, "industry": industry, "stage": stage,
               "location": location, "quantity": quantity, "budget": budget, "timeline": timeline,
               "additional": additional})
        if (current["project_name"] or "") != title:
            await self.db.execute(text("""
                UPDATE visionary_request_details SET project_name=:title WHERE project_id=:id
            """), {"id": project_id, "title": title})
        await self.db.commit()

    async def cancel_request(self, user_id: UUID, request_id: UUID) -> None:
        """Cancel a request the Visionary sent. The row is kept with status cancelled.

        The manufacturer is not notified and cannot accept it. It stays visible as cancelled.
        """
        row = (await self.db.execute(text("""
            SELECT id, status, engagement_id FROM manufacturer_booking_requests
            WHERE id=:id AND requested_by_user_id=:u
        """), {"id": request_id, "u": user_id})).mappings().first()
        if row is None:
            raise LookupError("Request not found")
        if row["status"] == "cancelled":
            await self.db.commit()
            return
        if row["status"] != "new":
            raise ValueError("This request can no longer be undone")
        await self.db.execute(text("""
            UPDATE manufacturer_booking_requests
            SET status='cancelled', cancelled_at=now(), cancellation_reason='Withdrawn by visionary',
                version=version+1
            WHERE id=:id AND requested_by_user_id=:u
        """), {"id": request_id, "u": user_id})
        await self.db.execute(text("""
            UPDATE engagements SET status='closed', updated_at=now()
            WHERE id=:e AND status='sent'
        """), {"e": row["engagement_id"]})
        await self.db.commit()
