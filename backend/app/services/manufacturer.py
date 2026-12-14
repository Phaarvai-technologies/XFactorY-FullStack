import asyncio
import json
import logging
import time

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import manufacturer_access as access
from app import manufacturer_approval as approval
from app import notifications
from app.core import email_templates as tpl
from app.core import eligibility
from app.core.auth import Actor
from app.core.clerk import ClerkManagement
from app.core.config import Settings
from app.core.database import SessionFactory
from app.core.email import Mailer
from app.core.schema_check import MIGRATION_HINT
from app.repositories.manufacturer import ManufacturerRepository, profile_flags
from app.storage.supabase import SupabaseStorage, decode_data_url


_TOUCH_EVERY_SECONDS = 300
_LAST_TOUCH: dict[str, float] = {}  # clerk_user_id -> time of the last 'last seen' write
log = logging.getLogger("xy.manufacturer")

# Postgres: undefined column / table / function -> migrations not applied.
SCHEMA_ERROR_CODES = {"42703", "42P01", "42883"}

# Specs stored as JSON because the frontend holds them as list / object.
JSON_SPECS = {"logistics", "pricing"}
EMPTY_PRICING = {"hour": "", "day": "", "month": "", "unit": "", "batch": ""}
EMPTY_INFRA = {"electricity": "", "water": "", "storage": "", "packaging": "", "waste": "", "qa": ""}


_notifying: set[asyncio.Task] = set()


def notify_admins_soon(settings: Settings, submitted: dict) -> None:
    """Starts notify_admins in the background (the application is already saved and committed)."""
    if not submitted or submitted.get("kind") == "update":
        return
    try:
        task = asyncio.get_running_loop().create_task(notify_admins(settings, submitted))
    except RuntimeError:  # no event loop (should not happen inside FastAPI)
        return
    _notifying.add(task)
    task.add_done_callback(_notifying.discard)


async def notify_admins(settings: Settings, submitted: dict) -> None:
    """Email every active XfactorY admin that an application (or its corrections) awaits review.
    Best effort, on its own database session: delivery is logged (email_deliveries) and never
    fails the submission."""
    try:
        async with SessionFactory() as db:
            admins = (await db.execute(text("""
                SELECT DISTINCT u.id, u.email::text AS email FROM platform_role_assignments p
                JOIN users u ON u.id = p.user_id
                WHERE p.status = 'active' AND p.revoked_at IS NULL AND u.status = 'active'
            """))).mappings().all()
            labels = {"new_company": "new company", "claim": "existing company without an owner",
                      "update_request": "registration under an existing company"}
            url = f"{settings.app_base_url.rstrip('/')}/admin/manufacturers/{submitted.get('companyId')}"
            subject, text_body, html = tpl.application_submitted(
                submitted.get("applicant") or "An applicant", submitted.get("companyName") or "",
                labels.get(submitted.get("kind"), "application"), bool(submitted.get("resubmitted")), url)
            mailer = Mailer(settings, db)
            for a in admins:
                await mailer.send(a["email"], "admin_application_submitted", subject, text_body, html,
                                  user_id=a["id"], organization_id=submitted.get("companyId"))
    except Exception as exc:  # noqa: BLE001 - a notice must never affect the saved application
        log.warning("Could not notify admins about an application: %s", exc)


async def wait_for_admin_notices() -> None:
    """Tests and shutdown: wait for admin notices still being sent."""
    if _notifying:
        await asyncio.gather(*list(_notifying), return_exceptions=True)


# The 13 required items of the completeness check (admin_manufacturer_overview r_* columns), in
# the order the manufacturer fills them in, with the words shown to the manufacturer.
REQUIRED_ITEMS = (
    ("r_first_name", "First name", "account"),
    ("r_last_name", "Last name", "account"),
    ("r_contact", "Contact email or phone", "account"),
    ("r_company_name", "Company name", "account"),
    ("r_industry", "Industry", "account"),
    ("r_account_country", "Country", "account"),
    ("r_about", "About the company", "company"),
    ("r_address", "Address", "location"),
    ("r_city", "City", "location"),
    ("r_location_country", "Country of the address", "location"),
    ("r_certification", "At least one certification", "certifications"),
    ("r_infrastructure", "Infrastructure details", "infrastructure"),
    ("r_faq", "At least one FAQ", "faq"),
)


def missing_items(flags) -> list[dict]:
    """[{key, label, section}] of the required items not done yet (empty when 100% complete)."""
    if isinstance(flags, str):
        try:
            flags = json.loads(flags)
        except ValueError:
            flags = None
    if not isinstance(flags, dict):
        return []
    return [{"key": k.removeprefix("r_"), "label": label, "section": section}
            for k, label, section in REQUIRED_ITEMS if not flags.get(k)]


def _status(machine: dict) -> str:
    if machine["status"] == "archived":
        return "Archived"
    return {"published": "Published", "hidden": "Unpublished", "draft": "Draft"}.get(
        machine["publication_status"], "Draft")


def _booking_status(value: str) -> str:
    if value in {"confirmed", "booked"}:
        return "Booked"
    if value in {"accepted", "confirmation_pending"}:
        return "Reserved"
    if value in {"declined", "cancelled"}:
        return "Cancelled"
    return "New"


def _cert_status(value: str) -> str:
    if value == "verified":
        return "Verified"
    if value in {"expired", "suspended"}:
        return "Rejected"
    return "Pending"


def _json_or_none(value):
    if value is None:
        return None
    return json.loads(value) if isinstance(value, (str, bytes)) else dict(value)


def _json_list(value) -> list:
    """A json array column: already decoded by the driver, or JSON text."""
    if value is None:
        return []
    return list(json.loads(value) if isinstance(value, (str, bytes)) else value)


def _first_incomplete(completed: list[int], total: int) -> int | None:
    return next((n for n in range(1, total + 1) if n not in completed), None)


def _legacy_steps(flags: dict) -> list[int]:
    steps = set()
    if any(flags.values()): steps.add(1)
    if flags["company"]: steps.add(2)
    if flags["location"]: steps.add(3)
    if flags["certs"]: steps.add(4)
    if flags["infra"] and flags["faq"]: steps.add(5)
    return sorted(steps)


def _decode_spec(code: str, value):
    """machine_specs.value_text -> the frontend value (strings stay strings)."""
    if value is None:
        return "" if code not in JSON_SPECS else None
    if code in JSON_SPECS:
        try:
            return json.loads(value)
        except (TypeError, json.JSONDecodeError):
            return None
    return value


class ManufacturerService:
    def __init__(self, session: AsyncSession, settings: Settings):
        self.repo = ManufacturerRepository(session)
        self.settings = settings
        self.storage = SupabaseStorage(settings)
        self.clerk = ClerkManagement(settings)
    async def search_companies(self, actor: Actor, query: str) -> list[dict]:
        """Search listed manufacturer companies (live database, ranked)."""
        if len(query.strip()) < 2:
            return []
        user_id = await self._run(self.repo.user_id_for(actor.clerk_user_id))
        return await self._run(self.repo.search_companies(query, user_id))

    async def company_details(self, actor: Actor, company_id: str) -> dict:
        """Saved details of the selected company record (form prefill; read-only)."""
        user_id = await self._run(self.repo.user_id_for(actor.clerk_user_id))
        return await self._run(self.repo.company_details(company_id, user_id))

    # ---------------------------------------------------------------- helpers
    async def _run(self, coro):
        try:
            return await coro
        except HTTPException:
            raise
        except LookupError as exc:
            raise HTTPException(404 if "not found" in str(exc) else 409, str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc
        except IntegrityError as exc:
            await self.repo.db.rollback()
            log.warning("Integrity error: %s", exc.orig)
            raise HTTPException(409, "The data conflicts with existing records") from exc
        except DBAPIError as exc:
            await self.repo.db.rollback()
            code = getattr(exc.orig, "pgcode", None) or ""
            detail = str(getattr(exc.orig, "args", [exc])[0]).split(">: ", 1)[-1]
            # In production the database's own message (table / column names) stays in the
            # server log; users get a plain message. Development keeps the details.
            show = self.settings.environment.lower() != "production"
            if code in SCHEMA_ERROR_CODES:
                log.error("Database schema is out of date: %s. %s", detail, MIGRATION_HINT)
                raise HTTPException(500, f"Database schema is out of date ({detail}). {MIGRATION_HINT}" if show
                                    else "The server is being updated. Please try again shortly.") from exc
            if code.startswith("22") or code == "23514":  # bad value / check constraint
                log.warning("Invalid value: %s", detail)
                raise HTTPException(422, f"Invalid value: {detail}" if show
                                    else "One of the values is not valid. Please check and try again.") from exc
            log.exception("Database error")
            raise HTTPException(500, f"Database error: {detail}" if show
                                else "Something went wrong on our side. Please try again.") from exc

    async def ensure_actor(self, actor: Actor) -> dict:
        """Returns the DB context; creates the Manufacturer organization / membership on first
        use. Only reached for REGISTERED users: every manufacturer route depends on
        `registered_actor`, which refuses Clerk identities that never completed sign-up, so the
        users row always exists here and is never created from a read."""
        try:
            ctx = await self._run(self.repo.context(actor))
        except HTTPException as exc:
            if exc.status_code != 409:
                raise
            profile = await self.clerk.actor_profile(actor)
            await self._run(self.repo.sync_actor(actor, profile))
            ctx = await self._run(self.repo.context(actor))
        # "Last seen" changes at most every 5 minutes; skip the database write in between
        # (it costs two round trips on every request otherwise).
        now = time.monotonic()
        if now - _LAST_TOUCH.get(actor.clerk_user_id, -1e9) >= _TOUCH_EVERY_SECONDS:
            await self.repo.touch_last_seen(actor.clerk_user_id)
            _LAST_TOUCH[actor.clerk_user_id] = now
        return ctx

    async def _image_file(self, ctx: dict, data_url: str, purpose: str, folder: str):
        image = decode_data_url(data_url)
        if image is None:
            return None
        existing = await self.repo.find_file(ctx, image, purpose)
        if existing:
            return existing
        uploaded = await self.storage.upload(image, f'{ctx["organization_id"]}/{folder}')
        return await self.repo.add_file(ctx, uploaded, purpose)

    # ---------------------------------------------------------------- read model
    async def bootstrap(self, actor: Actor) -> dict:
        """Everything ManufacturerApp needs: `state` (ManufacturerState) and `profileData`."""
        ctx = await self.ensure_actor(actor)
        names_filled = False
        if not (ctx.get("first_name") and ctx.get("last_name")):
            # No name saved yet (e.g. the user record was created before Clerk had
            # one): copy it from Clerk once so the onboarding form can be prefilled.
            try:
                clerk_profile = await self.clerk.actor_profile(actor)
                await self.repo.fill_missing_names(ctx, clerk_profile.get("first_name"),
                                                   clerk_profile.get("last_name"))
                names_filled = True
            except Exception as exc:  # noqa: BLE001 - prefill is a convenience
                log.info("Could not read the name from Clerk: %s", exc)
        # Reuse the context just read (one database trip less), unless the names were just filled in.
        raw = await self._run(self.repo.snapshot(actor, ctx=None if names_filled else ctx))
        snapshot = self._with_approval(raw["profile"], self.view(raw))
        # Approval-first: what this user may use now (remaining sections stay locked until approval).
        row = _json_or_none(raw["profile"].get("access_row")) or None
        snapshot["approval"]["access"] = await self._run(access.state(self.repo.db, raw["context"], self.settings, row))
        # Magic-link flow: details the XfactorY team entered wait for "Confirm details" (from the
        # same snapshot query: no extra database round trip).
        p = raw["profile"]
        snapshot["details"] = {"source": p.get("details_source"), "at": p.get("details_source_at"), "by": "",
                               "reviewedAt": p.get("details_reviewed_at"), "reviewedBy": "",
                               "approvalStatus": p.get("approval_status"),
                               "feedback": p.get("rejection_reason")
                               if p.get("approval_status") == "changes_requested" else None}
        return snapshot

    async def confirm_details(self, actor: Actor) -> dict:
        """The manufacturer checked the details the XfactorY team entered for them."""
        from app import invitations
        ctx = await self._gated(actor, profile=True)
        return await self._run(invitations.confirm_details(self.repo.db, ctx["organization_id"], ctx["user_id"]))

    async def _gated(self, actor: Actor, profile: bool = False) -> dict:
        """Context for a write below the basic details form. Never creates anything: a user without a
        manufacturer workspace (details form not sent) is refused like any other locked section."""
        try:
            ctx = await self._run(self.repo.context(actor))
        except HTTPException as exc:
            if exc.status_code != 409:   # 409: no manufacturer workspace yet
                raise
            raise HTTPException(403, access.NOT_SUBMITTED_MESSAGE) from exc
        await self._require_access(ctx, profile=profile)
        return ctx

    async def _require_access(self, ctx: dict, profile: bool = False) -> None:
        """Every manufacturer write below the basic details form: refused (403) until XfactorY approves
        the user's application; the shared company profile needs the company's owner / admin."""
        await self._run(access.require(self.repo.db, ctx, self.settings, profile=profile))

    @staticmethod
    def _with_approval(p: dict, snapshot: dict) -> dict:
        """Owner's own view: details awaiting review are shown as entered (the main record is
        unchanged until approval), plus approval status and eligibility, tracked separately.
        Everything comes from the one snapshot query (no extra database round trips)."""
        latest = _json_or_none(p.get("latest_submission"))
        if latest and latest["status"] in approval.OPEN:
            staged = latest.get("payload") or {}
            account = snapshot["state"]["account"]
            account.update(companyName=staged.get("companyName") or account["companyName"],
                           companyType=staged.get("companyType") or account["companyType"],
                           country=staged.get("country") or account["country"],
                           capacity=staged.get("capacity") or account["capacity"])
            snapshot["profileData"]["company"]["name"] = account["companyName"]
            if staged.get("contactEmail") or staged.get("contactPhone"):
                email = staged.get("contactEmail") or ""
                snapshot["state"]["contact"] = {"email": email, "phone": "" if email else (staged.get("contactPhone") or "")}
        org_status = p.get("approval_status")
        status = latest["status"] if latest else ("approved" if org_status == "approved" else "not_submitted")
        if latest and latest["status"] in ("rejected", "approved") and org_status == "approved":
            status = "approved"  # e.g. a rejected change to an approved company: company stays approved
        snapshot["approval"] = {
            "status": status,
            "kind": latest["kind"] if latest else None,
            "selectedCompanyId": latest.get("selected_company_id") if latest else None,
            "feedback": latest.get("review_feedback") if latest else None,
            "submittedAt": latest.get("updated_at") if latest else None,
            "reviewedAt": latest.get("reviewed_at") if latest else None,
            "eligibility": eligibility.evaluate(org_status, p.get("completeness"), p.get("record_type")),
            # The user's own update requests for companies managed by someone else: their own
            # proposed values, status and the admin's feedback only (no data of that company).
            "updateRequests": [{
                "id": str(r["id"]), "status": r["status"], "companyId": str(r["company_id"]),
                "companyName": r["company_name"], "proposed": r.get("proposed") or {},
                "feedback": r.get("review_feedback"), "submittedAt": r.get("created_at"),
                "updatedAt": r.get("updated_at"), "reviewedAt": r.get("reviewed_at"),
            } for r in _json_list(p.get("update_requests"))],
        }
        return snapshot

    def view(self, raw: dict) -> dict:
        """Frontend snapshot from repository data (also used read-only by the admin)."""
        p, ctx = raw["profile"], raw["context"]
        asset = self.storage.public_url

        certs = [{"name": x["name"], "body": x.get("body") or "", "fileName": x.get("document_file_name") or "",
                  "status": _cert_status(x["status"])} for x in raw["certifications"]]
        infra = {**EMPTY_INFRA, **{k: v for k, v in raw["infrastructure"].items() if k in EMPTY_INFRA}}
        faqs = [{"q": x["q"], "a": x["a"] or ""} for x in raw["faqs"]]

        images_by_machine: dict[str, list] = {}
        for image in raw["images"]:
            images_by_machine.setdefault(str(image["machine_id"]), []).append(
                {"src": asset(image["object_key"]), "primary": image["display_order"] == 0})

        progress_rows = raw["progress"]
        open_drafts = {str(r["record_id"]): r for r in progress_rows
                       if r["form_key"] == "machinery" and r["status"] == "draft"}
        machinery, machinery_draft = [], None
        for row in raw["machines"]:
            specs = {key: _decode_spec(key, value) for key, value in dict(row["specs"]).items()}
            view = ({
                "id": str(row["id"]),
                "industry": specs.get("industry", ""), "subcategory": specs.get("subcategory", ""),
                "type": row["name"], "capacity": specs.get("capacity", ""), "age": specs.get("age", ""),
                "condition": specs.get("condition", ""), "technical": row["description"] or "",
                "images": images_by_machine.get(str(row["id"]), []),
                "rawMatStatus": specs.get("rawMatStatus", ""), "materialDetails": specs.get("materialDetails", ""),
                "laborType": specs.get("laborType", ""), "workerCount": specs.get("workerCount", ""),
                "workerRoles": specs.get("workerRoles", ""), "logistics": specs.get("logistics") or [],
                "logisticsPartner": specs.get("logisticsPartner", ""),
                "pricing": {**EMPTY_PRICING, **(specs.get("pricing") or {})},
                "insurance": specs.get("insurance", ""), "status": _status(row),
            })
            draft_progress = open_drafts.get(str(row["id"]))
            if draft_progress is None:
                machinery.append(view)                  # a finished listing
            elif machinery_draft is None or draft_progress["updated_at"] > machinery_draft["_updated"]:
                # unfinished wizard: not a listing yet; offered for "continue where you left off"
                completed = sorted(draft_progress["completed_steps"])
                machinery_draft = {
                    "id": str(row["id"]), "data": {k: v for k, v in view.items() if k not in ("id", "status")},
                    "currentStep": draft_progress["current_step"], "completedSteps": completed,
                    "resumeStep": _first_incomplete(completed, draft_progress["total_steps"]) or draft_progress["total_steps"],
                    "_updated": draft_progress["updated_at"],
                }
        if machinery_draft:
            machinery_draft.pop("_updated")

        bookings = [{
            "id": str(x["id"]), "buyer": x["buyer"], "item": x["item"],
            "date": x["requested_start_date"].strftime("%b %d, %Y").replace(" 0", " ")
            if x["requested_start_date"] else "Date not set",
            "status": _booking_status(x["status"]),
        } for x in raw["bookings"]]

        country = p.get("facility_country") or ""
        capacity = p.get("production_capacity_label") or (
            f'{p["stated_production_capacity"]:g}' if p.get("stated_production_capacity") is not None else "")
        profile_data = {
            "company": {
                "name": p.get("display_name") or "", "logo": asset(p.get("logo_object_key")),
                "cover": asset(p.get("cover_object_key")), "about": p.get("about_company") or "",
                "vision": p.get("vision") or "", "estYear": str(p.get("establishment_year") or ""),
                "employees": "" if p.get("employee_count") is None else str(p["employee_count"]),
                "businessType": p.get("business_type") or "", "orgSize": p.get("organization_size") or "",
            },
            "location": {
                "address": p.get("address_line1") or "", "city": p.get("city") or "",
                "state": p.get("state_province") or "", "country": country, "zip": p.get("postal_code") or "",
                "pin": p.get("map_pin"), "sez": p.get("sez_status") or "Not in SEZ",
                "serviceableAreas": list(p.get("serviceable_areas") or []),
            },
            "certifications": certs, "infra": infra, "faqs": faqs,
        }
        contact_email = p.get("contact_email") or ""
        availability = raw["availability"]
        state = {
            "account": {
                "firstName": ctx.get("first_name") or "", "lastName": ctx.get("last_name") or "",
                "companyName": p.get("display_name") or "", "companyType": p.get("company_category") or "",
                "country": p.get("account_country") or "", "dob": str(ctx.get("date_of_birth") or ""),
                "phone": ctx.get("phone") or "", "capacity": capacity,
                # the registering user's personal email (never the company's contact email)
                "personalEmail": ctx.get("personal_email") or "",
            },
            "contact": {"email": contact_email, "phone": "" if contact_email else (p.get("contact_phone") or "")},
            "epic2": {
                "companyDetailsDone": bool(p.get("company_information_completed")),
                "locationDone": bool(p.get("location_completed")), "certifications": certs,
                "infraDone": bool(p.get("infrastructure_completed")), "faqs": faqs,
            },
            "serviceableAreas": profile_data["location"]["serviceableAreas"],
            "machinery": machinery,
            "calendar": availability.get("calendar") or {},
            "recurring": availability.get("recurring"),
            "capacity": availability.get("capacity"),
            "bookings": bookings,
        }
        # Dashboard progress, computed from what is saved (same formula the UI used).
        flags = profile_flags(profile_data)
        state["epic2"].update(companyDetailsDone=flags["company"], locationDone=flags["location"],
                              infraDone=flags["infra"])
        profile_row = next((r for r in progress_rows if r["form_key"] == "company_profile"), None)
        if profile_row:
            completed = sorted(profile_row["completed_steps"])
            status, current = profile_row["status"], profile_row["current_step"]
        else:  # accounts from before step tracking: derive from saved content
            completed = _legacy_steps(flags)
            status = "completed" if len(completed) == 5 else "draft"
            current = _first_incomplete(completed, 5) or 1
        profile_progress = {
            "status": status, "currentStep": current, "completedSteps": completed,
            "resumeStep": _first_incomplete(completed, 5) or 1,
            # One number everywhere (14 Dec 2026): the same completeness the admin sees and the
            # Visionary visibility rule uses (required items saved in the database). The old
            # wizard-section estimate is only a fallback when the company has no overview row.
            "percentage": (int(p["completeness"]) if p.get("completeness") is not None
                           else round(15 + sum(flags.values()) / 5 * 85)),
            # the required items still missing, e.g. [{"key": "faq", "label": "At least one FAQ", ...}]
            "missing": missing_items(p.get("required_items")),
            "checklist": {"companyDetailsDone": flags["company"], "locationDone": flags["location"],
                          "certsDone": flags["certs"], "infraDone": flags["infra"], "faqDone": flags["faq"]},
        }
        return {"accountExists": bool(p.get("personal_information_completed")),
                # Saved user record (from Clerk sign-up) used to prefill onboarding.
                "user": {"firstName": ctx.get("first_name") or "", "lastName": ctx.get("last_name") or "",
                         "email": ctx.get("email") or "", "personalEmail": ctx.get("personal_email") or ""},
                "state": state, "profileData": profile_data,
                "profileProgress": profile_progress, "machineryDraft": machinery_draft}

    # ---------------------------------------------------------------- mutations
    async def create_account(self, actor: Actor, data: dict) -> dict:
        await self.ensure_actor(actor)
        result = await self._run(self.repo.create_account(actor, data, self.settings))
        # In the background: one email per admin, each up to the SMTP / Brevo timeout, must not
        # hold up the applicant's response.
        notify_admins_soon(self.settings, result.get("submitted") or {})
        if result["names_changed"]:
            try:
                await self.clerk.update_user_name(actor.clerk_user_id, data["firstName"].strip(),
                                                  data["lastName"].strip())
            except Exception as exc:  # noqa: BLE001 - the database already has the new name
                log.warning("Saved the new name, but could not update it in Clerk: %s", exc)
        snapshot = await self.bootstrap(actor)
        # What this submission became (new company / claim / update / update request for admin
        # review), so the form can show the matching confirmation.
        snapshot["submitted"] = result.get("submitted")
        return snapshot

    async def update_profile(self, actor: Actor, changes: dict, progress: dict | None = None) -> dict:
        """PATCH /manufacturer/profile: apply only the changed fields, then return
        the record freshly read back from the database."""
        ctx = await self._gated(actor, profile=True)
        company = changes.get("company") or {}
        assets: dict = {}
        for key in ("logo", "cover"):
            if key not in company:
                continue                      # image not touched
            value = company[key] or ""
            if not value:
                assets[key] = None            # user removed the image
            elif value.startswith("data:"):   # new image -> upload (deduplicated)
                assets[key] = await self._run(self._image_file(ctx, value, f"company_{key}", "profile"))
            # an existing https URL means "keep the current image": nothing to write
        await self._run(self._save_profile_step(actor, ctx, changes, assets, progress))
        snapshot = await self.bootstrap(actor)
        await self._run(self.repo.set_onboarding_flags(actor, profile_flags(snapshot["profileData"])))
        return snapshot

    async def _save_profile_step(self, actor, ctx, changes, assets, progress) -> None:
        """Data + step progress in ONE transaction: if the step fails validation,
        nothing from this request is saved and the wizard stays on the step."""
        await self.repo.update_profile(actor, changes, assets, commit=False)
        if progress:
            if progress.get("completed"):
                errors = await self.repo.profile_step_errors(ctx, progress["step"])
                if errors:
                    await self.repo.db.rollback()
                    raise ValueError(" ".join(errors))
            await self.repo.save_progress(ctx, "company_profile", ctx["organization_id"],
                                          self.repo.PROFILE_STEPS, progress)
        await self.repo.db.commit()

    async def replace_profile(self, actor: Actor, data: dict) -> dict:
        """PUT (kept for older clients): the whole wizard document. A null logo/cover
        means "unchanged" here, as before."""
        for key in ("logo", "cover"):
            if not data["company"].get(key):
                data["company"].pop(key, None)
        return await self.update_profile(actor, data)

    async def create_machinery(self, actor: Actor, data: dict) -> dict:
        ctx = await self._gated(actor)
        images = []
        for item in data.get("images", []):
            file_id = await self._run(self._image_file(ctx, item.get("src", ""), "machine_image", "machines"))
            if file_id:
                images.append((file_id, bool(item.get("primary"))))
        await self._run(self.repo.create_machinery(actor, data, images))
        return await self.bootstrap(actor)

    async def _machinery_images(self, ctx: dict, images: list[dict] | None):
        """data: URL -> upload (deduplicated); our own https URL -> existing file."""
        if images is None:
            return None
        base = self.storage.public_base() + "/"
        resolved = []
        for item in images:
            src = item.get("src") or ""
            if src.startswith("data:"):
                file_id = await self._image_file(ctx, src, "machine_image", "machines")
            elif src.startswith(base):
                file_id = await self.repo.find_file_by_key(ctx, src[len(base):])
                if not file_id:
                    raise ValueError("One of the images could not be found. Please upload it again.")
            else:
                raise ValueError("Images must be PNG, JPG or WebP uploads.")
            resolved.append((file_id, bool(item.get("primary"))))
        return resolved

    async def create_machinery_draft(self, actor: Actor, client_key, changes: dict, progress: dict | None) -> dict:
        ctx = await self._gated(actor)
        images = await self._run(self._machinery_images(ctx, changes.get("images")))
        await self._run(self.repo.create_machinery_draft(actor, client_key, changes, images, progress))
        return await self.bootstrap(actor)

    async def update_machinery_draft(self, actor: Actor, machine_id: str, changes: dict,
                                     progress: dict | None, finish: str | None) -> dict:
        ctx = await self._gated(actor)
        images = await self._run(self._machinery_images(ctx, changes.get("images")))
        await self._run(self.repo.update_machinery_draft(actor, machine_id, changes, images, progress, finish))
        return await self.bootstrap(actor)

    async def patch_availability(self, actor: Actor, changes: dict) -> dict:
        await self._gated(actor)
        await self._run(self.repo.patch_availability(actor, changes))
        return await self.bootstrap(actor)

    async def set_machinery_status(self, actor: Actor, machine_id: str, status: str) -> dict:
        await self._gated(actor)
        await self._run(self.repo.set_machinery_status(actor, machine_id, status))
        return await self.bootstrap(actor)

    async def save_availability(self, actor: Actor, data: dict) -> dict:
        await self._gated(actor)
        await self._run(self.repo.save_availability(actor, data))
        return await self.bootstrap(actor)

    # ---------------------------------------------------------------- notifications from XfactorY admins
    async def notifications(self, actor: Actor) -> dict:
        ctx = await self.ensure_actor(actor)
        return await notifications.for_user(self.repo.db, ctx["user_id"], ctx["organization_id"])

    async def mark_notifications_read(self, actor: Actor, ids: list[str] | None) -> dict:
        ctx = await self.ensure_actor(actor)
        await notifications.mark_read(self.repo.db, ctx["user_id"], ids)
        return await notifications.for_user(self.repo.db, ctx["user_id"], ctx["organization_id"])

    async def notifications_popup_seen(self, actor: Actor) -> dict:
        ctx = await self.ensure_actor(actor)
        await notifications.popup_seen(self.repo.db, ctx["user_id"])
        return await notifications.for_user(self.repo.db, ctx["user_id"], ctx["organization_id"])

    async def decide_booking(self, actor: Actor, booking_id: str, status: str) -> dict:
        await self._gated(actor)
        await self._run(self.repo.update_booking(actor, booking_id, status))
        return await self.bootstrap(actor)
