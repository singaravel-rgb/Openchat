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


def test_organization_theme_rbac_presets_custom_and_reset():
    client, SessionLocal = _setup_test_client()
    try:
        db = SessionLocal()
        super_admin = User(email="sa@themetest.com", full_name="Super Admin", role="super_admin", is_active=True, password_hash=hash_password("Pass123!"))
        admin = User(email="admin@themetest.com", full_name="Admin", role="admin", is_active=True, password_hash=hash_password("Pass123!"))
        agent = User(email="agent@themetest.com", full_name="Agent", role="agent", is_active=True, password_hash=hash_password("Pass123!"))
        customer = User(email="cust@themetest.com", full_name="Customer", role="customer", is_active=True, password_hash=hash_password("Pass123!"))
        db.add_all([super_admin, admin, agent, customer])
        db.commit()
        for u in (super_admin, admin, agent, customer):
            db.refresh(u)

        sa_hdr = {"Authorization": f"Bearer {create_access_token(str(super_admin.id), role='super_admin')}"}
        admin_hdr = {"Authorization": f"Bearer {create_access_token(str(admin.id), role='admin')}"}
        agent_hdr = {"Authorization": f"Bearer {create_access_token(str(agent.id), role='agent')}"}
        cust_hdr = {"Authorization": f"Bearer {create_access_token(str(customer.id), role='customer')}"}

        # 1. Default theme is Deep Indigo
        r_def = client.get("/api/v1/theme")
        assert r_def.status_code == 200
        def_body = r_def.json()
        assert def_body["preset"] == "deep_indigo"
        assert def_body["colors"]["primary"] == "#243B8A"
        assert def_body["colors"]["accent"] == "#3B82F6"
        assert len(def_body["presets"]) == 5

        # 2. Unauthenticated, Agent, and Customer cannot update or reset theme
        for hdr in ({}, agent_hdr, cust_hdr):
            r_put = client.put("/api/v1/admin/theme", headers=hdr, json={"preset": "ocean_teal"})
            assert r_put.status_code in (401, 403), f"Expected 401/403, got {r_put.status_code}"
            r_rst = client.post("/api/v1/admin/theme/reset", headers=hdr)
            assert r_rst.status_code in (401, 403), f"Expected 401/403, got {r_rst.status_code}"

        # 3. Admin can switch preset and persist it
        r_admin = client.put("/api/v1/admin/theme", headers=admin_hdr, json={"preset": "ocean_teal"})
        assert r_admin.status_code == 200
        assert r_admin.json()["preset"] == "ocean_teal"
        assert r_admin.json()["colors"]["primary"] == "#0F5C6E"

        # 4. Agent & Widget config see the saved theme
        r_get_after = client.get("/api/v1/theme", headers=agent_hdr)
        assert r_get_after.status_code == 200
        assert r_get_after.json()["preset"] == "ocean_teal"

        r_widget = client.get("/api/v1/widget/config")
        assert r_widget.status_code == 200
        assert r_widget.json()["primary_color"] == "#0F5C6E"
        assert r_widget.json()["theme"]["preset"] == "ocean_teal"

        # 5. Invalid custom color or unknown preset is rejected (422)
        r_bad_hex = client.put("/api/v1/admin/theme", headers=sa_hdr, json={"preset": "custom", "primary": "not-a-hex", "accent": "#3B82F6"})
        assert r_bad_hex.status_code == 422
        r_bad_preset = client.put("/api/v1/admin/theme", headers=sa_hdr, json={"preset": "neon_pink"})
        assert r_bad_preset.status_code == 422

        # 6. Super Admin can save valid custom colors
        r_custom = client.put("/api/v1/admin/theme", headers=sa_hdr, json={"preset": "custom", "primary": "#1D4ED8", "accent": "#0EA5E9"})
        assert r_custom.status_code == 200
        assert r_custom.json()["preset"] == "custom"
        assert r_custom.json()["colors"]["primary"] == "#1D4ED8"
        assert r_custom.json()["colors"]["accent"] == "#0EA5E9"

        # 7. Admin can reset back to Deep Indigo default
        r_reset = client.post("/api/v1/admin/theme/reset", headers=admin_hdr)
        assert r_reset.status_code == 200
        assert r_reset.json()["preset"] == "deep_indigo"
        assert r_reset.json()["colors"]["primary"] == "#243B8A"
    finally:
        app.dependency_overrides.clear()
