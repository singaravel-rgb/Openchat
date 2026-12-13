"""Tests for heartbeat-based real-time Agent Presence Detection."""

from datetime import datetime, timedelta, timezone
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.models.agent_profile import AgentProfile
from app.models.conversation import Conversation
from app.models.notification import Notification
from app.models.user import User
from app.core.enums import ConversationStatus
from app.services.presence_service import (
    HEARTBEAT_TIMEOUT_SECONDS,
    compute_effective_presence,
    expire_stale_agent_heartbeats,
    is_agent_online_and_available,
    mark_agent_offline_on_logout,
    mark_agent_online_on_login,
    record_agent_heartbeat,
)
from app.services.assignment_service import (
    assign_conversation_to_agent,
    get_available_agents,
    set_agent_availability,
)


def _make_db():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def _seed(db):
    admin = User(email="admin@t.com", full_name="Admin", role="admin", password_hash="x", is_active=True)
    agent = User(email="agent@t.com", full_name="Agent One", role="agent", password_hash="x", is_active=True)
    cust = User(email="cust@t.com", full_name="Customer", role="customer", password_hash="x", is_active=True)
    db.add_all([admin, agent, cust])
    db.commit()
    profile = AgentProfile(
        user_id=agent.id,
        is_available=True,
        availability_status="available",
        admin_forced_offline=False,
        pause_auto_assignment=False,
        is_approved=True,
        max_conversations=5,
        active_conversations=0,
        last_heartbeat_at=None,
    )
    db.add(profile)
    db.commit()
    db.refresh(agent)
    db.refresh(profile)
    return admin, agent, profile, cust


def test_login_sets_online_and_fresh_heartbeat():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    # Without heartbeat, is_available=True alone must NOT be Online
    assert compute_effective_presence(agent, profile) == "offline"
    assert not is_agent_online_and_available(agent, profile)

    mark_agent_online_on_login(db, agent)
    db.refresh(profile)
    assert profile.last_heartbeat_at is not None
    assert compute_effective_presence(agent, profile) == "available"
    assert is_agent_online_and_available(agent, profile)


def test_manual_busy_stays_busy_with_heartbeats():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    mark_agent_online_on_login(db, agent)

    set_agent_availability(db, agent.id, availability_status="busy", pause_auto_assignment=True, by_admin=False)
    db.refresh(profile)
    assert compute_effective_presence(agent, profile) == "busy"
    assert not is_agent_online_and_available(agent, profile)

    # Continuing heartbeats must NOT override manual Busy
    record_agent_heartbeat(db, agent)
    db.refresh(profile)
    assert compute_effective_presence(agent, profile) == "busy"
    assert not profile.is_available


def test_manual_available_returns_online():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    mark_agent_online_on_login(db, agent)
    set_agent_availability(db, agent.id, availability_status="busy", by_admin=False)
    assert compute_effective_presence(agent, profile) == "busy"

    set_agent_availability(db, agent.id, availability_status="available", by_admin=False)
    db.refresh(profile)
    assert compute_effective_presence(agent, profile) == "available"
    assert is_agent_online_and_available(agent, profile)


def test_heartbeat_expiry_marks_offline_and_reconnect_restores_online():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    base_now = datetime.now(timezone.utc)
    record_agent_heartbeat(db, agent, now=base_now)
    db.refresh(profile)
    assert compute_effective_presence(agent, profile, now=base_now) == "available"

    # Simulate browser close / network drop (> 90s elapsed)
    after_timeout = base_now + timedelta(seconds=HEARTBEAT_TIMEOUT_SECONDS + 5)
    assert compute_effective_presence(agent, profile, now=after_timeout) == "offline"
    expired = expire_stale_agent_heartbeats(db, now=after_timeout)
    assert expired == 1
    db.refresh(profile)
    assert profile.is_available is False

    # Reconnect with fresh heartbeat -> Online again (preference is still "available")
    record_agent_heartbeat(db, agent, now=after_timeout + timedelta(seconds=5))
    db.refresh(profile)
    assert compute_effective_presence(agent, profile, now=after_timeout + timedelta(seconds=5)) == "available"
    assert profile.is_available is True


def test_logout_sets_offline_immediately():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    mark_agent_online_on_login(db, agent)
    assert compute_effective_presence(agent, profile) == "available"

    mark_agent_offline_on_logout(db, agent.id)
    db.refresh(profile)
    assert profile.last_heartbeat_at is None
    assert profile.is_available is False
    assert compute_effective_presence(agent, profile) == "offline"


def test_admin_force_offline_overrides_heartbeats_and_agent_cannot_override():
    db = _make_db()
    _, agent, profile, _ = _seed(db)
    mark_agent_online_on_login(db, agent)

    set_agent_availability(db, agent.id, availability_status="offline", by_admin=True)
    db.refresh(profile)
    assert profile.admin_forced_offline is True
    assert compute_effective_presence(agent, profile) == "offline"

    # Heartbeats cannot override Force Offline
    record_agent_heartbeat(db, agent)
    db.refresh(profile)
    assert compute_effective_presence(agent, profile) == "offline"
    assert profile.is_available is False

    # Agent trying to set Available must be rejected (403)
    with pytest.raises(HTTPException) as exc:
        set_agent_availability(db, agent.id, availability_status="available", by_admin=False)
    assert exc.value.status_code == 403

    # Admin reactivates -> normal presence resumes
    set_agent_availability(db, agent.id, availability_status="available", by_admin=True)
    db.refresh(profile)
    assert profile.admin_forced_offline is False
    assert compute_effective_presence(agent, profile) == "available"


def test_assignment_excludes_offline_and_busy_and_preserves_existing():
    db = _make_db()
    admin, agent, profile, cust = _seed(db)

    # 1. Agent has stale heartbeat -> must NOT receive new conversations
    profile.is_available = True
    profile.last_heartbeat_at = datetime.now(timezone.utc) - timedelta(seconds=HEARTBEAT_TIMEOUT_SECONDS + 30)
    db.commit()
    assert get_available_agents(db) == []

    c1 = Conversation(customer_id=cust.id, subject="Need help", status=ConversationStatus.OPEN)
    db.add(c1)
    db.commit()
    assigned = assign_conversation_to_agent(db, c1, send_email_alert=False)
    db.commit()
    assert assigned is False
    assert c1.assigned_agent_id is None
    assert db.query(Notification).filter(Notification.user_id == admin.id).count() >= 1

    # 2. Agent reconnects -> receives new conversation
    mark_agent_online_on_login(db, agent)
    assert len(get_available_agents(db)) == 1
    assigned2 = assign_conversation_to_agent(db, c1, send_email_alert=False)
    db.commit()
    assert assigned2 is True
    assert c1.assigned_agent_id == agent.id

    # 3. Agent goes Offline (heartbeat expires) -> existing conversation stays assigned!
    after_timeout = datetime.now(timezone.utc) + timedelta(seconds=HEARTBEAT_TIMEOUT_SECONDS + 10)
    expire_stale_agent_heartbeats(db, now=after_timeout)
    db.refresh(c1)
    assert c1.assigned_agent_id == agent.id

    # 4. Agent is Busy -> must NOT receive new conversations
    mark_agent_online_on_login(db, agent)
    set_agent_availability(db, agent.id, availability_status="busy", by_admin=False)
    c2 = Conversation(customer_id=cust.id, subject="Second chat", status=ConversationStatus.OPEN)
    db.add(c2)
    db.commit()
    assert assign_conversation_to_agent(db, c2, send_email_alert=False) is False
    assert c2.assigned_agent_id is None


def test_customer_cannot_record_heartbeat():
    db = _make_db()
    _, _, _, cust = _seed(db)
    assert record_agent_heartbeat(db, cust) is None
