"""Small SQL fixture. Callers supply fresh connections to an isolated test database."""

from contextlib import closing


def nonblank(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Expected a nonblank {field}")


class KeyConflict(ValueError):
    """An existing key cannot be used to change the original booking."""


class Bookings:
    def __init__(self, connect, *, guarded=True, postgres=False):
        self.connect = connect
        self.guarded = guarded
        self.marker = "%s" if postgres else "?"
        identity = "BIGSERIAL PRIMARY KEY" if postgres else "INTEGER PRIMARY KEY"
        unique = "UNIQUE" if guarded else ""
        with closing(connect()) as db:
            db.execute(
                f"CREATE TABLE bookings (id {identity}, "
                f"request_key TEXT NOT NULL {unique}, slot TEXT NOT NULL)"
            )
            db.commit()

    def book(self, key: str, slot: str) -> str:
        nonblank(key, "key")
        nonblank(slot, "slot")
        mark = self.marker
        sql = f"INSERT INTO bookings (request_key, slot) VALUES ({mark}, {mark})"
        if self.guarded:
            sql += " ON CONFLICT (request_key) DO NOTHING"
        with closing(self.connect()) as db:
            # Uniqueness arbitrates concurrent writers. A separate SELECT gets
            # a fresh snapshot under PostgreSQL's default READ COMMITTED.
            saved = db.execute(sql + " RETURNING id, slot", (key, slot)).fetchone()
            if saved is None:
                saved = db.execute(
                    f"SELECT id, slot FROM bookings WHERE request_key = {mark}", (key,)
                ).fetchone()
            if saved is None:
                raise RuntimeError("Booking disappeared during replay")
            booking_id, original_slot = saved
            if original_slot != slot:
                db.rollback()
                raise KeyConflict("Key already used with a different slot")
            db.commit()
        return f"B{booking_id:03d}"

    def count(self, key: str) -> int:
        with closing(self.connect()) as db:
            return db.execute(
                f"SELECT COUNT(*) FROM bookings WHERE request_key = {self.marker}",
                (key,),
            ).fetchone()[0]
