import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="session")
def client():
    """One app start for all tests: the database pools cannot open again after they close."""
    with TestClient(app) as c:
        yield c
