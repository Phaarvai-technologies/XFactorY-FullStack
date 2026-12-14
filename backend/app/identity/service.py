from sqlalchemy.ext.asyncio import AsyncSession

from app.identity import repository
from app.identity.context import ActorContext
from app.identity.schemas import RoleUpdate


async def _summary(session: AsyncSession, actor: ActorContext) -> dict:
    return {
        "roles": await repository.get_roles(session, actor.user_id),
        "manufacturerAccountExists": await repository.manufacturer_account_exists(session, actor.user_id),
    }


async def read_identity(session: AsyncSession, actor: ActorContext) -> dict:
    snapshot = await repository.identity_snapshot(session, actor.user_id)
    if snapshot is not None:
        return snapshot
    return {"user": None, **await _summary(session, actor)}


async def update_roles(session: AsyncSession, actor: ActorContext, payload: RoleUpdate) -> dict:
    await repository.replace_roles(session, actor.user_id, payload.normalized())
    await session.commit()
    return await _summary(session, actor)
