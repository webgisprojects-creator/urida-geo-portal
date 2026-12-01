import hashlib
import io
import json
import os
import tempfile
import unittest
from collections import namedtuple
from datetime import datetime, timedelta
from unittest import mock

import backup
import health
import policy
import receive
import restore_test

GB = 1024 ** 3


def days(n, start=datetime(2026, 11, 1, 18, 30)):
    return [(start + timedelta(days=i)).strftime("%Y%m%dT%H%M%S") for i in range(n)]


class Retention(unittest.TestCase):
    def test_keeps_seven_days_and_four_weeks(self):
        stamps = days(60)
        gone = policy.to_delete(stamps, {s: GB for s in stamps}, 7, 4, 100 * GB)
        kept = sorted(set(stamps) - set(gone))
        self.assertEqual(kept[-7:], stamps[-7:])
        self.assertTrue(7 <= len(kept) <= 11, kept)

    def test_nothing_removed_while_few(self):
        stamps = days(5)
        self.assertEqual(policy.to_delete(stamps, {s: GB for s in stamps}, 7, 4, 100 * GB), [])

    def test_size_cap_removes_oldest_first(self):
        stamps = days(10)
        gone = policy.to_delete(stamps, {s: 3 * GB for s in stamps}, 7, 0, 12 * GB)
        self.assertEqual(sorted(set(stamps) - set(gone)), stamps[-4:])

    def test_newest_two_always_survive(self):
        stamps = days(10)
        gone = policy.to_delete(stamps, {s: 50 * GB for s in stamps}, 7, 4, GB)
        self.assertEqual(sorted(set(stamps) - set(gone)), stamps[-2:])

    def test_several_runs_on_one_day_do_not_push_earlier_days_out(self):
        stamps = days(7) + [f"20261107T19{m:02d}00" for m in range(10)]
        gone = policy.to_delete(stamps, {s: GB for s in stamps}, 7, 0, 100 * GB)
        kept = set(stamps) - set(gone)
        self.assertTrue(set(days(6)) <= kept, sorted(kept))
        self.assertEqual(len(kept), 8)  # six earlier days, and the newest two of the busy day

    def test_protected_sets_survive_every_limit(self):
        stamps = days(10)
        gone = policy.to_delete(stamps, {s: GB for s in stamps}, 2, 0, GB, protected=[stamps[0]])
        self.assertNotIn(stamps[0], gone)

    def test_impossible_dates_are_not_backups(self):
        for name in ("99999999T999999_db.gpg", "20261301T000000_db.gpg", "20260230T000000_db.gpg"):
            self.assertIsNone(policy.stamp_of(name), name)

    def test_room(self):
        self.assertTrue(policy.has_room(60 * GB, GB, 50 * GB))
        self.assertFalse(policy.has_room(50 * GB, GB, 50 * GB))


class Receiver(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = {"folder": self.tmp.name, "min_free_gb": 0, "keep_daily": 2, "keep_weekly": 0, "max_total_gb": 10}

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, name, data=b"abc", digest=None, size=None, today=None):
        moment = today or policy.stamp_of(name) or days(1)[0]
        with mock.patch("builtins.print"), mock.patch("receive.now", return_value=policy.stamp_time(moment)):
            receive.put(self.cfg, name, digest or hashlib.sha256(data).hexdigest(),
                        len(data) if size is None else size, io.BytesIO(data))
        self.arrived(name, moment)

    def finish(self, stamp, today=None):
        with mock.patch("builtins.print"), \
                mock.patch("receive.now", return_value=policy.stamp_time(today or stamp)):
            marker = os.path.join(self.tmp.name, f"{stamp}.complete")
            open(marker, "w").close()
            self.arrived(f"{stamp}.complete", today or stamp)
            receive.finish(self.cfg, stamp)
        if os.path.exists(marker):
            self.arrived(f"{stamp}.complete", today or stamp)

    def arrived(self, name, moment):
        """The tests run on a simulated clock, so file times must follow it."""
        t = policy.stamp_time(moment).timestamp()
        os.utime(os.path.join(self.tmp.name, name), (t, t))

    def stored(self):
        return sorted(n for n in os.listdir(self.tmp.name) if n.endswith(".gpg"))

    def test_stores_and_never_overwrites(self):
        self.put("20261101T183000_db.gpg")
        with self.assertRaises(SystemExit):
            self.put("20261101T183000_db.gpg", b"other")

    def test_bad_checksum_leaves_nothing(self):
        with self.assertRaises(SystemExit):
            self.put("20261101T183000_db.gpg", digest="0" * 64)
        self.assertEqual(os.listdir(self.tmp.name), [])

    def test_refuses_names_outside_the_pattern(self):
        for name in ("../x.gpg", "/etc/passwd", "notes.txt", "20261101T183000_../../x.gpg"):
            with self.assertRaises(SystemExit):
                self.put(name)
        self.assertEqual(os.listdir(self.tmp.name), [])

    def test_refuses_when_disk_would_get_low(self):
        usage = namedtuple("U", "total used free")(100 * GB, 99 * GB, GB)
        self.cfg["min_free_gb"] = 50
        with mock.patch("shutil.disk_usage", return_value=usage), self.assertRaises(SystemExit):
            self.put("20261101T183000_db.gpg")

    def test_old_sets_removed_and_foreign_files_untouched(self):
        open(os.path.join(self.tmp.name, "someone-else.sql"), "w").close()
        for stamp in days(4):
            self.put(f"{stamp}_db.gpg")
            self.finish(stamp)
        self.assertIn("someone-else.sql", os.listdir(self.tmp.name))
        self.assertEqual(self.stored(), [f"{s}_db.gpg" for s in days(4)[-2:]])

    def test_refuses_a_stamp_far_from_its_own_clock(self):
        today = "20261110T183000"
        for stamp in ("20991231T000000", "20261110T203000", "20261101T000000"):
            with self.assertRaises(SystemExit):
                self.put(f"{stamp}_db.gpg", today=today)
        self.assertEqual(self.stored(), [])

    def test_a_flood_of_new_sets_cannot_remove_recent_backups(self):
        self.cfg.update(keep_daily=7, keep_weekly=0, max_total_gb=30)
        genuine = days(7)
        for stamp in genuine:
            self.put(f"{stamp}_db.gpg")
            self.finish(stamp)
        today = genuine[-1]
        for minute in range(1, 40):  # later stamps on the days already held
            for day in ("20261106", "20261107"):
                stamp = f"{day}T1830{minute:02d}"
                self.put(f"{stamp}_db.gpg", today="20261107T190000")
                self.finish(stamp, today="20261107T190000")
        self.assertTrue({f"{s}_db.gpg" for s in genuine} <= set(self.stored()), today)

    def test_recent_backups_may_not_fill_the_whole_cap(self):
        self.cfg["max_recent_gb"] = 5 / GB  # five bytes
        self.put("20261101T183000_db.gpg", b"abc")
        with self.assertRaisesRegex(SystemExit, "would pass"):
            self.put("20261102T183000_db.gpg", b"abc")

    def test_old_half_received_files_are_removed(self):
        old = os.path.join(self.tmp.name, "20261101T183000_x.gpg.partial")
        open(old, "w").close()
        self.arrived("20261101T183000_x.gpg.partial", "20261101T183000")
        self.put("20261105T183000_db.gpg")
        self.finish("20261105T183000")
        self.assertFalse(os.path.exists(old))


class Sender(unittest.TestCase):
    def test_a_run_makes_whole_sets_only(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("20261101T183000_a.gpg.partial", "20261101T183000_b.gpg", "keep.partial"):
                open(os.path.join(folder, name), "w").close()
            with mock.patch("builtins.print"):
                backup.remove_partials(folder)
            self.assertEqual(sorted(os.listdir(folder)), ["20261101T183000_b.gpg", "keep.partial"])

    def test_restore_test_copies_are_not_backed_up(self):
        with mock.patch("backup.sh", return_value="app\nrestore_check_app\npostgres\n"):
            self.assertEqual(backup.databases(), ["app", "postgres"])


class RestoreTest(unittest.TestCase):
    def test_only_database_dumps_are_restored(self):
        stamp = "20261101T183000"
        files = [f"{stamp}_{n}.gpg" for n in ("globals", "serverconfig", "app_db", "postgres")]
        self.assertEqual(restore_test.targets(files),
                         {"app_db": f"{stamp}_app_db.gpg", "postgres": f"{stamp}_postgres.gpg"})

    def test_never_drops_a_real_database(self):
        with mock.patch("restore_test.sh") as sh:
            with self.assertRaises(RuntimeError):
                restore_test.drop("nv_allnndb")
            sh.assert_not_called()

    def test_temporary_database_is_dropped_when_the_restore_fails(self):
        def sh(command):
            if "pg_restore" in command:
                raise RuntimeError("boom")
            return ""

        with mock.patch("restore_test.sh", side_effect=sh) as called:
            with self.assertRaisesRegex(RuntimeError, "boom"):
                restore_test.restore_one("gpg", "/f.gpg", "app")
        self.assertIn("dropdb", called.call_args_list[-1].args[0])
        self.assertIn("restore_check_app", called.call_args_list[-1].args[0])


class Health(unittest.TestCase):
    NOW = policy.stamp_time("20261110T200000").timestamp()
    CFG = {"disk_min_free_gb": {"/data": 100}}

    def good(self):
        return {"errors": [], "local_newest": "20261110T183000", "remote_newest": "20261110T183000",
                "restore": {"ok": True, "finished_at": self.NOW - 86400}, "failed_units": [],
                "inactive_units": [], "disk": {"/data": 500},
                "sync": {"mode": "on", "silent_seconds": 40, "held": [], "rejected": [],
                         "cache_wait_seconds": None, "alerts": []}}

    def keys(self, **changes):
        facts = self.good()
        sync = changes.pop("sync", {})
        facts.update(changes)
        facts["sync"].update(sync)
        return [k for k, _ in health.evaluate(self.CFG, facts, self.NOW)]

    def test_nothing_to_report(self):
        self.assertEqual(self.keys(), [])

    def test_each_problem_is_reported(self):
        self.assertEqual(self.keys(remote_newest="20261108T183000"), ["remote_newest"])
        self.assertEqual(self.keys(local_newest=None), ["local_newest"])
        self.assertEqual(self.keys(restore=None), ["restore"])
        self.assertEqual(self.keys(restore={"ok": False, "error": "x", "finished_at": self.NOW}), ["restore"])
        self.assertEqual(self.keys(restore={"ok": True, "finished_at": self.NOW - 9 * 86400}), ["restore"])
        self.assertEqual(self.keys(failed_units=["a.service"]), ["failed a.service"])
        self.assertEqual(self.keys(disk={"/data": 5}), ["disk /data"])
        self.assertEqual(self.keys(sync={"mode": "observe"}), ["sync mode"])
        self.assertEqual(self.keys(sync={"silent_seconds": 7200}), ["sync silent"])
        self.assertEqual(self.keys(sync={"silent_seconds": None}), ["sync silent"])
        self.assertEqual(len(self.keys(sync={"held": ["agra.v: changed"]})), 1)
        self.assertEqual(self.keys(sync={"cache_wait_seconds": 7200}), ["sync cache"])

    def test_messages_are_sent_on_change_then_daily_then_once_when_clear(self):
        problem = [("disk /data", "only 5 GB free")]
        self.assertEqual(health.decide({}, problem, 1000, 86400), "problems")
        sent = {"keys": ["disk /data"], "sent_at": 1000}
        self.assertIsNone(health.decide(sent, [("disk /data", "only 4 GB free")], 2000, 86400))
        self.assertEqual(health.decide(sent, problem, 1000 + 86400, 86400), "problems")
        self.assertEqual(health.decide(sent, problem + [("restore", "x")], 2000, 86400), "problems")
        self.assertEqual(health.decide(sent, [], 2000, 86400), "clear")
        self.assertIsNone(health.decide({"keys": []}, [], 2000, 86400))

    def test_without_a_channel_nothing_counts_as_sent(self):
        self.assertEqual(health.send({"webhook_url_file": "", "smtp": None}, "s", "b"), 0)

    def test_example_configs_are_valid(self):
        here = os.path.dirname(os.path.abspath(__file__))
        for name in ("health", "backup", "receive"):
            with open(os.path.join(here, f"{name}.example.json"), encoding="utf-8") as f:
                json.load(f)


class Config(unittest.TestCase):
    def test_only_existing_paths_are_packed(self):
        with tempfile.NamedTemporaryFile(delete=False) as f:
            pass
        try:
            with mock.patch("builtins.print"):
                command = backup.config_command([f.name, "/no/such/path"])
                self.assertIn(os.path.basename(f.name), command)
                self.assertNotIn("/no/such/path", command)
                self.assertIsNone(backup.config_command(["/no/such/path"]))
        finally:
            os.remove(f.name)


if __name__ == "__main__":
    unittest.main()
