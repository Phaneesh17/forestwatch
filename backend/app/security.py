import threading
import time
from collections import defaultdict, deque

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import get_db
from .models import User, DeforestationAnalysis

# ForestWatch runs as a single-user local app: there is no sign-in. Every request belongs to one workspace owner.
LOCAL_EMAIL = "local@forestwatch.local"
_owner = {"id": None}
_lock = threading.Lock()


def _pick_or_create(db: Session) -> User:
    """Prefer the account that already owns the most analyses, so work saved before sign-in was removed stays visible."""
    row = db.execute(select(DeforestationAnalysis.user_id, func.count()).group_by(DeforestationAnalysis.user_id).order_by(func.count().desc())).first()
    u = db.get(User, row[0]) if row else None
    u = u or db.scalar(select(User).order_by(User.id))
    if u:
        return u
    try:
        u = User(email=LOCAL_EMAIL, name="Local workspace", password_hash="!")  # "!" can never match a password hash
        db.add(u); db.commit()
    except IntegrityError:
        db.rollback()
        u = db.scalar(select(User).where(User.email == LOCAL_EMAIL))
    return u


def current_user(db: Session = Depends(get_db)) -> User:
    uid = _owner["id"]
    u = db.get(User, uid) if uid else None
    if not u:
        with _lock:
            u = _pick_or_create(db)
            _owner["id"] = u.id
    return u


_hits = defaultdict(deque)


def rate_limit(name: str, limit: int, per: int = 60):
    """Per-IP sliding window limiter (in-memory; use Redis if you run several workers)."""
    def dep(request: Request):
        ip = request.client.host if request.client else "?"
        q = _hits[(name, ip)]
        now = time.time()
        while q and now - q[0] > per:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(429, f"Too many requests. Try again in {int(per - (now - q[0])) + 1}s.")
        q.append(now)
    return dep
