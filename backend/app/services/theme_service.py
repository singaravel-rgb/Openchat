"""
Organization-wide theme presets, color validation, and persistence service.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.setting import Setting
from app.models.user import User

HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")

THEME_SETTING_CATEGORY = "appearance"
THEME_SETTING_KEY = "organization_theme"

THEME_PRESETS: dict[str, dict[str, Any]] = {
    "deep_indigo": {
        "id": "deep_indigo",
        "name": "Deep Indigo",
        "description": "Calm, authoritative indigo and electric blue workspace theme.",
        "is_default": True,
        "colors": {
            "primary": "#243B8A",
            "primary_hover": "#1E3275",
            "accent": "#3B82F6",
            "primary_soft": "#EAF0FF",
            "background": "#F5F7FC",
            "surface": "#FFFFFF",
            "text": "#172554",
            "text_secondary": "#64748B",
            "border": "#DCE3F0",
        },
    },
    "ocean_teal": {
        "id": "ocean_teal",
        "name": "Ocean Teal",
        "description": "Balanced deep teal and seafoam palette for long support sessions.",
        "is_default": False,
        "colors": {
            "primary": "#0F5C6E",
            "primary_hover": "#0B4755",
            "accent": "#0D9488",
            "primary_soft": "#E6F6F5",
            "background": "#F4F9F9",
            "surface": "#FFFFFF",
            "text": "#0F2D37",
            "text_secondary": "#5B7078",
            "border": "#D5E5E7",
        },
    },
    "emerald": {
        "id": "emerald",
        "name": "Emerald",
        "description": "Fresh forest green and mint surface palette.",
        "is_default": False,
        "colors": {
            "primary": "#166534",
            "primary_hover": "#14532D",
            "accent": "#10B981",
            "primary_soft": "#ECFDF5",
            "background": "#F4FBF7",
            "surface": "#FFFFFF",
            "text": "#143324",
            "text_secondary": "#5E7468",
            "border": "#D4E8DC",
        },
    },
    "royal_violet": {
        "id": "royal_violet",
        "name": "Royal Violet",
        "description": "Refined plum and soft violet palette with crisp contrast.",
        "is_default": False,
        "colors": {
            "primary": "#4C2889",
            "primary_hover": "#3B1E6D",
            "accent": "#7C3AED",
            "primary_soft": "#F3EEFF",
            "background": "#F8F6FC",
            "surface": "#FFFFFF",
            "text": "#271549",
            "text_secondary": "#6A5F80",
            "border": "#E2DBF0",
        },
    },
    "slate_blue": {
        "id": "slate_blue",
        "name": "Slate Blue",
        "description": "Minimalist slate and cool steel palette.",
        "is_default": False,
        "colors": {
            "primary": "#334155",
            "primary_hover": "#1E293B",
            "accent": "#475569",
            "primary_soft": "#EEF2F6",
            "background": "#F6F8FA",
            "surface": "#FFFFFF",
            "text": "#0F172A",
            "text_secondary": "#64748B",
            "border": "#DCE2EA",
        },
    },
}


def validate_hex_color(value: str, field_name: str = "color") -> str:
    if not isinstance(value, str):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid {field_name}: must be a 6-digit hex color like #243B8A",
        )
    cleaned = value.strip().upper()
    if not HEX_COLOR_RE.match(cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid {field_name} '{value}': must be a 6-digit hex color like #243B8A",
        )
    return cleaned


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _rgb_to_hex(r: int, g: int, b: int) -> str:
    return f"#{max(0, min(255, r)):02X}{max(0, min(255, g)):02X}{max(0, min(255, b)):02X}"


def _darken_hex(hex_color: str, factor: float = 0.16) -> str:
    r, g, b = _hex_to_rgb(hex_color)
    return _rgb_to_hex(int(r * (1 - factor)), int(g * (1 - factor)), int(b * (1 - factor)))


def _tint_hex(hex_color: str, white_weight: float = 0.90) -> str:
    r, g, b = _hex_to_rgb(hex_color)
    return _rgb_to_hex(
        int(r * (1 - white_weight) + 255 * white_weight),
        int(g * (1 - white_weight) + 255 * white_weight),
        int(b * (1 - white_weight) + 255 * white_weight),
    )


def build_theme_payload(
    preset: str = "deep_indigo",
    primary: Optional[str] = None,
    accent: Optional[str] = None,
) -> dict[str, Any]:
    preset_key = (preset or "deep_indigo").strip().lower()
    if preset_key != "custom" and preset_key not in THEME_PRESETS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unknown theme preset '{preset}'. Allowed: {', '.join(list(THEME_PRESETS.keys()) + ['custom'])}",
        )

    base = THEME_PRESETS[preset_key if preset_key in THEME_PRESETS else "deep_indigo"]
    colors = dict(base["colors"])
    name = base["name"]

    if preset_key == "custom" or primary is not None or accent is not None:
        if primary is not None:
            valid_primary = validate_hex_color(primary, "primary")
            colors["primary"] = valid_primary
            colors["primary_hover"] = _darken_hex(valid_primary, 0.16)
            colors["primary_soft"] = _tint_hex(valid_primary, 0.90)
        if accent is not None:
            valid_accent = validate_hex_color(accent, "accent")
            colors["accent"] = valid_accent
        if preset_key == "custom":
            name = "Custom Theme"

    return {
        "preset": preset_key,
        "name": name,
        "colors": colors,
    }


def get_organization_theme(db: Session) -> dict[str, Any]:
    setting = (
        db.query(Setting)
        .filter(Setting.key == THEME_SETTING_KEY)
        .first()
    )
    if setting and isinstance(setting.value, dict) and "colors" in setting.value:
        return setting.value

    default_theme = build_theme_payload("deep_indigo")
    if not setting:
        setting = Setting(
            key=THEME_SETTING_KEY,
            value=default_theme,
            category=THEME_SETTING_CATEGORY,
            description="Organization-wide active UI theme configuration",
        )
        db.add(setting)
        db.commit()
    return default_theme


def save_organization_theme(
    db: Session,
    *,
    actor: User,
    preset: str,
    primary: Optional[str] = None,
    accent: Optional[str] = None,
) -> dict[str, Any]:
    theme_data = build_theme_payload(preset=preset, primary=primary, accent=accent)
    setting = db.query(Setting).filter(Setting.key == THEME_SETTING_KEY).first()
    old_val = setting.value if setting else None

    if setting:
        setting.value = theme_data
        setting.category = THEME_SETTING_CATEGORY
    else:
        setting = Setting(
            key=THEME_SETTING_KEY,
            value=theme_data,
            category=THEME_SETTING_CATEGORY,
            description="Organization-wide active UI theme configuration",
        )
        db.add(setting)

    audit = AuditLog(
        user_id=actor.id,
        action="theme.updated",
        resource_type="setting",
        resource_id=None,
        details=json.dumps({"old": old_val, "new": theme_data}),
    )
    db.add(audit)
    db.commit()
    return theme_data


def reset_organization_theme(db: Session, *, actor: User) -> dict[str, Any]:
    default_theme = build_theme_payload("deep_indigo")
    setting = db.query(Setting).filter(Setting.key == THEME_SETTING_KEY).first()
    old_val = setting.value if setting else None

    if setting:
        setting.value = default_theme
        setting.category = THEME_SETTING_CATEGORY
    else:
        setting = Setting(
            key=THEME_SETTING_KEY,
            value=default_theme,
            category=THEME_SETTING_CATEGORY,
            description="Organization-wide active UI theme configuration",
        )
        db.add(setting)

    audit = AuditLog(
        user_id=actor.id,
        action="theme.reset",
        resource_type="setting",
        resource_id=None,
        details=json.dumps({"old": old_val, "new": default_theme}),
    )
    db.add(audit)
    db.commit()
    return default_theme
