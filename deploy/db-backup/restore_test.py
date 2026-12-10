#!/usr/bin/env python3
"""Runs weekly on the database server (as root): proves the newest backup can really be restored.

Each database of the newest local set is decrypted straight into pg_restore, into a temporary
database named restore_check_<name>, which is dropped again, also when something fails.
Nothing unencrypted is written outside PostgreSQL. The live databases are only counted.
The result is written to <backup folder>/restore_test.json for health.py. Standard library only.
"""
import json
import os
import shlex
import shutil
import signal
import sys
from datetime import datetime, timezone

import policy
from backup import local_sets, log, sh

HERE = os.path.dirname(os.path.abspath(__file__))
COUNT = ("select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace "
         "where c.relkind in ('r', 'p', 'm') and n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema'")


def query(database, sql):
    return sh(f"cd /tmp && sudo -n -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d {shlex.quote(database)} "
              f"-c {shlex.quote(sql)}").strip()


def targets(files):
    """database name -> file, for the database dumps of one backup set."""
    found = {}
    for name in files:
        database = name.split("_", 1)[1][:-len(".gpg")]
        if database not in ("globals", "serverconfig"):
            found[database] = name
    return found


def temporary_name(database):
    return (policy.RESTORE_PREFIX + database)[:63]


def drop(database):
    if not database.startswith(policy.RESTORE_PREFIX):
        raise RuntimeError(f"will not drop {database}: not a restore test database")
    sh(f"cd /tmp && sudo -n -u postgres dropdb --if-exists --force -- {shlex.quote(database)}")


def restore_one(gpg, path, database):
    """Restore one dump into a temporary database and return its number of tables and views."""
    copy = temporary_name(database)
    quoted = copy.replace('"', '""')
    drop(copy)
    try:
        sh(f"cd /tmp && sudo -n -u postgres createdb -T template0 -- {shlex.quote(copy)}")
        # the copy holds real data: keep everyone else out while it exists
        query("template1", f'revoke connect on database "{quoted}" from public')
        sh(f"cd /tmp && {gpg} -d {shlex.quote(path)} | "
           f"nice -n 15 sudo -n -u postgres pg_restore --exit-on-error -d {shlex.quote(copy)}")
        restored, live = int(query(copy, COUNT)), int(query(database, COUNT)) if exists(database) else 0
        if live and not restored:
            raise RuntimeError(f"restored copy of {database} is empty")
        return restored, live
    finally:
        drop(copy)


def exists(database):
    literal = database.replace("'", "''")
    return query("template1", f"select count(*) from pg_database where datname = '{literal}'") == "1"


def save(folder, result):
    path = os.path.join(folder, "restore_test.json")
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1)
    os.replace(path + ".new", path)


def main():
    # a stopped service must still drop its temporary database
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("stopped"))
    with open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "backup.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    folder, key = cfg["folder"], cfg["passphrase_file"]
    sets = local_sets(folder)
    if not sets:
        raise SystemExit("no backup to test")
    stamp = max(sets)
    result = {"stamp": stamp, "ok": False, "databases": {}}
    try:
        for leftover in query("template1", "select datname from pg_database").split():
            if leftover.startswith(policy.RESTORE_PREFIX):
                drop(leftover)
        data = query("template1", "show data_directory")
        need = int(query("template1", "select coalesce(sum(pg_database_size(oid)), 0)::bigint "
                                      "from pg_database where datallowconn and not datistemplate"))
        free = shutil.disk_usage(data).free
        if not policy.has_room(free, need, cfg["min_free_gb"] * 1024 ** 3):
            raise RuntimeError(f"not enough disk for a restore test: {free // 1024 ** 3} GB free")
        gpg = f"gpg --batch --quiet --pinentry-mode loopback --passphrase-file {shlex.quote(key)}"
        for database, name in sorted(targets(sets[stamp]).items()):
            restored, live = restore_one(gpg, os.path.join(folder, name), database)
            result["databases"][database] = {"restored": restored, "live": live}
            log(f"restored {database}: {restored} tables and views (live now: {live})")
        if not result["databases"]:
            raise RuntimeError(f"set {stamp} holds no database dump")
        result["ok"] = True
    except BaseException as e:
        result["error"] = str(e)[-800:]
        raise
    finally:
        result["finished_at"] = datetime.now(timezone.utc).timestamp()
        save(folder, result)
    log(f"restore test passed for set {stamp}")


if __name__ == "__main__":
    main()
