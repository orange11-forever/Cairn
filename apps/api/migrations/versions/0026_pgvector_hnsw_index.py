"""Add partial expression HNSW index for 1024-dimensional chunk embeddings."""

from collections.abc import Sequence

from alembic import op

revision: str = "0026_pgvector_hnsw_index"
down_revision: str | None = "0025_concurrency_and_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE INDEX ix_chunk_embeddings_hnsw_1024
        ON chunk_embeddings
        USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
        WHERE vector_dims(embedding) = 1024
        """
    )


def downgrade() -> None:
    op.drop_index("ix_chunk_embeddings_hnsw_1024", table_name="chunk_embeddings")
