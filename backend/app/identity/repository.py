from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.identity.schemas import sort_roles


# Frontend persona ids (src/types/personas.ts) -> marketplace_role_selections.role_selected
PERSONA_TO_DB_ROLE = {
    "manufacturer": "manufacturer",
    "visionary": "demand_requester",
    "vendor": "vendor",
    "logistics_provider": "logistics_provider",
    "labour_supplier": "labor_supplier",
    "legal_writer": "legal_compliance",
    "investor": "investor",
    "market_lead": "market_lead",
}
DB_ROLE_TO_PERSONA = {v: k for k, v in PERSONA_TO_DB_ROLE.items()}


async def upsert_user(
    session: AsyncSession,
    *,
    clerk_user_id: str,
    email: str,
    display_name: str,
    first_name: str | None = None,
    last_name: str | None = None,
    email_verified: bool = False,
) -> UUID:
    if email_verified:
        # A staff-only admin account (python -m app.admin_account) reserved this email before the
        # person signed up with XfactorY. Their verified XfactorY sign-in takes over that same user record,
        # so both sign-in methods lead to one person.
        await session.execute(text("""
            UPDATE users SET clerk_user_id = :clerk_user_id, updated_at = now()
            WHERE email = CAST(:email AS citext) AND clerk_user_id LIKE 'local-admin:%'
              AND NOT EXISTS (SELECT 1 FROM users WHERE clerk_user_id = :clerk_user_id)
        """), {"clerk_user_id": clerk_user_id, "email": email})
    result = await session.execute(
        text("""
            INSERT INTO users (
                clerk_user_id, email, display_name, first_name, last_name, status
            ) VALUES (
                :clerk_user_id, :email, :display_name, :first_name, :last_name, 'active'
            )
            ON CONFLICT (clerk_user_id) DO UPDATE SET
                -- Only a verified address replaces the stored one (an unverified address could be
                -- someone else's, e.g. an admin's, typed into the person's Clerk profile).
                email = CASE WHEN :email_verified THEN EXCLUDED.email ELSE users.email END,
                display_name = EXCLUDED.display_name,
                first_name = COALESCE(EXCLUDED.first_name, users.first_name),
                last_name = COALESCE(EXCLUDED.last_name, users.last_name),
                -- An admin suspension survives Clerk updates; a deleted-then-returning user is reactivated.
                status = CASE WHEN users.status = 'suspended' THEN 'suspended' ELSE 'active' END,
                updated_at = now()
            RETURNING id
        """),
        {
            "clerk_user_id": clerk_user_id,
            "email": email,
            "display_name": display_name or email,
            "first_name": first_name,
            "last_name": last_name,
            "email_verified": bool(email_verified),
        },
    )
    user_id = result.scalar_one()
    await session.execute(
        text("""
            INSERT INTO user_auth_identities (
                user_id, provider, provider_subject, contact_verified_at,
                last_authenticated_at
            ) VALUES (
                :user_id, 'clerk', :subject,
                CASE WHEN :verified THEN now() ELSE NULL END, now()
            )
            ON CONFLICT (provider, provider_subject) DO UPDATE SET
                user_id = EXCLUDED.user_id,
                contact_verified_at = COALESCE(
                    user_auth_identities.contact_verified_at,
                    EXCLUDED.contact_verified_at
                ),
                last_authenticated_at = now()
        """),
        {"user_id": user_id, "subject": clerk_user_id, "verified": email_verified},
    )
    return user_id


async def get_user_by_clerk_id(session: AsyncSession, clerk_user_id: str):
    result = await session.execute(
        text("""
            SELECT id, clerk_user_id, email, display_name, first_name, last_name,
                   phone, status, created_at, updated_at,
                   registration_completed_at, registration_method
            FROM users
            WHERE clerk_user_id = :clerk_user_id
        """),
        {"clerk_user_id": clerk_user_id},
    )
    return result.mappings().one_or_none()


async def deactivate_user(session: AsyncSession, clerk_user_id: str) -> None:
    await session.execute(
        text("""
            UPDATE users
            SET status = 'deactivated', updated_at = now()
            WHERE clerk_user_id = :clerk_user_id
        """),
        {"clerk_user_id": clerk_user_id},
    )


async def get_roles(session: AsyncSession, user_id: UUID) -> list[str]:
    result = await session.execute(
        text("""
            SELECT role_selected
            FROM marketplace_role_selections
            WHERE user_id = :user_id AND status = 'active'
            ORDER BY selected_at
        """),
        {"user_id": user_id},
    )
    roles = [DB_ROLE_TO_PERSONA.get(role, role) for role in result.scalars()]
    return sort_roles(list(dict.fromkeys(roles)))


async def replace_roles(session: AsyncSession, user_id: UUID, roles: list[str]) -> None:
    await session.execute(
        text("""
            UPDATE marketplace_role_selections
            SET status = 'inactive'
            WHERE user_id = :user_id AND status = 'active'
        """),
        {"user_id": user_id},
    )
    # Insert in catalog order so selected_at also reflects a stable sequence.
    for role in sort_roles(roles):
        await session.execute(
            text("""
                INSERT INTO marketplace_role_selections (user_id, role_selected, status)
                VALUES (:user_id, :role, 'active')
            """),
            {"user_id": user_id, "role": PERSONA_TO_DB_ROLE.get(role, role)},
        )



async def manufacturer_account_exists(session: AsyncSession, user_id: UUID) -> bool:
    """True once the Manufacturer details form (AccountScreen) has been saved."""
    result = await session.execute(
        text("""
            SELECT EXISTS (
              SELECT 1 FROM memberships m
              JOIN organizations o ON o.id = m.organization_id
              JOIN manufacturer_onboarding mo ON mo.organization_id = o.id
              WHERE m.user_id = :user_id AND m.status = 'active'
                AND o.organization_type = 'manufacturer' AND o.status <> 'closed'
                AND mo.personal_information_completed
            )
        """),
        {"user_id": user_id},
    )
    return bool(result.scalar())


async def identity_snapshot(session: AsyncSession, user_id: UUID) -> dict | None:
    """/identity/me in ONE trip to the database (speed, 14 Dec 2026): the user row, the active
    roles and whether the Manufacturer details form was saved. Same values as get_user_by_clerk_id,
    get_roles and manufacturer_account_exists."""
    row = (await session.execute(text("""
        SELECT u.id, u.clerk_user_id, u.email, u.display_name, u.first_name, u.last_name,
               u.phone, u.status, u.created_at, u.updated_at,
               u.registration_completed_at, u.registration_method,
               COALESCE((SELECT array_agg(r.role_selected ORDER BY r.selected_at)
                         FROM marketplace_role_selections r
                         WHERE r.user_id = u.id AND r.status = 'active'), '{}') AS _roles,
               EXISTS (
                 SELECT 1 FROM memberships m
                 JOIN organizations o ON o.id = m.organization_id
                 JOIN manufacturer_onboarding mo ON mo.organization_id = o.id
                 WHERE m.user_id = u.id AND m.status = 'active'
                   AND o.organization_type = 'manufacturer' AND o.status <> 'closed'
                   AND mo.personal_information_completed
               ) AS _account_exists
        FROM users u WHERE u.id = :user_id
    """), {"user_id": user_id})).mappings().one_or_none()
    if row is None:
        return None
    data = dict(row)
    roles = [DB_ROLE_TO_PERSONA.get(r, r) for r in data.pop("_roles") or []]
    return {"user": data, "roles": sort_roles(list(dict.fromkeys(roles))),
            "manufacturerAccountExists": bool(data.pop("_account_exists"))}
