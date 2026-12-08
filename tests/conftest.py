import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="session")
def client():
    """One app with open pools for the whole run: a pool cannot open again once it is closed."""
    with TestClient(app) as c:
        yield c
