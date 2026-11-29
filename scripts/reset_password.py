"""Reset a forgotten password from the command line (for example when the only administrator is locked out).

    python scripts/reset_password.py                  list the administrator accounts
    python scripts/reset_password.py you@clinic.org   give that account a new temporary password

It uses the same database as the app (Azure SQL from .env, or the local SQLite file). The account must choose its own password at the next
sign-in, and any lock from failed attempts is cleared. The action is written to the audit log.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from sqlalchemy import func, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from backend.app.webapp import security  # noqa: E402
from backend.app.webapp.admin import temporary_password  # noqa: E402
from backend.app.webapp.db import get_engine, init_db  # noqa: E402
from backend.app.webapp.models import ActivityLog, User  # noqa: E402


def main() -> None:
    init_db()
    with Session(get_engine()) as db:
        if len(sys.argv) < 2:
            admins = list(db.scalars(select(User).where(User.role == "admin").order_by(User.email)))
            print("Administrator accounts:" if admins else "There is no administrator account yet. Set ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD in .env and start the app.")
            for u in admins:
                print(f"  {u.email}  ({'active' if u.is_active else 'deactivated'})")
            print("\nRun again with the e-mail address to reset, for example:  python scripts/reset_password.py you@clinic.org")
            return
        email = sys.argv[1].strip().lower()
        user = db.scalar(select(User).where(func.lower(User.email) == email))
        if user is None:
            sys.exit(f"No account with the e-mail {email}. Run without arguments to list the administrators.")
        password = temporary_password()
        user.password_hash, user.must_change_password, user.failed_attempts, user.locked_until, user.is_active = security.hash_password(password), True, 0, None, True
        db.add(ActivityLog(user_id=user.id, action="PASSWORD_RESET", target=user.id, detail=f"{user.email} (reset from the command line)"))
        db.commit()
        print(f"\nNew temporary password for {user.email}:\n\n    {password}\n\nSign in with it; you will be asked to choose your own password straight away.")


if __name__ == "__main__":
    main()
