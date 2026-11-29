from typing import Any

from kombu.exceptions import OperationalError

from app import jobs


def test_enqueue_reports_success_when_task_is_published(monkeypatch: Any) -> None:
    calls = []

    def publish(name: str, **kwargs: Any) -> None:
        calls.append((name, kwargs))

    monkeypatch.setattr(jobs.celery_app, "send_task", publish)

    assert jobs.enqueue("document-1") is True
    assert calls == [("pipeline.process_document", {"args": ["document-1"], "retry": False})]


def test_enqueue_returns_false_on_broker_failure(monkeypatch: Any) -> None:
    def fail_publish(_name: str, **_kwargs: Any) -> None:
        raise OperationalError("Redis unavailable")

    monkeypatch.setattr(jobs.celery_app, "send_task", fail_publish)

    assert jobs.enqueue("document-1") is False
