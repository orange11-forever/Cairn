"""Bounded deletion of obsolete authentication state."""

from __future__ import annotations

import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, delete, or_, select, tuple_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from cairn_api.auth.models import AuthRateLimit, AuthSession
from cairn_api.auth.rate_limit import RateLimitPolicy
from cairn_api.auth.rate_limit_repository import utcnow
from cairn_api.auth.registration_models import (
    PasswordReset,
    PendingRegistration,
    RegistrationRateLimit,
)
from cairn_api.db.session import Database
from cairn_api.knowledge.models import SearchRateLimitBucket
from cairn_api.settings import Settings


@dataclass(frozen=True)
class CleanupCounts:
    sessions_deleted: int = 0
    rate_limits_deleted: int = 0
    registrations_deleted: int = 0
    password_resets_deleted: int = 0
    registration_rate_limits_deleted: int = 0
    search_rate_limits_deleted: int = 0


def _delete_expired_session_batch(
    session_factory: sessionmaker[Session],
    *,
    now: datetime,
    batch_size: int,
) -> int:
    with session_factory() as session, session.begin():
        stale_sessions = (
            select(AuthSession.id)
            .where(
                or_(
                    AuthSession.expires_at <= now,
                    AuthSession.revoked_at.is_not(None),
                )
            )
            .order_by(AuthSession.id)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_auth_sessions")
        )
        deleted_rows = session.execute(
            delete(AuthSession)
            .where(AuthSession.id.in_(select(stale_sessions.c.id)))
            .returning(AuthSession.id)
        ).all()
        return len(deleted_rows)


def _delete_stale_rate_limit_batch(
    session_factory: sessionmaker[Session],
    *,
    now: datetime,
    batch_size: int,
) -> int:
    email_cutoff = now - RateLimitPolicy("email").window
    ip_cutoff = now - RateLimitPolicy("ip").window
    with session_factory() as session, session.begin():
        stale_keys = (
            select(AuthRateLimit.bucket_type, AuthRateLimit.key_digest)
            .where(
                or_(
                    and_(
                        AuthRateLimit.blocked_until.is_(None),
                        or_(
                            and_(
                                AuthRateLimit.bucket_type == "email",
                                AuthRateLimit.window_started_at <= email_cutoff,
                            ),
                            and_(
                                AuthRateLimit.bucket_type == "ip",
                                AuthRateLimit.window_started_at <= ip_cutoff,
                            ),
                        ),
                    ),
                    and_(
                        AuthRateLimit.blocked_until.is_not(None),
                        AuthRateLimit.blocked_until <= now,
                    ),
                )
            )
            .order_by(AuthRateLimit.bucket_type, AuthRateLimit.key_digest)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_auth_rate_limits")
        )
        deleted_rows = session.execute(
            delete(AuthRateLimit)
            .where(
                tuple_(AuthRateLimit.bucket_type, AuthRateLimit.key_digest).in_(
                    select(stale_keys.c.bucket_type, stale_keys.c.key_digest)
                )
            )
            .returning(AuthRateLimit.bucket_type, AuthRateLimit.key_digest)
        ).all()
        return len(deleted_rows)


def _delete_registration_batch(
    session_factory: sessionmaker[Session],
    *,
    now: datetime,
    batch_size: int,
) -> int:
    with session_factory() as session, session.begin():
        stale = (
            select(PendingRegistration.id)
            .where(
                or_(
                    PendingRegistration.expires_at <= now,
                    PendingRegistration.consumed_at.is_not(None),
                )
            )
            .order_by(PendingRegistration.id)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_registrations")
        )
        return len(
            session.execute(
                delete(PendingRegistration)
                .where(PendingRegistration.id.in_(select(stale.c.id)))
                .returning(PendingRegistration.id)
            ).all()
        )


def _delete_registration_limit_batch(
    session_factory: sessionmaker[Session],
    *,
    now: datetime,
    batch_size: int,
) -> int:
    with session_factory() as session, session.begin():
        stale = (
            select(RegistrationRateLimit.purpose, RegistrationRateLimit.key_digest)
            .where(RegistrationRateLimit.expires_at <= now)
            .order_by(RegistrationRateLimit.purpose, RegistrationRateLimit.key_digest)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_registration_limits")
        )
        return len(
            session.execute(
                delete(RegistrationRateLimit)
                .where(
                    tuple_(RegistrationRateLimit.purpose, RegistrationRateLimit.key_digest).in_(
                        select(stale.c.purpose, stale.c.key_digest)
                    )
                )
                .returning(RegistrationRateLimit.purpose, RegistrationRateLimit.key_digest)
            ).all()
        )


def _delete_password_reset_batch(
    session_factory: sessionmaker[Session], *, now: datetime, batch_size: int
) -> int:
    with session_factory() as session, session.begin():
        stale = (
            select(PasswordReset.user_id)
            .where(PasswordReset.expires_at <= now)
            .order_by(PasswordReset.user_id)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_password_resets")
        )
        return len(
            session.execute(
                delete(PasswordReset)
                .where(PasswordReset.user_id.in_(select(stale.c.user_id)))
                .returning(PasswordReset.user_id)
            ).all()
        )


def _delete_search_rate_limit_batch(
    session_factory: sessionmaker[Session],
    *,
    now: datetime,
    batch_size: int,
) -> int:
    with session_factory() as session, session.begin():
        stale = (
            select(SearchRateLimitBucket.id)
            .where(SearchRateLimitBucket.window_expires_at < now)
            .order_by(SearchRateLimitBucket.window_expires_at, SearchRateLimitBucket.id)
            .limit(batch_size)
            .with_for_update(skip_locked=True)
            .cte("stale_search_rate_limit_buckets")
        )
        return len(
            session.execute(
                delete(SearchRateLimitBucket)
                .where(SearchRateLimitBucket.id.in_(select(stale.c.id)))
                .returning(SearchRateLimitBucket.id)
            ).all()
        )


def _delete_in_batches(
    delete_batch: Callable[[], int],
    *,
    batch_size: int,
) -> int:
    total = 0
    while True:
        deleted = delete_batch()
        total += deleted
        if deleted < batch_size:
            return total


def cleanup_auth_state(
    session_factory: sessionmaker[Session],
    *,
    now: Callable[[], datetime],
    batch_size: int = 1000,
) -> CleanupCounts:
    """Delete obsolete sessions and limiter buckets in independently committed batches."""
    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    current_time = now()
    sessions_deleted = _delete_in_batches(
        lambda: _delete_expired_session_batch(
            session_factory,
            now=current_time,
            batch_size=batch_size,
        ),
        batch_size=batch_size,
    )
    rate_limits_deleted = _delete_in_batches(
        lambda: _delete_stale_rate_limit_batch(
            session_factory,
            now=current_time,
            batch_size=batch_size,
        ),
        batch_size=batch_size,
    )
    registrations_deleted = _delete_in_batches(
        lambda: _delete_registration_batch(
            session_factory, now=current_time, batch_size=batch_size
        ),
        batch_size=batch_size,
    )
    registration_rate_limits_deleted = _delete_in_batches(
        lambda: _delete_registration_limit_batch(
            session_factory, now=current_time, batch_size=batch_size
        ),
        batch_size=batch_size,
    )
    password_resets_deleted = _delete_in_batches(
        lambda: _delete_password_reset_batch(
            session_factory, now=current_time, batch_size=batch_size
        ),
        batch_size=batch_size,
    )
    search_rate_limits_deleted = _delete_in_batches(
        lambda: _delete_search_rate_limit_batch(
            session_factory, now=current_time, batch_size=batch_size
        ),
        batch_size=batch_size,
    )
    return CleanupCounts(
        registrations_deleted=registrations_deleted,
        registration_rate_limits_deleted=registration_rate_limits_deleted,
        password_resets_deleted=password_resets_deleted,
        sessions_deleted=sessions_deleted,
        rate_limits_deleted=rate_limits_deleted,
        search_rate_limits_deleted=search_rate_limits_deleted,
    )


def run_auth_cleanup() -> int:
    """Run the cleanup command and return a shell exit code."""
    settings = Settings()
    database = Database(settings.database_url)
    try:
        counts = cleanup_auth_state(database.session_factory, now=utcnow)
    except SQLAlchemyError as exc:
        print(f"auth-cleanup failed: {exc}", file=sys.stderr)
        return 1
    finally:
        database.dispose()

    print(
        "auth-cleanup complete: "
        f"sessions_deleted={counts.sessions_deleted} "
        f"rate_limits_deleted={counts.rate_limits_deleted} "
        f"registrations_deleted={counts.registrations_deleted} "
        f"registration_rate_limits_deleted={counts.registration_rate_limits_deleted}"
        f" password_resets_deleted={counts.password_resets_deleted}"
        f" search_rate_limits_deleted={counts.search_rate_limits_deleted}"
    )
    return 0
