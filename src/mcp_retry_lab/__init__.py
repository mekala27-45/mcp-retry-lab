"""Run a controlled retry against a disposable test fixture."""

from collections.abc import Callable
from dataclasses import dataclass

__version__ = "0.1.0"


@dataclass(frozen=True)
class Report:
    first_id: str
    retry_id: str
    first_writes: int
    total_writes: int

    @property
    def passed(self) -> bool:
        return (
            self.first_writes == self.total_writes == 1
            and self.first_id == self.retry_id
        )


def check_retry(
    invoke: Callable[[str, str], str],
    count_writes: Callable[[], int],
    *,
    key: str,
    slot: str,
) -> Report:
    """Invoke twice with the same intent. Scope the counter to fresh, isolated state.

    The fixture must make committed effects visible synchronously. Exceptions
    propagate. IDs from the first reply are evidence for the test only and
    are never supplied to the second call.
    """

    def count() -> int:
        value = count_writes()
        if type(value) is not int or value < 0:
            raise ValueError("Expected a nonnegative integer count")
        return value

    def request() -> str:
        value = invoke(key, slot)
        if not isinstance(value, str) or not value.strip():
            raise ValueError("Expected a nonempty booking ID")
        return value

    if not all(isinstance(x, str) and x.strip() for x in (key, slot)):
        raise ValueError("Use a nonblank key and slot")
    if count() != 0:
        raise ValueError("Use a fresh key and a counter scoped to the test")
    first = request()
    committed = count()
    replay = request()
    return Report(first, replay, committed, count())
