# Daily database backup

The database server dumps every database and the roles, packs the configuration listed in `config_paths`
(PostgreSQL, PgBouncer, job settings), encrypts, verifies, and sends the files to a backup server.
Not included: the passphrase and SSH key, other servers (GeoServer data, application `.env`, web server).

| File | Runs on |
|---|---|
| `backup.py`, `urida-db-backup.service`, `urida-db-backup.timer` | database server, as root, daily at 18:30 UTC |
| `receive.py` | backup server, as the only command the database server's key may run |
| `restore_test.py`, `urida-restore-test.*` | database server, as root, Saturdays at 19:30 UTC |
| `health.py`, `urida-health.*` | database server, as root, every hour |
| `policy.py`, `test_policy.py` | retention and disk rules, used by both |

Each server has the script folder `/opt/db-backup` and stores backups in `/var/backups/urida-db`.
Config: `backup.json`, `health.json` / `receive.json` (see the examples).

## Rules

- Kept: the newest set of each of the last 7 days and of each of the last 4 weeks; at most 30 GB, oldest removed
  first; the newest 2 sets are never removed. Old sets are removed only after a new one is complete.
- Files get their real names only after the whole set is made and verified; a killed run leaves `.partial` files,
  which the next run removes.
- The backup server refuses a file if less than 50 GB would stay free (database server: 100 GB).
- Only files matching the backup name pattern, with a real date, are ever removed.
- The database server's key can store files and finish a set. It cannot read, overwrite, delete or run commands.
- In case that key is misused: a file is accepted only if its time stamp is at most 48 hours old and at most
  1 hour ahead; sets received in the last 7 days are never removed; those may fill at most 20 GB, so older sets
  keep their room. This gives about a week to notice. It does not replace a copy that the server cannot change.
- If real backups outgrow 20 GB a week the server refuses them and the health check reports it: raise
  `max_total_gb` and `max_recent_gb`.

## Restore test

`restore_test.py` restores every database of the newest local set into a temporary `restore_check_<name>`
database, counts its tables and views, drops it, and records the result. It needs free disk for one more copy of
all databases plus the 100 GB reserve. It loads the database server while it runs, so it runs on Sunday at night.

## Alerts

`health.py` reports: backup older than 27 hours (here or on the backup server), failed or late restore test,
failed or stopped units, low disk, and view sync not running, not `on`, holding views, rejecting builds, raising
alerts or waiting to clear map caches. Set one channel in `health.json`:

- `"webhook_url_file"`: a file holding the URL of a chat webhook that accepts `{"text": ...}`;
- `"smtp"`: `{"host": ..., "port": 587, "from": ..., "to": [...], "user": ..., "password_file": ...}`.

Keep those files readable by root only. Without a channel, problems are only in `journalctl -u urida-health` and
the unit shows as failed. A database server that is down cannot report itself: watch it from elsewhere too.

## Install or update

    install -m 644 backup.py policy.py restore_test.py health.py /opt/db-backup/     # database server
    install -m 644 urida-*.service urida-*.timer /etc/systemd/system/
    cp -n health.example.json /opt/db-backup/health.json                            # then edit it
    systemctl daemon-reload && systemctl enable --now urida-restore-test.timer urida-health.timer
    install -m 755 receive.py /opt/db-backup/ && install -m 644 policy.py /opt/db-backup/   # backup server

## Restore

The passphrase is in `/root/.urida_backup_passphrase` on the database server. **Keep a copy elsewhere**: without
it the backups cannot be opened.

    gpg -d --passphrase-file KEY <stamp>_<database>.gpg > database.dump
    pg_restore -d <new empty database> database.dump      # same PostgreSQL major version or newer
    gpg -d --passphrase-file KEY <stamp>_globals.gpg      # roles
    gpg -d --passphrase-file KEY <stamp>_serverconfig.gpg | tar -xzf - -C <empty folder>   # configuration

## Checks

    systemctl status urida-db-backup      journalctl -u urida-db-backup
    systemctl list-timers 'urida-*'
    journalctl -u urida-restore-test      journalctl -u urida-health

Not included: point-in-time recovery (a restore goes back to the last nightly backup).
