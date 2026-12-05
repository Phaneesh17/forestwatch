"""Analysis pictures, stored in the database. Older analyses saved as files under data/images are still read."""
import shutil
from pathlib import Path

from sqlalchemy import select, delete
from sqlalchemy.orm import Session

from .config import settings
from .models import StoredImage


def save(db: Session, analysis_id: int, name: str, data: bytes, mime: str = "image/png"):
    db.execute(delete(StoredImage).where(StoredImage.analysis_id == analysis_id, StoredImage.name == name))
    db.add(StoredImage(analysis_id=analysis_id, name=name, mime=mime, data=data))


def load(db: Session, analysis_id: int, name: str):
    """(bytes, mime) or None."""
    row = db.execute(select(StoredImage.data, StoredImage.mime).where(StoredImage.analysis_id == analysis_id, StoredImage.name == name)).first()
    if row:
        return bytes(row[0]), row[1]
    legacy = Path(settings.image_dir) / f"analysis_{analysis_id}" / f"{name}.png"
    try:
        if legacy.exists():
            return legacy.read_bytes(), "image/png"
    except OSError:
        pass
    return None


def purge_legacy(analysis_id: int):
    """Best-effort removal of an old on-disk image folder (a no-op where the disk is read-only)."""
    shutil.rmtree(Path(settings.image_dir) / f"analysis_{analysis_id}", ignore_errors=True)
