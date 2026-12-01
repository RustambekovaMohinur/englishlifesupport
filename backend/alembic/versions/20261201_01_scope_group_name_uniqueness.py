"""scope group name uniqueness per teacher on active groups

Revision ID: 20261201_01_scope_group_name_uniqueness
Revises: 20261126_01_create_spin_prompts_table
Create Date: 2026-12-01 06:00:00.000000

"""
from alembic import op

revision = "20261201_01_scope_group_name_uniqueness"
down_revision = "20261126_01_create_spin_prompts_table"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
    ALTER TABLE groups DROP CONSTRAINT IF EXISTS uq_groups_name;
    DROP INDEX IF EXISTS uq_groups_name;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_groups_teacher_lower_name
        ON groups (
            COALESCE(created_by, '00000000-0000-0000-0000-000000000000'::uuid),
            LOWER(TRIM(name))
        )
        WHERE is_active = TRUE;
    """)


def downgrade():
    op.execute("""
    DROP INDEX IF EXISTS uq_groups_teacher_lower_name;
    ALTER TABLE groups ADD CONSTRAINT uq_groups_name UNIQUE (name);
    """)
