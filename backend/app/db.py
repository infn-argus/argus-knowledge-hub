import os
from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATABASE_URL = os.environ["DATABASE_URL"]

engine = create_engine(DATABASE_URL, pool_pre_ping=True, pool_size=20, max_overflow=20)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


@contextmanager
def keeping(db):
    """While inside, what the session has read stays in it. A session holds its records weakly: one looked up and let
    go is read from the database again at the next look, so a loop over hundreds of records asks for the same few
    types and floors at every turn. Nested uses are one. `db.info["keeping"]` is a place for what else is worked out
    once meanwhile (services/visibility.shared_with)."""
    if db.info.get("keeping") is not None:
        yield
        return
    kept = []

    def keep(_session, instance):
        kept.append(instance)
    db.info["keeping"] = {}
    event.listen(db, "loaded_as_persistent", keep)
    try:
        yield
    finally:
        event.remove(db, "loaded_as_persistent", keep)
        db.info.pop("keeping", None)


def get_db():
    db = SessionLocal()
    from app.services.infn_mail import track_request
    track_request(db)
    try:
        yield db
    finally:
        try:
            from app.services.infn_mail import deliver_request
            deliver_request(db)
        except Exception:
            # The operation is already committed; mail failure must not turn it into an API failure.
            import logging
            logging.getLogger("argus.notify").error("Request mail delivery failed; notifications remain pending")
        finally:
            db.close()
