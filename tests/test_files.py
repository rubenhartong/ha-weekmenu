"""Static files HA reads at startup: a mistake there only shows up as a log error."""
import json
from pathlib import Path

import pytest

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[1] / "custom_components" / "weekmenu"


@pytest.mark.parametrize("path", sorted(ROOT.glob("*.yaml")), ids=lambda p: p.name)
def test_yaml_is_valid(path):
    assert isinstance(yaml.safe_load(path.read_text()), dict)


@pytest.mark.parametrize("path", sorted([*ROOT.glob("*.json"), *ROOT.glob("translations/*.json")]), ids=lambda p: p.name)
def test_json_is_valid(path):
    json.loads(path.read_text())
