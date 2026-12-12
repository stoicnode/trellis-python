import unittest

from scheduler.queue import Scheduler


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.s = Scheduler(horizon=5)
        self.s.add_task("write", 3, priority=2)
        self.s.add_task("test", 3, priority=5)
        self.s.add_task("ship", 9)

    def test_add_task_duplicates(self):
        with self.assertRaises(ValueError):
            self.s.add_task("write", 4)
        self.assertEqual(self.s.add_task("write", 4, 1, replace=True).due, 4)

    def test_complete_and_pending(self):
        self.assertTrue(self.s.complete("test"))
        self.assertFalse(self.s.complete("test"))
        self.assertEqual(self.s.pending(), 2)

    def test_due_on_orders_by_priority(self):
        self.assertEqual(self.s.due_on(3), ["test", "write"])
        self.s.complete("test")
        self.assertEqual(self.s.due_on(3, include_done=True), ["test", "write"])

    def test_reschedule_and_upcoming(self):
        self.assertEqual(self.s.reschedule("ship", -5), 4)
        self.assertEqual(self.s.upcoming(0, limit=2), ["test", "write"])
        with self.assertRaises(KeyError):
            self.s.reschedule("missing", 1)


if __name__ == "__main__":
    unittest.main()
