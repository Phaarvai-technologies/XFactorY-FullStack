from pydantic import BaseModel, Field


# Fixed catalog order — matches frontend PERSONAS (src/types/personas.ts).
ROLE_ORDER = (
    "manufacturer",
    "visionary",
    "vendor",
    "logistics_provider",
    "labour_supplier",
    "legal_writer",
    "investor",
    "market_lead",
)
ALLOWED_ROLES = set(ROLE_ORDER)
_ROLE_RANK = {role: index for index, role in enumerate(ROLE_ORDER)}


def sort_roles(roles: list[str]) -> list[str]:
    """Dedupe and sort into the fixed persona catalog order."""
    unique = list(dict.fromkeys(roles))
    return sorted(unique, key=lambda role: _ROLE_RANK.get(role, len(_ROLE_RANK)))


class RoleUpdate(BaseModel):
    roles: list[str] = Field(min_length=1, max_length=8)

    def normalized(self) -> list[str]:
        values = list(dict.fromkeys(self.roles))
        invalid = set(values) - ALLOWED_ROLES
        if invalid:
            raise ValueError(f"Unsupported roles: {', '.join(sorted(invalid))}")
        return sort_roles(values)
