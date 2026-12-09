"""Shard project event commit-order lock per organization and add missing hot indexes."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0025_concurrency_and_indexes"
down_revision: str | None = "0024_assistant_avatar"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION cairn_finalize_project_event_order() RETURNS trigger
        LANGUAGE plpgsql VOLATILE
        SET search_path = pg_catalog, public
        AS $$
        DECLARE
            next_time timestamptz;
            wall_time timestamptz;
        BEGIN
            -- Per-organization sharded advisory lock in the short commit tail.
            -- Sharding by org_id avoids cross-tenant contention while preventing
            -- AB-BA lock cycles when one transaction inserts events for multiple
            -- projects in arbitrary order.
            PERFORM pg_advisory_xact_lock(1128352082, hashtext(NEW.org_id::text));
            wall_time := clock_timestamp();
            SELECT GREATEST(
                wall_time,
                COALESCE(MAX(occurred_at) + interval '1 microsecond', wall_time)
            ) INTO next_time
            FROM outbox_events
            WHERE org_id = NEW.org_id
              AND aggregate_type = 'project'
              AND aggregate_id = NEW.aggregate_id
              AND id <> NEW.id;

            UPDATE outbox_events SET occurred_at = next_time WHERE id = NEW.id;
            RETURN NULL;
        END;
        $$
        """
    )

    op.create_index(
        "ix_task_dependencies_org_project",
        "task_dependencies",
        ["org_id", "project_id", "id"],
    )
    op.create_index(
        "ix_project_operations_org_owner_id",
        "project_operations",
        ["org_id", "owner_id", "id"],
    )
    op.create_index(
        "ix_project_operations_details_gin",
        "project_operations",
        ["details"],
        postgresql_using="gin",
    )
    op.create_index(
        "ix_knowledge_imported_skills_scope",
        "knowledge_imported_skills",
        ["org_id", "project_id", "owner_id", "created_at", "id"],
    )
    op.create_index(
        "ix_knowledge_assistant_settings_scope",
        "knowledge_assistant_settings",
        ["org_id", "project_id", "owner_id", "created_at", "id"],
    )
    op.create_index(
        "ix_upload_sessions_cleanup_expires",
        "upload_sessions",
        ["expires_at", "id"],
        postgresql_where=sa.text("completed_at IS NULL AND abandoned_at IS NULL"),
    )
    op.create_index(
        "ix_upload_sessions_orphans",
        "upload_sessions",
        ["abandoned_at", "id"],
        postgresql_where=sa.text("abandoned_at IS NOT NULL AND resource_version_id IS NULL"),
    )
    op.create_index(
        "ix_auth_sessions_expires_at",
        "auth_sessions",
        ["expires_at"],
    )
    op.create_index(
        "ix_auth_sessions_revoked_at",
        "auth_sessions",
        ["revoked_at"],
        postgresql_where=sa.text("revoked_at IS NOT NULL"),
    )
    op.create_index(
        "ix_tasks_org_project_stage",
        "tasks",
        ["org_id", "project_id", "stage_id"],
    )
    op.create_index(
        "ix_tasks_org_project_milestone",
        "tasks",
        ["org_id", "project_id", "milestone_id"],
    )
    op.create_index(
        "ix_tasks_org_assignee",
        "tasks",
        ["org_id", "assignee_user_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_tasks_org_assignee", table_name="tasks")
    op.drop_index("ix_tasks_org_project_milestone", table_name="tasks")
    op.drop_index("ix_tasks_org_project_stage", table_name="tasks")
    op.drop_index("ix_auth_sessions_revoked_at", table_name="auth_sessions")
    op.drop_index("ix_auth_sessions_expires_at", table_name="auth_sessions")
    op.drop_index("ix_upload_sessions_orphans", table_name="upload_sessions")
    op.drop_index("ix_upload_sessions_cleanup_expires", table_name="upload_sessions")
    op.drop_index(
        "ix_knowledge_assistant_settings_scope", table_name="knowledge_assistant_settings"
    )
    op.drop_index("ix_knowledge_imported_skills_scope", table_name="knowledge_imported_skills")
    op.drop_index("ix_project_operations_details_gin", table_name="project_operations")
    op.drop_index("ix_project_operations_org_owner_id", table_name="project_operations")
    op.drop_index("ix_task_dependencies_org_project", table_name="task_dependencies")

    op.execute(
        """
        CREATE OR REPLACE FUNCTION cairn_finalize_project_event_order() RETURNS trigger
        LANGUAGE plpgsql VOLATILE AS $$
        DECLARE
            next_time timestamptz;
            wall_time timestamptz;
        BEGIN
            -- Reserved global project-event stream lock. Deferred firing keeps it
            -- in the short commit tail, after normal application row locking.
            PERFORM pg_advisory_xact_lock(1128352082, 1163284052);
            wall_time := clock_timestamp();
            SELECT GREATEST(
                wall_time,
                COALESCE(MAX(occurred_at) + interval '1 microsecond', wall_time)
            ) INTO next_time
            FROM outbox_events
            WHERE org_id = NEW.org_id
              AND aggregate_type = 'project'
              AND aggregate_id = NEW.aggregate_id
              AND id <> NEW.id;

            UPDATE outbox_events SET occurred_at = next_time WHERE id = NEW.id;
            RETURN NULL;
        END;
        $$
        """
    )
