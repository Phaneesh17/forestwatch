import threading

from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from sqlalchemy.pool import NullPool

from .config import settings

# On Vercel there is no writable, persistent disk, so SQLite cannot work there: a hosted database is required.
DB_PROBLEM = None
if settings.on_vercel and settings.database_url.startswith("sqlite"):
    DB_PROBLEM = ("No database is configured. In Vercel open Storage, create a Postgres database (Neon) and connect it to this project "
                  "(this sets DATABASE_URL), then redeploy.")

if settings.database_url.startswith("sqlite"):
    kw = {"connect_args": {"check_same_thread": False}}
elif settings.on_vercel:
    kw = {"poolclass": NullPool, "pool_pre_ping": True}   # every invocation is short-lived; the provider's pooler owns the connections
else:
    kw = {"pool_pre_ping": True, "pool_recycle": 1800}
engine = create_engine(settings.database_url, **kw)

if settings.database_url.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _fk_on(conn, _):  # SQLite ignores ON DELETE CASCADE unless this is switched on for every connection
        cur = conn.cursor(); cur.execute("PRAGMA foreign_keys=ON"); cur.close()

SessionLocal = sessionmaker(bind=engine, autoflush=False)


class Base(DeclarativeBase):
    pass


_ready, _lock = False, threading.Lock()


def ensure_schema():
    """Create missing tables once per process. Serverless hosts give no reliable startup hook, so this runs on first use."""
    global _ready
    if _ready:
        return
    with _lock:
        if _ready:
            return
        from sqlalchemy import delete, select
        from .models import DeforestationAlert, DeforestationAnalysis  # importing models registers every table
        Base.metadata.create_all(engine)
        with engine.begin() as c:  # alerts left behind by deletes made before foreign keys were enforced on SQLite
            c.execute(delete(DeforestationAlert).where(~DeforestationAlert.analysis_id.in_(select(DeforestationAnalysis.id))))
        _ready = True


def db_error_text(e: Exception) -> str:
    return f"{type(e).__name__}: {str(e).splitlines()[0][:180] if str(e) else 'no details'}"


def get_db():
    if DB_PROBLEM:
        raise HTTPException(503, DB_PROBLEM)
    try:
        ensure_schema()
    except Exception as e:
        raise HTTPException(503, "Database connection failed. Check DATABASE_URL. (" + db_error_text(e) + ")")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
