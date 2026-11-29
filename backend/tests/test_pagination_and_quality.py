import sys
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.models  # noqa: F401
from app.main import app
from app.db.base import Base
from app.db.session import get_db
from app.models.user import User
from app.models.agent_profile import AgentProfile
from app.models.conversation import Conversation
from app.core.enums import ConversationStatus
from app.core.security import hash_password, create_access_token


def _setup_test_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), TestingSessionLocal


def test_admin_and_agent_pagination_and_total_count_consistency():
    client, SessionLocal = _setup_test_client()
    try:
        db = SessionLocal()
        admin = User(email="admin@pagetest.com", full_name="Admin", role="admin", is_active=True, password_hash=hash_password("Pass123!"))
        agent = User(email="agent@pagetest.com", full_name="Agent", role="agent", is_active=True, password_hash=hash_password("Pass123!"))
        customer = User(email="cust@pagetest.com", full_name="Customer", role="customer", is_active=True, password_hash=hash_password("Pass123!"))
        db.add_all([admin, agent, customer])
        db.commit()
        db.refresh(admin)
        db.refresh(agent)
        db.refresh(customer)
        db.add(AgentProfile(user_id=agent.id, is_approved=True, is_available=True, availability_status="available"))
        db.commit()

        # Create 5 unresolved + 1 resolved conversations
        for i in range(5):
            db.add(Conversation(
                chat_id=f"OC-PAGE-{i+1}",
                customer_id=customer.id,
                assigned_agent_id=agent.id if i < 3 else None,
                subject=f"Topic {i+1}",
                status=ConversationStatus.ASSIGNED if i < 3 else ConversationStatus.AI_HANDLING,
            ))
        db.add(Conversation(
            chat_id="OC-PAGE-RES",
            customer_id=customer.id,
            assigned_agent_id=agent.id,
            subject="Resolved Topic",
            status=ConversationStatus.RESOLVED,
        ))
        db.commit()

        admin_token = create_access_token(str(admin.id), role="admin")
        agent_token = create_access_token(str(agent.id), role="agent")
        admin_hdr = {"Authorization": f"Bearer {admin_token}"}
        agent_hdr = {"Authorization": f"Bearer {agent_token}"}

        # Dashboard stats all_unresolved should equal paginated total_count (5)
        stats_res = client.get("/api/v1/admin/stats", headers=admin_hdr)
        assert stats_res.status_code == 200
        all_unresolved = stats_res.json()["conversations"]["all_unresolved"]
        assert all_unresolved == 5

        # Page 1 (page_size=2)
        p1 = client.get("/api/v1/admin/conversations?paginated=true&page=1&page_size=2", headers=admin_hdr)
        assert p1.status_code == 200
        assert p1.headers.get("X-Total-Count") == "5"
        body1 = p1.json()
        assert body1["total_count"] == 5
        assert body1["page"] == 1
        assert body1["page_size"] == 2
        assert body1["total_pages"] == 3
        assert len(body1["items"]) == 2

        # Page 2 & 3 - no duplicates, all 5 unique IDs covered
        p2 = client.get("/api/v1/admin/conversations?paginated=true&page=2&page_size=2", headers=admin_hdr)
        p3 = client.get("/api/v1/admin/conversations?paginated=true&page=3&page_size=2", headers=admin_hdr)
        assert p2.status_code == 200 and p3.status_code == 200
        ids = [c["id"] for c in body1["items"] + p2.json()["items"] + p3.json()["items"]]
        assert len(ids) == 5
        assert len(set(ids)) == 5

        # Backward compatibility: non-paginated returns list
        legacy = client.get("/api/v1/admin/conversations?limit=2", headers=admin_hdr)
        assert legacy.status_code == 200
        assert isinstance(legacy.json(), list)
        assert len(legacy.json()) == 2
        assert legacy.headers.get("X-Total-Count") == "5"

        # Agent paginated endpoint
        ap1 = client.get("/api/v1/agent/conversations?queue=inbox&paginated=true&page=1&page_size=2", headers=agent_hdr)
        assert ap1.status_code == 200
        assert ap1.json()["total_count"] == 5
        assert len(ap1.json()["items"]) == 2
    finally:
        app.dependency_overrides.clear()
