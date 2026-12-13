from collections import defaultdict
from typing import Dict, Iterable, List


class UnknownDependency(Exception):
    pass


class DependencyCycle(Exception):
    def __init__(self, cycle: List[str]):
        super().__init__(" -> ".join(cycle))
        self.cycle = cycle


def _validate(graph: Dict[str, Iterable[str]]) -> None:
    for task, needs in graph.items():
        for need in needs:
            if need not in graph:
                raise UnknownDependency(f"{task} depends on undefined task {need}")


def _find_cycle(graph, start, path, on_path, done):
    path.append(start)
    on_path.add(start)
    for need in graph[start]:
        if need in on_path:
            raise DependencyCycle(path[path.index(need):] + [need])
        if need not in done:
            _find_cycle(graph, need, path, on_path, done)
    on_path.discard(start)
    path.pop()
    done.add(start)


def build_order(graph: Dict[str, Iterable[str]]) -> List[str]:
    _validate(graph)
    done: set = set()
    for task in sorted(graph):
        if task not in done:
            _find_cycle(graph, task, [], set(), done)
    indegree = {task: len(list(needs)) for task, needs in graph.items()}
    users = defaultdict(list)
    for task, needs in graph.items():
        for need in needs:
            users[need].append(task)
    ready = sorted(task for task, count in indegree.items() if count == 0)
    order = []
    while ready:
        task = ready.pop(0)
        order.append(task)
        for user in sorted(users[task]):
            indegree[user] -= 1
            if indegree[user] == 0:
                ready.append(user)
    return order


def prerequisites(graph: Dict[str, Iterable[str]], task: str) -> List[str]:
    if task not in graph:
        raise UnknownDependency(f"no task named {task}")
    order = build_order(graph)
    needed, stack = set(), list(graph[task])
    while stack:
        need = stack.pop()
        if need not in needed:
            needed.add(need)
            stack.extend(graph[need])
    return [item for item in order if item in needed]
