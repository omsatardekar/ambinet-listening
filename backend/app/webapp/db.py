"""Database connection for the web app (users, patients, encounters ...).

Production: Azure SQL Database through the Microsoft ODBC Driver 18. Set these in .env (never commit real values):
    AZURE_SQL_SERVER=<name>.database.windows.net     AZURE_SQL_DATABASE=<db>
    AZURE_SQL_USER=<user>                            AZURE_SQL_PASSWORD=<password>
    AZURE_SQL_DRIVER=ODBC Driver 18 for SQL Server   (optional, this is the default)
Alternatively set DATABASE_URL to any SQLAlchemy URL.
Without any of them the app uses a local SQLite file in local_data/ (git-ignored), so development works without Azure.
"""
from __future__ import annotations

import logging
import os
from collections.abc import Iterator
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import URL, Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

logger = logging.getLogger("ambient_demo.db")
PROJECT_ROOT = Path(__file__).resolve().parents[3]


class Base(DeclarativeBase):
    pass


def database_url() -> str | URL:
    explicit = os.getenv("DATABASE_URL", "").strip()
    if explicit:
        return explicit
    server, name, user, password = (os.getenv(k, "").strip() for k in ("AZURE_SQL_SERVER", "AZURE_SQL_DATABASE", "AZURE_SQL_USER", "AZURE_SQL_PASSWORD"))
    if server and name and user and password:
        driver = os.getenv("AZURE_SQL_DRIVER", "ODBC Driver 18 for SQL Server").strip()
        odbc = (f"DRIVER={{{driver}}};SERVER=tcp:{server},1433;DATABASE={name};UID={user};PWD={{{password}}};"
                "Encrypt=yes;TrustServerCertificate=no;Connection Timeout=30")
        return URL.create("mssql+pyodbc", query={"odbc_connect": odbc})
    folder = PROJECT_ROOT / "local_data"
    folder.mkdir(exist_ok=True)
    return f"sqlite:///{(folder / 'webapp.db').as_posix()}"


_engine: Engine | None = None
_factory: sessionmaker[Session] | None = None


def get_engine() -> Engine:
    global _engine, _factory
    if _engine is None:
        url = database_url()
        _engine = create_engine(url, pool_pre_ping=True, future=True)
        _factory = sessionmaker(bind=_engine, expire_on_commit=False)
        logger.info("Web app database: %s", _engine.dialect.name)
    return _engine


def init_db(engine: Engine | None = None) -> None:
    """Create the tables that do not exist yet and add any new nullable columns to tables that do. (Alembic migrations replace this before the schema changes in other ways.)"""
    from . import models  # noqa: F401  (registers the tables)

    engine = engine or get_engine()
    Base.metadata.create_all(engine)
    _add_missing_columns(engine)


def _add_missing_columns(engine: Engine) -> None:
    from sqlalchemy import inspect, text

    inspector = inspect(engine)
    for table in Base.metadata.sorted_tables:
        if not inspector.has_table(table.name):
            continue
        have = {c["name"] for c in inspector.get_columns(table.name)}
        for column in table.columns:
            if column.name in have:
                continue
            if not column.nullable and column.default is None and column.server_default is None:
                logger.error("Column %s.%s is missing and cannot be added automatically (not nullable, no default)", table.name, column.name)
                continue
            ddl = f"{column.name} {column.type.compile(dialect=engine.dialect)} NULL"      # added as nullable so existing rows stay valid; the app always fills it in
            keyword = "ADD" if engine.dialect.name == "mssql" else "ADD COLUMN"
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table.name} {keyword} {ddl}"))
            logger.info("Added column %s.%s", table.name, column.name)


def get_session() -> Iterator[Session]:
    get_engine()
    assert _factory is not None
    with _factory() as session:
        yield session
