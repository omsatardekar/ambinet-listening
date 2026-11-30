"""Which database the web app uses is decided by .env only; a missing value must be loud, never a silent switch to the local file."""
from __future__ import annotations

import pytest

from backend.app.webapp import db

SETTINGS = ("DATABASE_URL", "REQUIRE_AZURE_SQL", *db.AZURE_SQL_SETTINGS)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for name in SETTINGS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(db, "_engine", None)
    monkeypatch.setattr(db, "_factory", None)


def test_all_four_settings_mean_azure_sql(monkeypatch):
    for name in db.AZURE_SQL_SETTINGS:
        monkeypatch.setenv(name, "x")
    assert db.database_info()["kind"] == "azure_sql"


@pytest.mark.parametrize("missing", db.AZURE_SQL_SETTINGS)
def test_any_missing_setting_means_the_local_file_and_says_which(monkeypatch, missing):
    for name in db.AZURE_SQL_SETTINGS:
        monkeypatch.setenv(name, "x")
    monkeypatch.setenv(missing, "   ")                                  # blank counts as missing
    info = db.database_info()
    assert info["kind"] == "sqlite" and info["missing"] == [missing] and missing in info["reason"]


def test_nothing_set_is_the_local_file():
    info = db.database_info()
    assert info["kind"] == "sqlite" and len(info["missing"]) == 4


def test_the_health_answer_has_no_secrets(monkeypatch):
    for name in db.AZURE_SQL_SETTINGS:
        monkeypatch.setenv(name, "super-secret-value")
    assert "super-secret-value" not in str(db.database_info())


def test_a_database_url_wins(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "sqlite://")
    assert db.database_info()["kind"] == "custom"


def test_the_local_file_gives_a_loud_warning(caplog, tmp_path, monkeypatch):
    monkeypatch.setattr(db, "PROJECT_ROOT", tmp_path)
    with caplog.at_level("WARNING", logger="ambient_demo.db"):
        db.get_engine()
    assert any("LOCAL SQLITE" in r.message and "other computers" in r.message for r in caplog.records)


def test_require_azure_sql_refuses_to_start_on_the_local_file(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "PROJECT_ROOT", tmp_path)
    monkeypatch.setenv("REQUIRE_AZURE_SQL", "1")
    with pytest.raises(RuntimeError, match="REQUIRE_AZURE_SQL"):
        db.get_engine()
    assert db._engine is None
