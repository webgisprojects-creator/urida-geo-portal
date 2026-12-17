#!/usr/bin/env python3
"""Runs hourly on the database server (as root): tells a person when backups or view sync go wrong.

Reads only. Checks the age of the newest backup here and on the backup server, the weekly restore
test, systemd units, disk space and, if configured, the view sync job's tables. A message is sent
when the list of problems changes, again every `repeat_hours`, and once when all is clear.
Exit status is 1 while there is a problem. Standard library only.
"""
import json
import os
import shlex
import shutil
import smtplib
import socket
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage

import policy
from backup import local_sets

HERE = os.path.dirname(os.path.abspath(__file__))

# one JSON document about the view sync job; read-only transaction, direct connection
SYNC_SQL = """BEGIN TRANSACTION READ ONLY;
SELECT json_build_object(
 'mode', c.mode,
 'silent_seconds', extract(epoch FROM now() - c.last_run_at),
 'held', (SELECT coalesce(json_agg(view_name || ': ' || coalesce(held_reason, '') ORDER BY view_name), '[]')
            FROM mv_sync.view_state WHERE held),
 'rejected', (SELECT coalesce(json_agg(view_name ORDER BY view_name), '[]')
                FROM mv_sync.view_state WHERE rejected_sig IS NOT NULL AND rejected_sig = seen_sig AND NOT held),
 'cache_wait_seconds', (SELECT extract(epoch FROM now() - min(queued_at)) FROM mv_sync.cache_queue),
 'alerts', (SELECT coalesce(json_agg(DISTINCT coalesce(view_name || ': ', '') || detail), '[]')
              FROM mv_sync.run_log WHERE action = 'alert' AND at > now() - interval '70 minutes'))
 FROM mv_sync.control c;
ROLLBACK;
"""


def run(command, text=None):
    return subprocess.run(command, input=text, capture_output=True, text=True, check=False, timeout=300)


# ------------------------------------------------------------------ gathering
def gather(cfg):
    with open(cfg["backup_config"], encoding="utf-8") as f:
        backup = json.load(f)
    facts = {"errors": []}
    facts["local_newest"] = max(local_sets(backup["folder"]), default=None)

    remote = run(["bash", "-c", f"{backup['ssh_command']} status"])
    if remote.returncode:
        facts["errors"].append(("remote", f"cannot ask the backup server: {remote.stderr.strip()[-200:]}"))
    else:
        facts["remote_newest"] = max((s for s in remote.stdout.split()), default=None)

    path = os.path.join(backup["folder"], "restore_test.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            facts["restore"] = json.load(f)

    facts["failed_units"] = [u for u in cfg.get("units_not_failed", [])
                             if run(["systemctl", "is-failed", "--quiet", u]).returncode == 0]
    facts["inactive_units"] = [u for u in cfg.get("units_active", [])
                               if run(["systemctl", "is-active", "--quiet", u]).returncode != 0]
    facts["disk"] = {p: shutil.disk_usage(p).free / 1024 ** 3 for p in cfg.get("disk_min_free_gb", {})}

    if cfg.get("sync_database"):
        p = run(["bash", "-c", "cd /tmp && sudo -n -u postgres psql -X -qAt -v ON_ERROR_STOP=1 "
                 f"-p {int(cfg.get('sync_port', 5432))} -d {shlex.quote(cfg['sync_database'])} -f -"], SYNC_SQL)
        if p.returncode:
            facts["errors"].append(("sync", f"cannot read the view sync job's tables: {p.stderr.strip()[-200:]}"))
        else:
            facts["sync"] = json.loads(p.stdout.strip())
    return facts


# ------------------------------------------------------------------ judging
def listed(items, limit=5):
    more = f" and {len(items) - limit} more" if len(items) > limit else ""
    return "; ".join(str(i)[:160] for i in items[:limit]) + more


def evaluate(cfg, facts, now):
    """Return [(key, message)]. The key names the problem and stays the same while it lasts."""
    problems = list(facts.get("errors", []))

    def age_hours(stamp):
        return (now - policy.stamp_time(stamp).timestamp()) / 3600

    limit = cfg.get("max_backup_age_hours", 27)
    for key, label in (("local_newest", "on the database server"), ("remote_newest", "on the backup server")):
        if key not in facts:
            continue
        newest = facts[key]
        if newest is None:
            problems.append((key, f"no complete backup {label}"))
        elif age_hours(newest) > limit:
            problems.append((key, f"newest backup {label} is {age_hours(newest):.0f} hours old"))

    restore, days = facts.get("restore"), cfg.get("max_restore_age_days", 8)
    if restore is None:
        problems.append(("restore", "the restore test has never run"))
    elif not restore.get("ok"):
        problems.append(("restore", f"restore test failed: {restore.get('error', 'unknown')[-300:]}"))
    elif now - restore["finished_at"] > days * 86400:
        problems.append(("restore", f"no restore test for more than {days} days"))

    problems += [(f"failed {u}", f"{u} has failed") for u in facts.get("failed_units", [])]
    problems += [(f"inactive {u}", f"{u} is not running") for u in facts.get("inactive_units", [])]
    for path, free in facts.get("disk", {}).items():
        need = cfg["disk_min_free_gb"][path]
        if free < need:
            problems.append((f"disk {path}", f"only {free:.0f} GB free on {path}, {need} GB wanted"))

    sync = facts.get("sync")
    if sync:
        silent = sync.get("silent_seconds")
        minutes = cfg.get("max_sync_silence_minutes", 60)
        if sync["mode"] != "on":
            problems.append(("sync mode", f"view sync mode is '{sync['mode']}', views are not being updated"))
        if sync["mode"] != "off" and (silent is None or silent > minutes * 60):
            problems.append(("sync silent", f"view sync has not finished a run for more than {minutes} minutes"))
        for key, label in (("held", "views held"), ("rejected", "views with a rejected build")):
            if sync[key]:
                problems.append((f"sync {key} {sync[key]}", f"{len(sync[key])} {label}: {listed(sync[key])}"))
        waiting = sync.get("cache_wait_seconds")
        if waiting and waiting > 3600:
            problems.append(("sync cache", "map tile caches have waited more than an hour to be cleared"))
        if sync["alerts"]:
            problems.append((f"sync alerts {sorted(sync['alerts'])}", f"view sync alerts: {listed(sync['alerts'])}"))
    return problems


def decide(previous, problems, now, repeat_seconds):
    """What to send now: 'problems', 'clear' or None. previous = {"keys": [...], "sent_at": t}."""
    keys = sorted(k for k, _ in problems)
    if not keys:
        return "clear" if previous.get("keys") else None
    if keys != previous.get("keys") or now - previous.get("sent_at", 0) >= repeat_seconds:
        return "problems"
    return None


# ------------------------------------------------------------------ sending
def secret(path):
    with open(path, encoding="utf-8") as f:
        return f.read().strip()


def send(notify, subject, body):
    """Send through every configured channel. Returns the number used; raises if one fails."""
    used = 0
    if notify.get("webhook_url_file"):
        data = json.dumps({"text": f"{subject}\n{body}"}).encode()
        request = urllib.request.Request(secret(notify["webhook_url_file"]), data=data,
                                         headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60):
            used += 1
    mail = notify.get("smtp")
    if mail:
        message = EmailMessage()
        message["Subject"], message["From"], message["To"] = subject, mail["from"], ", ".join(mail["to"])
        message.set_content(body)
        with smtplib.SMTP(mail["host"], mail.get("port", 587), timeout=60) as server:
            server.starttls()
            if mail.get("user"):
                server.login(mail["user"], secret(mail["password_file"]))
            server.send_message(message)
            used += 1
    return used


def main():
    with open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "health.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    now = datetime.now(timezone.utc).timestamp()
    try:
        problems = evaluate(cfg, gather(cfg), now)
    except Exception as e:  # a broken check must be reported too
        problems = [("check", f"the health check itself failed: {type(e).__name__}: {e}")]
    for _, message in problems:
        print("PROBLEM", message)
    if not problems:
        print("all checks passed")

    state_file = cfg["state_file"]
    previous = {}
    if os.path.exists(state_file):
        with open(state_file, encoding="utf-8") as f:
            previous = json.load(f)
    action = decide(previous, problems, now, cfg.get("repeat_hours", 24) * 3600)
    if action:
        host = socket.gethostname()
        subject = f"[URIDA {host}] " + (f"{len(problems)} problem(s)" if problems else "all clear")
        body = "\n".join(f"- {m}" for _, m in problems) or "All backup and view sync checks pass again."
        if send(cfg.get("notify", {}), subject, body):
            os.makedirs(os.path.dirname(state_file), exist_ok=True)
            with open(state_file, "w", encoding="utf-8") as f:
                json.dump({"keys": sorted(k for k, _ in problems), "sent_at": now}, f)
            print("message sent")
        else:
            print("NOT SENT: no notification channel is configured")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
