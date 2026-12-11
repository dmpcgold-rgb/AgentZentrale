"""Transactional desk state and append-only authenticated journal.
PostgreSQL is the deployment backend; SQLite is for local/single-process tests.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def encode(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


class Store:
    def __init__(self, database: str, audit_key: bytes):
        self.database = database
        self.postgres = database.startswith(("postgresql://", "postgres://"))
        if len(audit_key) < 32:
            raise ValueError("DESK_AUDIT_KEY must contain at least 32 bytes")
        self.key = audit_key
        self.bootstrap()

    def connect(self):
        if self.postgres:
            import psycopg
            return psycopg.connect(self.database)
        return sqlite3.connect(self.database, timeout=15)

    def sql(self, conn, query, values=()):
        return conn.execute(query.replace("?", "%s") if self.postgres else query, values)

    def bootstrap(self):
        with self.connect() as conn:
            self.sql(conn, "CREATE TABLE IF NOT EXISTS desk_state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
            self.sql(conn, """CREATE TABLE IF NOT EXISTS desk_journal (
                seq BIGINT PRIMARY KEY, envelope TEXT NOT NULL, mac TEXT NOT NULL)""")
            self.sql(conn, "INSERT INTO desk_state(id,body) VALUES(1,?) ON CONFLICT(id) DO NOTHING", ("{}",))
            conn.commit()

    @contextmanager
    def transaction(self):
        with self.connect() as conn:
            if not self.postgres:
                self.sql(conn, "BEGIN IMMEDIATE")
            row = self.sql(conn, "SELECT body FROM desk_state WHERE id=1"
                           + (" FOR UPDATE" if self.postgres else "")).fetchone()
            original = row[0]
            box = json.loads(original)
            tx = Transaction(self, conn, box)
            try:
                yield tx
                final = encode(box)
                if final != original:
                    self.sql(conn, "UPDATE desk_state SET body=? WHERE id=1", (final,))
                conn.commit()
            except BaseException:
                conn.rollback()
                raise

    def snapshot(self):
        with self.connect() as c:
            return json.loads(self.sql(c, "SELECT body FROM desk_state WHERE id=1").fetchone()[0])

    def events(self, after: int, limit: int = 100):
        with self.connect() as c:
            rows = self.sql(c, "SELECT envelope FROM desk_journal WHERE seq > ? ORDER BY seq LIMIT ?",
                            (after, min(max(limit, 1), 200))).fetchall()
        return [json.loads(row[0]) for row in rows]

    def sign(self, previous: str, envelope: str):
        return hmac.new(self.key, (previous + "\n" + envelope).encode(), hashlib.sha256).hexdigest()

    def verify_journal(self):
        # A separate protected backup of the tail MAC also detects truncation.
        seq, previous = 0, "0" * 64
        with self.connect() as c:
            for number, body, mac in self.sql(c, "SELECT seq,envelope,mac FROM desk_journal ORDER BY seq"):
                if number != seq + 1 or json.loads(body)["seq"] != number or not hmac.compare_digest(self.sign(previous, body), mac):
                    return {"ok": False, "last_verified_seq": seq}
                seq, previous = number, mac
        return {"ok": True, "last_verified_seq": seq, "tail_mac": previous}


class Transaction:
    def __init__(self, store, conn, state):
        self.store, self.conn, self.state = store, conn, state

    def event(self, kind, actor, payload, status="info"):
        row = self.store.sql(self.conn, "SELECT seq,mac FROM desk_journal ORDER BY seq DESC LIMIT 1").fetchone()
        seq, previous = row if row else (0, "0" * 64)
        res = {"seq": seq + 1, "type": kind, "at": now_iso(), "actor": actor,
               "status": status, "payload": payload}
        body = encode(res)
        self.store.sql(self.conn, "INSERT INTO desk_journal(seq,envelope,mac) VALUES(?,?,?)",
                       (seq + 1, body, self.store.sign(previous, body)))
        return res
