"""Which backups to keep and when to refuse a new one. Pure rules, used by both servers."""
import re
from datetime import datetime, timezone

# one backup run = one set of files sharing a time stamp: 20261127T183000_<name>.gpg
NAME = re.compile(r"^(?P<stamp>\d{8}T\d{6})_[A-Za-z0-9_.-]+\.gpg$")


# temporary databases of restore_test.py carry this prefix
RESTORE_PREFIX = "restore_check_"


def stamp_time(stamp):
    """The moment a stamp names (UTC). Raises ValueError for an impossible date."""
    return datetime.strptime(stamp, "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)


def stamp_of(filename):
    m = NAME.match(filename)
    if not m:
        return None
    try:
        stamp_time(m.group("stamp"))
    except ValueError:
        return None
    return m.group("stamp")


def to_delete(stamps, sizes, keep_daily, keep_weekly, max_total, never_below=2, protected=()):
    """Return the backup sets to remove.

    stamps: complete backup sets. sizes: stamp -> bytes.
    Kept: the newest set of each of the last `keep_daily` days that have one, plus the newest set
    of each of the last `keep_weekly` weeks. If those still exceed `max_total` bytes, the oldest
    go first. The newest `never_below` sets and the `protected` sets are never removed, whatever
    the limits say. Several runs on one day therefore never push earlier days out.
    """
    ordered = sorted(set(stamps), reverse=True)
    days, weeks = {}, {}
    for s in ordered:  # newest first, so the first one seen represents its day and week
        year, week, _ = stamp_time(s).isocalendar()
        days.setdefault(s[:8], s)
        weeks.setdefault((year, week), s)
    safe = set(ordered[:never_below]) | (set(protected) & set(ordered))
    keep = safe | set(list(days.values())[:keep_daily]) | set(list(weeks.values())[:keep_weekly])
    total = sum(sizes.get(s, 0) for s in keep)
    for s in sorted(keep):
        if total <= max_total:
            break
        if s not in safe:
            keep.remove(s)
            total -= sizes.get(s, 0)
    return sorted(set(ordered) - keep)


def has_room(free_bytes, incoming_bytes, min_free_bytes):
    """A new backup is accepted only if the disk keeps at least min_free_bytes afterwards."""
    return free_bytes - incoming_bytes >= min_free_bytes
