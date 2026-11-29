"""Empty the web app's database so testing can start from nothing, keeping ONE administrator account.

    python scripts/reset_test_data.py            show what would be removed (changes nothing)
    python scripts/reset_test_data.py --yes      back everything up to local_data/backups/, then delete

Removed: every patient, doctor, receptionist, appointment, consent, visit (encounter), referral, task, permission setting and the whole activity log,
plus the per-visit copies in local_data/encounters/. Kept: the administrator named by ADMIN_BOOTSTRAP_EMAIL in .env (same password).
Not touched: files already uploaded to Azure Blob Storage (patient folders, recordings) and the pipeline's own outputs (offline_recordings/, extraction_data/, soap_data/).
It uses the same database as the app (Azure SQL from .env, or the local SQLite file).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from sqlalchemy import delete, func, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from backend.app.webapp.db import Base, get_engine, init_db  # noqa: E402
from backend.app.webapp.models import User  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--yes", action="store_true", help="really delete (a backup is written first)")
    ap.add_argument("--keep", default=os.getenv("ADMIN_BOOTSTRAP_EMAIL", ""), help="e-mail of the administrator to keep (default: ADMIN_BOOTSTRAP_EMAIL)")
    args = ap.parse_args()
    keep = args.keep.strip().lower()
    if not keep:
        sys.exit("Say which administrator to keep: set ADMIN_BOOTSTRAP_EMAIL in .env or pass --keep you@clinic.org")
    init_db()
    engine = get_engine()
    with Session(engine) as db:
        admin = db.scalar(select(User).where(func.lower(User.email) == keep, User.role == "admin"))
        if admin is None:
            sys.exit(f"No administrator with the e-mail {keep} exists, so nothing was changed.")
        print(f"Database: {engine.dialect.name}. The administrator that stays: {admin.email}\n")
        counts = {t.name: db.scalar(select(func.count()).select_from(t)) or 0 for t in Base.metadata.sorted_tables}
        for name, n in counts.items():
            print(f"  {name:24}{n:>6}{'   (all but the administrator)' if name == 'users' else ''}")
        if not args.yes:
            print("\nNothing was changed. Run again with --yes to delete.")
            return
        # a full copy first (passwords hashes and signatures included), in a folder that git ignores
        folder = ROOT / "local_data" / "backups"
        folder.mkdir(parents=True, exist_ok=True)
        dump = {}
        for t in Base.metadata.sorted_tables:
            rows = []
            for r in db.execute(select(t)).mappings():
                rows.append({k: (v.isoformat() if isinstance(v, (datetime, date)) else v) for k, v in r.items()})
            dump[t.name] = rows
        target = folder / f"before_reset_{datetime.now():%Y%m%d_%H%M%S}.json"
        target.write_text(json.dumps(dump, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"\nBackup written: {target}")
        for t in Base.metadata.sorted_tables:
            if t.name == "users":
                db.execute(delete(t).where(t.c.id != admin.id))
            else:
                db.execute(delete(t))
        admin.failed_attempts, admin.locked_until = 0, None
        db.commit()
    mirror = ROOT / "local_data" / "encounters"
    if mirror.exists():
        shutil.rmtree(mirror)
        print("Removed the local per-visit copies (local_data/encounters).")
    print("Done. Sign in as the administrator and create the doctors and the receptionist.")


if __name__ == "__main__":
    main()
