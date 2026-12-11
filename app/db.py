"""Shared by the API modules: the database pools and the in-memory answer cache."""
import os
import threading
import time
from collections import OrderedDict

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool


def cap(n: int) -> int:
    """OP_POOL_MAX=1 makes every pool hold at most 1 connection: for tests and dev servers (the role may hold 10 in all)."""
    return min(n, int(os.environ.get("OP_POOL_MAX", n)))


# Read-only sessions with a time limit: the API can never write, and one slow query cannot hold a connection.
# work_mem: a search sorts up to 10,000 matches in memory (see search); the default 4 MB spills that to disk.
OPTS = "-c default_transaction_read_only=on -c statement_timeout=15000 -c work_mem=32MB"
ws = ConnectionPool(os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep"), min_size=1, max_size=cap(2),   # the role may hold 10 in all: 2+1+1 here, 2 for the sync; 4 kept free so two other sessions can hold 2 each
                    kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)
hub = ConnectionPool(os.environ.get("HUB_DSN", "host=127.0.0.1 dbname=scrape_hub"), min_size=0, max_size=cap(1),
                     kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)
gem = ConnectionPool(os.environ.get("GEM_DSN", "host=127.0.0.1 dbname=gem"), min_size=0, max_size=cap(1),
                     kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)


class TTL:
    """In-memory cache: at most n answers, each kept for ttl seconds; the least recently used goes first.
    shortcut: one cache per process, so it is per uvicorn worker; use a shared cache (Redis) when there are several."""
    def __init__(self, ttl: float, n: int):
        self.ttl, self.n, self.d, self.lock = ttl, n, OrderedDict(), threading.Lock()

    def get(self, k):
        with self.lock:
            hit = self.d.get(k)
            if hit and hit[0] > time.monotonic():
                self.d.move_to_end(k)
                return hit[1]
            return None

    def put(self, k, v):
        with self.lock:
            self.d[k] = (time.monotonic() + self.ttl, v)
            self.d.move_to_end(k)
            while len(self.d) > self.n:
                self.d.popitem(last=False)
        return v
