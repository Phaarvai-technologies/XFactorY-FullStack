"""XY-ADMIN-01: only authorized XfactorY staff can use /api/v1/admin.

An admin is a user with an active row in `platform_role_assignments` (existing
schema table). Admins sign in either way:
- XfactorY (Clerk) account: `Authorization: Bearer <Clerk JWT>`. The first admins are
  bootstrapped from ADMIN_EMAILS; more with `python -m app.grant_admin <email>`.
- Admin account (email + password, `python -m app.admin_account create <email>`):
  `Authorization: Bearer xya_...` session token from POST /admin/auth/login."""
from dataclasses import dataclass, field
from uuid import UUID

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin import accounts
from app.core.auth import current_actor
from app.core.config import Settings, get_settings
from app.core.database import get_session
from app.identity.registration import RegistrationRequired, ensure_registered

ADMIN_ROLES = ("platform_administrator", "platform_operator", "support_specialist", "verification_analyst")

# What each role may change (every role can view, add internal notes and edit the other admin fields).
REVIEW_ROLES = ("platform_administrator", "platform_operator", "verification_analyst")   # approve / correct / reject
CLASSIFY_ROLES = ("platform_administrator", "platform_operator")    # Real / Demo / Test, archive
ACCOUNT_ROLES = ("platform_administrator", "platform_operator", "support_specialist")    # suspend / reactivate users


def require_role(admin: "AdminContext", allowed: tuple[str, ...], message: str) -> None:
    if not set(admin.roles) & set(allowed):
        raise HTTPException(status_code=403, detail=message)
# While an admin still has a temporary password, only these admin endpoints work.
PASSWORD_CHANGE_ALLOWED = ("/admin/me", "/admin/auth/change-password")


@dataclass(frozen=True)
class AdminContext:
    user_id: UUID
    clerk_user_id: str
    email: str
    name: str
    roles: tuple[str, ...] = field(default_factory=tuple)
    auth_method: str = "clerk"  # "clerk" | "password"
    account_id: UUID | None = None
    session_token: str | None = None
    must_change_password: bool = False


async def _active_roles(session: AsyncSession, user_id: UUID) -> list[str]:
    rows = await session.execute(text("""
        SELECT platform_role FROM platform_role_assignments
        WHERE user_id=:u AND status='active' AND revoked_at IS NULL ORDER BY granted_at
    """), {"u": user_id})
    return [r[0] for r in rows if r[0] in ADMIN_ROLES]


async def grant(session: AsyncSession, user_id: UUID, role: str = "platform_administrator",
                granted_by: UUID | None = None) -> None:
    await session.execute(text("""
        INSERT INTO platform_role_assignments (user_id, platform_role, status, granted_by_user_id)
        SELECT :u, :r, 'active', :g
        WHERE NOT EXISTS (SELECT 1 FROM platform_role_assignments
                          WHERE user_id=:u AND platform_role=:r AND status='active' AND revoked_at IS NULL)
    """), {"u": user_id, "r": role, "g": granted_by})


async def current_admin(
    request: Request,
    authorization: str | None = Header(default=None),
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> AdminContext:
    token = (authorization or "").removeprefix("Bearer ").strip()
    if accounts.is_admin_session_token(token):
        return await _password_admin(request, token, session, settings)
    actor = await current_actor(request, authorization, settings)
    # Registration rule (including recognition of accounts from before explicit registration).
    registered = await ensure_registered(session, settings, actor.clerk_user_id)
    row = (await session.execute(text("""
        SELECT id, email, first_name, last_name, display_name, status, registration_completed_at
        FROM users WHERE clerk_user_id=:c
    """), {"c": actor.clerk_user_id})).first()
    # The XfactorY (Clerk) admin sign-in is for registered XfactorY accounts only. Nothing is created
    # here any more: a Clerk identity that never completed sign-up is refused (403
    # registration_required). Admin email + password accounts are unaffected.
    if row is None:
        raise RegistrationRequired()
    if row.status != "active":
        raise HTTPException(403, "This account has been suspended.")
    if row.registration_completed_at is None:
        raise RegistrationRequired()
    roles = await _active_roles(session, row.id)
    if not roles and str(row.email).lower() in settings.admin_email_list:
        await grant(session, row.id)
        await session.commit()
        roles = await _active_roles(session, row.id)
    if not roles:
        raise HTTPException(403, "Admin access only. Ask an XfactorY administrator to grant you access.")
    if registered.get("seen_stale", True):   # speed: "last seen" written at most every 5 minutes
        await _touch(session, row.id)
    name = f"{row.first_name or ''} {row.last_name or ''}".strip() or row.display_name or str(row.email)
    return AdminContext(user_id=row.id, clerk_user_id=actor.clerk_user_id, email=str(row.email),
                        name=name, roles=tuple(roles))


async def _touch(session: AsyncSession, user_id: UUID) -> None:
    await session.execute(text("""
        UPDATE users SET last_seen_at=now()
        WHERE id=:u AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes')
    """), {"u": user_id})
    await session.commit()


async def _password_admin(request: Request, token: str, session: AsyncSession, settings: Settings) -> AdminContext:
    found = await accounts.resolve(session, settings, token)
    if found is None:
        raise HTTPException(401, "Your admin session has ended. Please sign in again.")
    # Speed (14 Dec 2026): the user, the admin roles, the "change your password" flag and whether
    # "last seen" is due come in ONE query (were 3 queries plus a "last seen" write on every request).
    row = (await session.execute(text("""
        SELECT u.id, u.clerk_user_id, u.email, u.first_name, u.last_name, u.display_name, u.status,
               ARRAY(SELECT platform_role FROM platform_role_assignments
                     WHERE user_id = u.id AND status = 'active' AND revoked_at IS NULL
                     ORDER BY granted_at) AS roles,
               (SELECT must_change_password FROM admin_accounts WHERE id = :a) AS must_change,
               (u.last_seen_at IS NULL OR u.last_seen_at < now() - interval '5 minutes') AS seen_stale
        FROM users u WHERE u.id = :u
    """), {"u": found["user_id"], "a": found["account_id"]})).first()
    if row is None or row.status != "active":
        await accounts.logout(session, token)
        raise HTTPException(403, "This account has been suspended.")
    roles = [r for r in (row.roles or []) if r in ADMIN_ROLES]
    if not roles:
        raise HTTPException(403, "Admin access only. Ask an XfactorY administrator to grant you access.")
    request.state.clerk_user_id = row.clerk_user_id
    must_change = bool(row.must_change)
    if must_change and not request.url.path.endswith(PASSWORD_CHANGE_ALLOWED):
        raise HTTPException(403, "Please change your temporary password before continuing.")
    if row.seen_stale:
        await _touch(session, row.id)
    name = f"{row.first_name or ''} {row.last_name or ''}".strip() or row.display_name or str(row.email)
    return AdminContext(user_id=row.id, clerk_user_id=row.clerk_user_id, email=str(row.email), name=name,
                        roles=tuple(roles), auth_method="password", account_id=found["account_id"],
                        session_token=token, must_change_password=must_change)
