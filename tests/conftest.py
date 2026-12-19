import pytest

from backend.es.client import es


@pytest.fixture(autouse=True, scope="session")
def _cleanup_test_docs():
    """Tests write proposals/trace with session_id 'pytest-*'; remove them so demo data stays clean."""
    yield
    try:
        if es().ping():
            for ds in ("logs-starwarp.proposals-default", "logs-starwarp.trace-default"):
                es().delete_by_query(index=ds, query={"prefix": {"session_id": "pytest-"}},
                                     refresh=True, ignore_unavailable=True, conflicts="proceed")
    except Exception as e:
        print(f"cleanup skipped: {e}")
