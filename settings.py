"""Your own addresses and names, from data/settings.json (never committed). See settings.example.json."""
import json
from pathlib import Path

try:
    ALL = json.loads((Path(__file__).parent / "data/settings.json").read_text())
except FileNotFoundError:
    ALL = {}


def get(name, default=""):
    return ALL.get(name, default)
