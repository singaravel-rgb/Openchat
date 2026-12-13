"""add agent last_heartbeat_at for real-time presence detection

Revision ID: p26presence001
Revises: p25enhancements001
Create Date: 2026-12-13

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "p26presence001"
down_revision: Union[str, None] = "p25enhancements001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _has_col(insp, table: str, col: str) -> bool:
    return col in [c["name"] for c in insp.get_columns(table)]


def _has_index(insp, table: str, index_name: str) -> bool:
    return index_name in [idx["name"] for idx in insp.get_indexes(table)]


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "agent_profiles" in insp.get_table_names():
        if not _has_col(insp, "agent_profiles", "last_heartbeat_at"):
            op.add_column(
                "agent_profiles",
                sa.Column("last_heartbeat_at", sa.DateTime(timezone=True), nullable=True),
            )
        if not _has_index(insp, "agent_profiles", "ix_agent_profiles_last_heartbeat_at"):
            op.create_index(
                "ix_agent_profiles_last_heartbeat_at",
                "agent_profiles",
                ["last_heartbeat_at"],
                unique=False,
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "agent_profiles" in insp.get_table_names():
        if _has_index(insp, "agent_profiles", "ix_agent_profiles_last_heartbeat_at"):
            op.drop_index("ix_agent_profiles_last_heartbeat_at", table_name="agent_profiles")
        if _has_col(insp, "agent_profiles", "last_heartbeat_at"):
            op.drop_column("agent_profiles", "last_heartbeat_at")
