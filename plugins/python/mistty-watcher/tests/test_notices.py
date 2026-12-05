"""Each detector's clock, the once-per-episode rule and the reply each point sends.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-watcher/tests
"""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN / "lib"))
sys.path.insert(0, str(PLUGIN / "hooks"))

import config as watcher_config
import incidents
import notices
import phone
import watcher
from config import WatcherConfig
from git_facts import Head
from ledger_line import LedgerFacts
from store import LastTurn, Wait

NOW = 1796000000000
SHA = "5971d56843d817d6ca7adc7bdbdd09c460777a83"
CONFIG = WatcherConfig()
DIRTY = Head(SHA, "haag/g3-raise-watcher", 0, 1, 0, 1, ("card.py",))
CLEAN = Head(SHA, "haag/g3-raise-watcher", 0, 0, 0, 0, ())
LEDGER_ON = LedgerFacts(True, True, 2, 2, "Wrote the card module.")


def open_wait(minutes: int) -> Wait:
    opened = NOW - minutes * 60_000
    return Wait("user-input-1", "turn-aa", opened, opened, "completed")


def snapshot(
    point: str = "post_agent",
    mind: str = "idle",
    head: Head | None = DIRTY,
    waits: tuple[Wait, ...] = (),
    last_turn: LastTurn | None = None,
    ledger: LedgerFacts = LedgerFacts(False, False, 0, None, ""),
    silence: int = 0,
    seen: dict[str, int] | None = None,
) -> notices.Snapshot:
    return notices.Snapshot(
        point=point,
        mind=mind,
        head=head,
        waits=waits,
        last_turn=last_turn if last_turn is not None else LastTurn("turn-bb", NOW),
        ledger=ledger,
        silence=silence,
        seen=seen if seen is not None else {},
        now_ms=NOW,
    )


class DirtyTurnTest(unittest.TestCase):
    def test_an_idle_turn_with_changed_paths_raises_once(self) -> None:
        found = notices.detect(snapshot(), CONFIG)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].condition, notices.Condition.DIRTY_TURN)
        self.assertIn("(1 changed path)", found[0].line)
        self.assertIn("haag/g3-raise-watcher", found[0].line)

        state = notices.empty_state()
        self.assertEqual(len(notices.raise_once(state, found, NOW)), 1)
        self.assertEqual(notices.raise_once(state, found, NOW), ())

    def test_a_new_episode_raises_again_after_the_condition_closes(self) -> None:
        state = notices.empty_state()
        notices.raise_once(state, notices.detect(snapshot(), CONFIG), NOW)
        self.assertEqual(notices.raise_once(state, (), NOW + 1), ())
        self.assertEqual(state["raised"], {})
        twice = Head(SHA, "b", 0, 2, 0, 2, ("a", "b"))
        again = notices.detect(snapshot(head=twice), CONFIG)
        self.assertEqual(len(notices.raise_once(state, again, NOW + 2)), 1)

    def test_a_running_turn_and_a_clean_tree_raise_nothing(self) -> None:
        self.assertEqual(notices.detect(snapshot(mind="running"), CONFIG), ())
        self.assertEqual(notices.detect(snapshot(head=CLEAN), CONFIG), ())
        self.assertEqual(notices.detect(snapshot(head=None), CONFIG), ())

    def test_the_dirty_condition_belongs_to_the_turn_end(self) -> None:
        for point in ("pre_agent", "post_tool", "notification"):
            with self.subTest(point=point):
                quiet = snapshot(point=point)
                self.assertEqual(notices.detect(quiet, CONFIG), ())


class AskTest(unittest.TestCase):
    def test_an_open_ask_raises_at_ten_minutes(self) -> None:
        under = notices.detect(snapshot("pre_agent", waits=(open_wait(9),)), CONFIG)
        self.assertEqual(under, ())
        over = notices.detect(snapshot("pre_agent", waits=(open_wait(10),)), CONFIG)
        self.assertEqual(len(over), 1)
        self.assertEqual(over[0].condition, notices.Condition.ASK_UNANSWERED)
        self.assertIn("ask unanswered for 10 min", over[0].line)

    def test_an_answered_ask_is_not_a_notice(self) -> None:
        answered = Wait("user-input-1", "turn-aa", NOW - 900_000, NOW, "completed")
        self.assertEqual(
            notices.detect(snapshot("pre_agent", waits=(answered,)), CONFIG), ()
        )

    def test_the_notification_point_can_open_a_condition_earlier(self) -> None:
        wait = open_wait(5)
        episode = f"{notices.Condition.ASK_UNANSWERED}:{wait.id}"
        seen = {episode: wait.created_at - 600_000}
        found = notices.detect(snapshot("pre_agent", waits=(wait,), seen=seen), CONFIG)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].episode, episode)

    def test_the_notification_point_sees_a_wait_it_cannot_deliver(self) -> None:
        old = LastTurn("turn-bb", NOW - 600_000)
        quiet = snapshot("notification", mind="running", last_turn=old)
        found = notices.detect(quiet, CONFIG)
        self.assertEqual(len(found), 1)
        self.assertIsNone(watcher.payload("notification", "", (found[0].line,)))

    def test_the_oldest_open_ask_is_the_one_named(self) -> None:
        waits = (open_wait(12), open_wait(30))
        found = notices.detect(snapshot("pre_agent", waits=waits), CONFIG)
        self.assertEqual(len(found), 1)
        self.assertIn("30 min", found[0].line)


class WaitTest(unittest.TestCase):
    def test_a_running_turn_ten_minutes_old_is_a_wait(self) -> None:
        old = LastTurn("turn-bb", NOW - 600_000)
        found = notices.detect(snapshot("post_tool", mind="running", last_turn=old), CONFIG)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].condition, notices.Condition.WAIT_OPEN)
        self.assertIn("running turn open 10 min", found[0].line)

    def test_a_fresh_turn_or_an_idle_mind_is_not_a_wait(self) -> None:
        fresh = LastTurn("turn-bb", NOW - 60_000)
        self.assertEqual(
            notices.detect(snapshot("post_tool", mind="running", last_turn=fresh), CONFIG),
            (),
        )
        old = LastTurn("turn-bb", NOW - 900_000)
        self.assertEqual(
            notices.detect(snapshot("post_tool", mind="idle", last_turn=old), CONFIG), ()
        )

    def test_the_wait_wording_differs_from_the_ask_wording(self) -> None:
        old = LastTurn("turn-bb", NOW - 600_000)
        wait = notices.detect(snapshot("pre_agent", mind="running", last_turn=old), CONFIG)
        ask = notices.detect(snapshot("pre_agent", waits=(open_wait(10),)), CONFIG)
        self.assertIn("turn open", wait[0].line)
        self.assertIn("ask unanswered", ask[0].line)


class SilentLedgerTest(unittest.TestCase):
    def test_two_turns_without_a_new_entry_raise(self) -> None:
        one = notices.detect(snapshot(head=CLEAN, silence=1, ledger=LEDGER_ON), CONFIG)
        self.assertEqual(one, ())
        two = notices.detect(snapshot(head=CLEAN, silence=2, ledger=LEDGER_ON), CONFIG)
        self.assertEqual(len(two), 1)
        self.assertEqual(two[0].condition, notices.Condition.LEDGER_SILENT)
        self.assertIn("no new entry for 2 turns", two[0].line)

    def test_an_inactive_ledger_never_raises(self) -> None:
        off = LedgerFacts(True, False, 0, None, "")
        quiet = snapshot(head=CLEAN, silence=9, ledger=off)
        self.assertEqual(notices.detect(quiet, CONFIG), ())

    def test_the_counter_starts_at_the_observed_entry_count(self) -> None:
        state = notices.empty_state()
        self.assertEqual(notices.count_silence(state, 2), 0)
        self.assertEqual(notices.count_silence(state, 2), 1)
        self.assertEqual(notices.count_silence(state, 3), 0)
        self.assertEqual(notices.count_silence(state, 3), 1)


class StateTest(unittest.TestCase):
    def test_the_mind_stamp_moves_only_when_the_word_does(self) -> None:
        state = notices.empty_state()
        self.assertEqual(notices.observe_mind(state, "idle", NOW), NOW)
        self.assertEqual(notices.observe_mind(state, "idle", NOW + 5), NOW)
        self.assertEqual(notices.observe_mind(state, "running", NOW + 9), NOW + 9)

    def test_a_corrupt_state_loads_empty_and_keeps_both_maps(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as folder:
            store = Path(folder)
            path = notices.state_path(store, "s1")
            path.parent.mkdir(parents=True)
            path.write_text("{broken", encoding="utf-8")
            self.assertEqual(notices.load_state(store, "s1"), notices.empty_state())
            path.write_text('{"raised": null, "first_seen": null}', encoding="utf-8")
            state = notices.load_state(store, "s1")
            self.assertEqual(state["raised"], {})
            self.assertEqual(state["first_seen"], {})
            notices.save_state(store, "s1", state)
            saved = notices.load_state(store, "s1")
            self.assertEqual(saved["card_version"], 1)


class ReplyTest(unittest.TestCase):
    def test_a_post_agent_reply_never_carries_a_decision(self) -> None:
        reply = watcher.payload("post_agent", "card", ("watcher: a notice",))
        self.assertEqual(reply, {"system_message": "watcher: a notice"})
        self.assertNotIn("decision", reply or {})

    def test_a_pre_agent_reply_carries_the_card_and_the_notice(self) -> None:
        reply = watcher.payload("pre_agent", "the card", ("watcher: a notice",))
        self.assertEqual(
            reply,
            {
                "hook_specific_output": {"additional_context": "the card"},
                "system_message": "watcher: a notice",
            },
        )

    def test_a_quiet_point_replies_with_nothing(self) -> None:
        self.assertIsNone(watcher.payload("post_agent", "card", ()))
        self.assertIsNone(watcher.payload("notification", "card", ("line",)))

    def test_a_subagent_event_and_an_unknown_point_are_ignored(self) -> None:
        subagent = watcher.Call.from_event(
            {
                "hook_event_name": "post_agent",
                "session_id": "s1",
                "parent_session_id": "p1",
                "cwd": "/repo",
            }
        )
        self.assertTrue(subagent.subagent)
        unknown = watcher.Call.from_event(
            {"hook_event_name": "pre_tool", "session_id": "s1"}
        )
        self.assertEqual(unknown.point, "pre_tool")
        self.assertNotIn("pre_tool", watcher.POINTS)


class StoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)
        self.store = Path(self._dir.name)

    def write_config(self, body: str) -> None:
        (self.store / "config.json").write_text(body, encoding="utf-8")

    def test_no_config_file_is_the_empty_config(self) -> None:
        config = watcher_config.load_config(self.store)
        self.assertEqual(config.phone_command, ())
        self.assertEqual(config.waiting_minutes, 10)
        self.assertEqual(config.silent_ledger_turns, 2)
        self.assertEqual(config.waiting_ms, 600_000)

    def test_a_phone_command_must_be_a_list_of_words(self) -> None:
        self.write_config('{"phone_command": ["notify", "--topic", "mistty"]}')
        self.assertEqual(
            watcher_config.load_config(self.store).phone_command,
            ("notify", "--topic", "mistty"),
        )
        self.write_config('{"phone_command": ["notify", 3]}')
        self.assertEqual(watcher_config.load_config(self.store).phone_command, ())

    def test_a_nonsense_number_falls_back_to_the_default(self) -> None:
        self.write_config('{"waiting_minutes": "ten", "silent_ledger_turns": 0}')
        config = watcher_config.load_config(self.store)
        self.assertEqual(config.waiting_minutes, 10)
        self.assertEqual(config.silent_ledger_turns, 2)

    def test_every_record_is_one_line_and_a_broken_line_is_skipped(self) -> None:
        incidents.append(self.store, {"condition": "a"})
        incidents.append(self.store, {"condition": "b"})
        log = self.store / "incidents.jsonl"
        log.write_text(log.read_text() + "{broken\n", encoding="utf-8")
        self.assertEqual(
            [record["condition"] for record in incidents.read(self.store)], ["a", "b"]
        )
        self.assertEqual(len(log.read_text().splitlines()), 3)

    def test_a_missing_log_reads_empty(self) -> None:
        self.assertEqual(incidents.read(self.store), [])


class PhoneTest(unittest.TestCase):
    def test_no_command_means_record_only(self) -> None:
        self.assertEqual(phone.text(phone.send((), "line", 1.0)), "off")

    def test_a_command_that_exits_nonzero_records_the_failure(self) -> None:
        command = (sys.executable, "-c", "raise SystemExit(3)")
        self.assertEqual(phone.text(phone.send(command, "line", 5.0)), "failed: exit 3")

    def test_a_command_that_hangs_times_out(self) -> None:
        command = (sys.executable, "-c", "import time; time.sleep(5)")
        self.assertEqual(
            phone.text(phone.send(command, "line", 0.05)), "failed: timeout"
        )

    def test_a_missing_command_fails_without_raising(self) -> None:
        command = (str(PLUGIN / "no-such-notifier"),)
        self.assertEqual(
            phone.text(phone.send(command, "line", 1.0)), "failed: FileNotFoundError"
        )

    def test_the_budget_reads_the_last_hour(self) -> None:
        stamps = [NOW - 3_700_000, NOW - 1_000, NOW]
        self.assertEqual(phone.prune(stamps, NOW), [NOW - 1_000, NOW])


if __name__ == "__main__":
    unittest.main()
