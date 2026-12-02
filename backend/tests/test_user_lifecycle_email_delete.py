import sys
from pathlib import Path
from unittest.mock import patch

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
from app.models.knowledge import Article, Category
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


def test_invite_email_password_reset_and_permanent_delete():
    client, SessionLocal = _setup_test_client()
    try:
        db = SessionLocal()
        admin = User(email="admin@lifecycle.com", full_name="Admin", role="admin", is_active=True, password_hash=hash_password("AdminPass123!"))
        customer = User(email="cust@lifecycle.com", full_name="Customer", role="customer", is_active=True, password_hash=hash_password("CustPass123!"))
        db.add_all([admin, customer])
        db.commit()
        db.refresh(admin)
        db.refresh(customer)

        admin_hdr = {"Authorization": f"Bearer {create_access_token(str(admin.id), role='admin')}"}

        # 1. Invite agent -> sends email with full invite URL, then accept & login
        with patch("app.api.v1.admin_users.send_email_with_status", return_value=(True, "sent")) as mock_send:
            inv_res = client.post(
                "/api/v1/admin/users/invite",
                headers={**admin_hdr, "Origin": "https://openchat.example.com"},
                json={"email": "newagent@lifecycle.com", "role": "agent", "full_name": "New Agent"},
            )
        assert inv_res.status_code == 201, inv_res.text
        inv_body = inv_res.json()
        assert inv_body["email_sent"] is True
        assert inv_body["email_status"] == "sent"
        assert inv_body["invite_url"].startswith("https://openchat.example.com/accept-invitation?token=")
        mock_send.assert_called_once()

        # Accept invitation & login
        acc_res = client.post(
            "/api/v1/auth/invitations/accept",
            json={"token": inv_body["token"], "full_name": "New Agent", "password": "NewAgentPass123!"},
        )
        assert acc_res.status_code == 201, acc_res.text

        login1 = client.post(
            "/api/v1/auth/login",
            data={"username": "newagent@lifecycle.com", "password": "NewAgentPass123!"},
        )
        assert login1.status_code == 200, login1.text
        new_agent_id = db.query(User).filter(User.email == "newagent@lifecycle.com").first().id

        # 2. Admin initiates password reset -> sends email, validate token, reset password, login with new password
        with patch("app.api.v1.admin_users.send_email_with_status", return_value=(True, "sent")) as mock_reset_mail:
            rst_res = client.post(
                f"/api/v1/admin/users/{new_agent_id}/reset-password",
                headers={**admin_hdr, "Origin": "https://openchat.example.com"},
            )
        assert rst_res.status_code == 200, rst_res.text
        rst_body = rst_res.json()
        assert rst_body["email_sent"] is True
        assert rst_body["reset_url"].startswith("https://openchat.example.com/reset-password?token=")
        mock_reset_mail.assert_called_once()

        val_res = client.get(f"/api/v1/auth/reset-password/validate?token={rst_body['reset_token']}")
        assert val_res.status_code == 200 and val_res.json()["valid"] is True

        confirm_res = client.post(
            "/api/v1/auth/reset-password",
            json={"token": rst_body["reset_token"], "password": "ResetPassword999!", "confirm_password": "ResetPassword999!"},
        )
        assert confirm_res.status_code == 200, confirm_res.text

        old_login = client.post("/api/v1/auth/login", data={"username": "newagent@lifecycle.com", "password": "NewAgentPass123!"})
        assert old_login.status_code == 401
        new_login = client.post("/api/v1/auth/login", data={"username": "newagent@lifecycle.com", "password": "ResetPassword999!"})
        assert new_login.status_code == 200

        # 3. Assign active conversation & authored KB article, then permanently delete user
        cat = Category(name="General", slug="general")
        db.add(cat)
        db.commit()
        db.refresh(cat)
        art = Article(title="Test KB", slug="test-kb", content="Content", category_id=cat.id, author_id=new_agent_id)
        conv = Conversation(chat_id="OC-DEL-1", customer_id=customer.id, assigned_agent_id=new_agent_id, status=ConversationStatus.ASSIGNED)
        db.add_all([art, conv])
        db.commit()

        # Agent cannot delete users
        ag_hdr = {"Authorization": f"Bearer {new_login.json()['access_token']}"}
        forb = client.delete(f"/api/v1/admin/users/{new_agent_id}", headers=ag_hdr)
        assert forb.status_code == 403

        # Admin permanently deletes agent
        del_res = client.delete(f"/api/v1/admin/users/{new_agent_id}", headers=admin_hdr)
        assert del_res.status_code == 200, del_res.text
        assert db.query(User).filter(User.id == new_agent_id).first() is None
        db.refresh(conv)
        assert conv.assigned_agent_id is None
    finally:
        app.dependency_overrides.clear()
