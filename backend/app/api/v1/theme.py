from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.dependencies import require_roles
from app.db.session import get_db
from app.models.user import User
from app.services.theme_service import (
    THEME_PRESETS,
    get_organization_theme,
    reset_organization_theme,
    save_organization_theme,
)

router = APIRouter(tags=["Theme"])


class ThemeUpdateRequest(BaseModel):
    preset: str = "deep_indigo"
    primary: Optional[str] = None
    accent: Optional[str] = None


@router.get("/theme")
def get_active_theme(db: Session = Depends(get_db)):
    """Public/organization-wide read endpoint for the active UI theme."""
    active = get_organization_theme(db)
    return {
        **active,
        "presets": list(THEME_PRESETS.values()),
    }


@router.put("/admin/theme")
def update_active_theme(
    payload: ThemeUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles("admin", "super_admin")),
):
    """Update the organization-wide UI theme. Restricted to Admin and Super Admin."""
    updated = save_organization_theme(
        db,
        actor=current_user,
        preset=payload.preset,
        primary=payload.primary,
        accent=payload.accent,
    )
    return {
        **updated,
        "presets": list(THEME_PRESETS.values()),
    }


@router.post("/admin/theme/reset")
def reset_active_theme(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles("admin", "super_admin")),
):
    """Reset the organization-wide UI theme to Deep Indigo default. Restricted to Admin and Super Admin."""
    reset = reset_organization_theme(db, actor=current_user)
    return {
        **reset,
        "presets": list(THEME_PRESETS.values()),
    }
