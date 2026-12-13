from orgbrain.config import Settings


def test_defaults_point_at_local_services():
    s = Settings()
    assert s.qdrant_url == "http://127.0.0.1:6333" and s.models_url == "http://127.0.0.1:8766"
    assert s.database_url.startswith("postgresql+asyncpg://")


def test_env_overrides(monkeypatch):
    monkeypatch.setenv("ORGBRAIN_QDRANT_URL", "http://q:1")
    monkeypatch.setenv("ORGBRAIN_DATABASE_URL", "sqlite+aiosqlite://")
    s = Settings.from_env()
    assert s.qdrant_url == "http://q:1" and s.database_url == "sqlite+aiosqlite://"
    assert s.models_url == Settings().models_url


def test_slack_settings(monkeypatch):
    monkeypatch.setenv("ORGBRAIN_SLACK_USERS", '{"U1": "monica.patel"}')
    monkeypatch.setenv("ORGBRAIN_PROACTIVE_PER_HOUR", "5")
    s = Settings.from_env()
    assert s.slack_user_map() == {"U1": "monica.patel"} and s.proactive_per_hour == "5"
    assert Settings().slack_user_map() == {} and Settings().api_url == "http://127.0.0.1:8000"


def test_redis_read_timeout_outlasts_every_blocking_read():
    from orgbrain.config import REDIS_SOCKET_TIMEOUT, redis_client
    from orgbrain.runs import EVENT_BLOCK_MS

    client = redis_client("redis://localhost:6379/0")
    assert client.connection_pool.connection_kwargs["socket_timeout"] == REDIS_SOCKET_TIMEOUT
    assert EVENT_BLOCK_MS / 1000 < REDIS_SOCKET_TIMEOUT
