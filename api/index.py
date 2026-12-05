"""Vercel entry point. Vercel serves this file as a Python function and looks for the ASGI object named `app`.
All requests under /api/ are rewritten to it (see vercel.json); FastAPI then routes on the original path."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.main import app  # noqa: E402,F401
