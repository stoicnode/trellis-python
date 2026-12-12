"""A priority task queue with due dates and rescheduling."""


class Task:
    def __init__(self, name, due, priority=0):
        self.name = name
        self.due = due
        self.priority = priority
        self.done = False


class Scheduler:
    def __init__(self, horizon=7):
        self.horizon = horizon
        self.tasks = []

    def add_task(self, name, due, priority=0, *, replace=False):
        for existing in self.tasks:
            if existing.name == name:
                if not replace:
                    raise ValueError("duplicate task: " + name)
                existing.due = due
                existing.priority = priority
                return existing
        task = Task(name, due, priority)
        self.tasks.append(task)
        return task

    def complete(self, name):
        for task in self.tasks:
            if task.name == name and not task.done:
                task.done = True
                return True
        return False

    def due_on(self, day, include_done=False):
        found = [t for t in self.tasks if t.due <= day and (include_done or not t.done)]
        found.sort(key=lambda t: (-t.priority, t.due, t.name))
        return [t.name for t in found]

    def reschedule(self, name, days):
        for task in self.tasks:
            if task.name == name:
                task.due += days
                return task.due
        raise KeyError(name)

    def upcoming(self, today, limit=3):
        window = [t for t in self.tasks if not t.done and today <= t.due <= today + self.horizon]
        window.sort(key=lambda t: (t.due, -t.priority, t.name))
        return [t.name for t in window][:limit]

    def pending(self):
        return len([t for t in self.tasks if not t.done])
