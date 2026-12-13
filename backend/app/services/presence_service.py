"""
Real-time heartbeat-based Agent Presence Detection service.

Single source of truth for computing whether an agent is:
- "available" (Online / Available for new conversations)
- "busy"      (Connected, manual Busy / paused auto-assignment)
- "offline"   (Logged out, heartbeat expired > 90s, inactive, or Force Offline)
"""

from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.agent_profile import AgentProfile
from app.models.user import User

HEARTBEAT_INTERVAL_SECONDS = 30
HEARTBEAT_TIMEOUT_SECONDS = 90


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def heartbeat_cutoff(now: Optional[datetime] = None) -> datetime:
    current = _as_utc(now) or utcnow()
    return current - timedelta(seconds=HEARTBEAT_TIMEOUT_SECONDS)


def is_heartbeat_fresh(profile: Optional[AgentProfile], now: Optional[datetime] = None) -> bool:
    if not profile:
        return False
    hb = _as_utc(profile.last_heartbeat_at)
    if hb is None:
        return False
    current = _as_utc(now) or utcnow()
    return (current - hb).total_seconds() <= HEARTBEAT_TIMEOUT_SECONDS


def compute_effective_presence(
    user: Optional[User],
    profile: Optional[AgentProfile],
    now: Optional[datetime] = None,
) -> str:
    """
    Compute live effective presence status for an agent.

    Rules:
    - Inactive user, missing profile, or admin_forced_offline -> "offline"
    - Missing or expired heartbeat (> 90s)                   -> "offline"
    - Manual preference == "offline"                         -> "offline"
    - Manual preference == "busy" or pause_auto_assignment   -> "busy"
    - Manual preference == "available" with fresh heartbeat  -> "available"
    """
    if user is None or not user.is_active or profile is None:
        return "offline"
    if profile.admin_forced_offline:
        return "offline"
    if not is_heartbeat_fresh(profile, now=now):
        return "offline"
    pref = (profile.availability_status or "offline").lower().strip()
    if pref == "offline":
        return "offline"
    if pref == "busy" or profile.pause_auto_assignment:
        return "busy"
    return "available"


def is_agent_online(
    user: Optional[User],
    profile: Optional[AgentProfile],
    now: Optional[datetime] = None,
) -> bool:
    """True if agent is active, not force-offline, and has a fresh heartbeat."""
    if user is None or not user.is_active or profile is None:
        return False
    if profile.admin_forced_offline:
        return False
    return is_heartbeat_fresh(profile, now=now)


def is_agent_online_and_available(
    user: Optional[User],
    profile: Optional[AgentProfile],
    now: Optional[datetime] = None,
) -> bool:
    """True only if agent is genuinely Online AND Available for auto-assignment."""
    return compute_effective_presence(user, profile, now=now) == "available"


def serialize_presence(
    user: Optional[User],
    profile: Optional[AgentProfile],
    now: Optional[datetime] = None,
) -> dict:
    eff = compute_effective_presence(user, profile, now=now)
    online = is_agent_online(user, profile, now=now)
    hb = _as_utc(profile.last_heartbeat_at) if profile else None
    return {
        "is_online": online,
        "is_available": eff == "available",
        "availability_status": profile.availability_status if profile else "offline",
        "effective_status": eff,
        "admin_forced_offline": bool(profile.admin_forced_offline) if profile else False,
        "pause_auto_assignment": bool(profile.pause_auto_assignment) if profile else False,
        "last_heartbeat_at": hb.isoformat() if hb else None,
    }


def record_agent_heartbeat(
    db: Session,
    user: User,
    now: Optional[datetime] = None,
) -> Optional[AgentProfile]:
    """
    Record a server-side heartbeat for the authenticated agent.
    Preserves manual Busy, manual Offline, and admin Force Offline.
    """
    if not user or user.role != "agent" or not user.is_active:
        return None
    profile = db.query(AgentProfile).filter(AgentProfile.user_id == user.id).first()
    if not profile:
        return None

    server_now = _as_utc(now) or utcnow()
    was_effective_available = is_agent_online_and_available(user, profile, now=server_now)

    # Always store server-side timestamp (never trust client clock)
    profile.last_heartbeat_at = server_now

    # Never override admin_forced_offline or manual busy/offline
    new_effective_available = is_agent_online_and_available(user, profile, now=server_now)
    profile.is_available = new_effective_available
    db.commit()
    db.refresh(profile)

    # If agent just reconnected while Available, drain pending queue safely
    if not was_effective_available and new_effective_available:
        try:
            from app.services.assignment_service import process_pending_queue
            process_pending_queue(db)
        except Exception:
            pass

    return profile


def mark_agent_online_on_login(
    db: Session,
    user: User,
    now: Optional[datetime] = None,
) -> Optional[AgentProfile]:
    """
    Mark an agent's heartbeat fresh on login without overriding admin Force Offline
    or manual Busy status.
    """
    if not user or user.role != "agent" or not user.is_active:
        return None
    profile = db.query(AgentProfile).filter(AgentProfile.user_id == user.id).first()
    if not profile:
        return None
    server_now = _as_utc(now) or utcnow()
    profile.last_heartbeat_at = server_now
    if not profile.admin_forced_offline and (profile.availability_status or "").lower() == "available" and not profile.pause_auto_assignment:
        profile.is_available = True
    else:
        profile.is_available = False
    db.commit()
    db.refresh(profile)
    return profile


def mark_agent_offline_on_logout(db: Session, user_id: int) -> None:
    """
    Immediately mark an agent Offline on logout by clearing last_heartbeat_at
    and setting is_available=False. Does NOT reassign existing conversations.
    """
    profile = db.query(AgentProfile).filter(AgentProfile.user_id == user_id).first()
    if not profile:
        return
    profile.last_heartbeat_at = None
    profile.is_available = False
    db.commit()


def expire_stale_agent_heartbeats(db: Session, now: Optional[datetime] = None) -> int:
    """
    Mark agents whose heartbeat has expired (> 90s) as is_available=False.
    Safe to run concurrently across multiple application instances.
    Does NOT modify availability_status preference, admin_forced_offline,
    or existing conversation assignments.
    """
    cutoff = heartbeat_cutoff(now)
    stale_count = (
        db.query(AgentProfile)
        .filter(
            AgentProfile.is_available == True,  # noqa: E712
            or_(
                AgentProfile.last_heartbeat_at.is_(None),
                AgentProfile.last_heartbeat_at < cutoff,
            ),
        )
        .update({AgentProfile.is_available: False}, synchronize_session=False)
    )
    if stale_count:
        db.commit()
    return int(stale_count or 0)
