import sqlite3

from fastapi.testclient import TestClient

from mina_wandb.commands.server import create_app


def test_business_api_prefix_keeps_project_pages_reachable(tmp_path):
    dist = tmp_path / "web"
    dist.mkdir()
    (dist / "index.html").write_text('<div id="root"></div>')
    with TestClient(create_app(tmp_path / "api.sqlite3", dist=dist)) as server:
        assert server.get("/healthz").json() == {"status": "ok"}
        assert server.get("/mina/api/v1/projects").json() == {"items": [], "next_cursor": None}
        for path in ("/api/v1/projects", "/mina/api/v1", "/mina/api/v1/unknown"):
            response = server.get(path, headers={"Accept": "text/html"})
            assert response.status_code == 404
            assert "detail" in response.json()
            assert server.head(path).status_code == 404
        assert server.post("/api/v1/projects", json={"project": "old"}).status_code == 404
        for path in ("/mina/api", "/mina/v1", "/mina/v1/runs/example"):
            response = server.get(path, headers={"Accept": "text/html"})
            assert response.status_code == 200
            assert response.text == '<div id="root"></div>'


def test_projects_backfill_and_isolate_run_namespaces(tmp_path):
    path = tmp_path / "history.sqlite3"
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE runs (
                id TEXT PRIMARY KEY, entity TEXT NOT NULL, project TEXT NOT NULL,
                name TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT DEFAULT 'registered',
                summary TEXT DEFAULT '{}'
            );
            INSERT INTO runs(id,entity,project,name,created_at) VALUES
                ('first','mina','speech','First','2026-10-01T00:00:00Z'),
                ('second','research','speech','Second','2026-10-02T00:00:00Z');
        """)

    def client():
        return TestClient(create_app(path, "s" * 32, "a" * 32, dist=None))

    with client() as server:
        page = server.get("/mina/api/v1/projects", params={"limit": 1}).json()
        assert page["items"][0]["run_count"] == 1
        assert page["next_cursor"] == "mina/speech"
        assert server.get("/mina/api/v1/projects/summary").json() == {
            "project_count": 2, "run_count": 2,
            "recent_project": {"entity": "research", "project": "speech",
                               "name": "speech", "last_run_at": "2026-10-02T00:00:00Z"},
            "recent_run": {"id": "second", "entity": "research", "project": "speech", "name": "Second"},
        }
        assert server.get("/mina/api/v1/projects", params={"cursor": page["next_cursor"]}).json()["items"][0]["entity"] == "research"
        assert server.get("/mina/api/v1/projects/mina/speech").json()["created_at"] == "2026-10-01T00:00:00Z"
        query = {"entity": "research", "project": "speech"}
        assert [item["id"] for item in server.get("/mina/api/v1/runs", params=query).json()["items"]] == ["second"]
        assert len(server.get("/mina/api/v1/runs", params={"project": "speech"}).json()["items"]) == 2

        new = {"project": "empty"}
        response = server.post("/mina/api/v1/projects", json=new)
        assert response.status_code == 201
        assert response.json()["name"] == "empty"
        assert response.json()["run_count"] == 0
        assert server.post("/mina/api/v1/projects", json=new).status_code == 409
        with sqlite3.connect(path) as db:
            db.execute("UPDATE projects SET name='语音' WHERE entity='mina' AND project='speech'")
        assert server.get("/mina/api/v1/projects/mina/speech").json()["name"] == "speech"
        assert server.get("/mina/api/v1/projects", params={"search": "语音"}).json()["items"] == []
        assert server.put("/mina/api/v1/projects/mina/speech", json={"description": "基准实验"}).status_code == 200
        assert server.put("/mina/api/v1/projects/mina/speech", json={"name": "different"}).status_code == 422
        assert server.post("/mina/api/v1/projects", json={"project": "中文"}).status_code == 422
        assert server.post("/mina/api/v1/projects", json={"project": "alias", "name": "other"}).status_code == 422
        assert server.put("/mina/api/v1/projects/mina/missing", json={"name": "missing"}).status_code == 404
        register = server.post("/mina/api/v1/runs", headers={"Authorization": "Bearer " + "a" * 32},
                               json={"id": "third", "project": "new"})
        assert register.status_code == 200
        assert server.get("/mina/api/v1/projects/mina/new").json()["run_count"] == 1
        another = server.post("/mina/api/v1/runs", headers={"Authorization": "Bearer " + "a" * 32},
                              json={"id": "fourth", "project": "new"})
        assert another.status_code == 200
        assert server.get("/mina/api/v1/projects/mina/new").json()["run_count"] == 2
        runs = server.get("/mina/api/v1/runs", params={"entity": "mina", "project": "new"}).json()
        assert {row["id"] for row in runs["items"]} == {"third", "fourth"}

    with client() as restarted:
        assert restarted.get("/mina/api/v1/projects/mina/speech").json()["name"] == "speech"
        assert restarted.get("/mina/api/v1/projects/mina/speech").json()["description"] == "基准实验"
        with sqlite3.connect(path) as db:
            assert db.execute("SELECT name FROM projects WHERE entity='mina' AND project='speech'").fetchone() == ("语音",)
        assert restarted.get("/mina/api/v1/projects/mina/empty").json()["last_run_at"] is None
        assert restarted.get("/mina/api/v1/runs/first").json()["project"] == "speech"


def test_delete_projects_is_atomic_and_removes_run_data(tmp_path):
    path = tmp_path / "delete.sqlite3"
    def client():
        return TestClient(create_app(path, "s" * 32, "a" * 32, dist=None))

    with client() as server:
        headers = {"Authorization": "Bearer " + "a" * 32}
        assert server.get("/mina/api/v1/projects/summary").json() == {
            "project_count": 0, "run_count": 0, "recent_project": None, "recent_run": None,
        }
        for run_id, entity in [("first", "mina"), ("second", "research")]:
            assert server.post("/mina/api/v1/runs", headers=headers, json={"id": run_id, "entity": entity, "project": "speech"}).status_code == 200
        with sqlite3.connect(path) as db:
            db.execute("INSERT INTO history VALUES ('first', 0, '{}')")
            db.execute("INSERT INTO points VALUES ('first', 'loss', 0, 0, NULL, 1.0)")
        request = {"projects": [{"entity": "mina", "project": "speech"}, {"entity": "mina", "project": "missing"}]}
        assert server.post("/mina/api/v1/projects/delete", json=request).status_code == 409
        assert server.get("/mina/api/v1/runs/first").status_code == 200
        request["projects"][1] = {"entity": "research", "project": "speech"}
        assert server.post("/mina/api/v1/projects/delete", json=request).status_code == 204
        assert server.get("/mina/api/v1/runs/first").status_code == 404
        assert server.get("/mina/api/v1/runs/second").status_code == 404
        assert server.delete("/mina/api/v1/projects/mina/speech").status_code == 404
        with sqlite3.connect(path) as db:
            assert db.execute("SELECT count(*) FROM history").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM points").fetchone()[0] == 0
        assert server.post("/mina/api/v1/projects", json={"project": "empty", "name": "empty"}).status_code == 201
        assert server.get("/mina/api/v1/projects/summary").json() == {
            "project_count": 1, "run_count": 0, "recent_project": None, "recent_run": None,
        }
        assert server.delete("/mina/api/v1/projects/mina/empty").status_code == 204

    with client() as restarted:
        assert restarted.get("/mina/api/v1/projects").json()["items"] == []


def test_project_sort_orders_the_whole_catalog_before_paging(tmp_path):
    path = tmp_path / "sort.sqlite3"
    with TestClient(create_app(path, "s" * 32, "a" * 32, dist=None)) as server:
        with sqlite3.connect(path) as db:
            rows = [("alpha", 1, "2026-12-02T10:00:00+00:00"),
                    ("beta", 3, "2026-12-02T11:00:00.000001Z"),
                    ("charlie", 3, "2026-12-02T13:00:00.000001+02:00"),
                    ("delta", 0, None), ("echo", 0, None),
                    ("zulu", 2, "2026-12-02T11:00:00.000002Z")]
            for project, count, timestamp in rows:
                db.execute("INSERT INTO projects(entity,project,name,created_at) VALUES ('mina',?,?,?)",
                           (project, project, "2026-12-01T00:00:00Z"))
                db.executemany("INSERT INTO runs(id,entity,project,name,created_at) VALUES (?,'mina',?,?,?)",
                               [(f"{project}-{i}", project, project, timestamp) for i in range(count)])

        def walk(**query):
            found = []
            while True:
                response = server.get("/mina/api/v1/projects", params={"limit": 1, **query})
                assert response.status_code == 200
                page = response.json()
                found.extend(item["project"] for item in page["items"])
                assert len(found) <= len(rows)
                if page["next_cursor"] is None:
                    return found
                query["cursor"] = page["next_cursor"]

        assert walk(sort="last_run_at", direction="desc") == ["zulu", "beta", "charlie", "alpha", "delta", "echo"]
        assert walk(sort="last_run_at", direction="asc") == ["alpha", "beta", "charlie", "zulu", "delta", "echo"]
        assert walk(sort="run_count", direction="desc") == ["beta", "charlie", "zulu", "alpha", "delta", "echo"]
        assert walk(sort="run_count", direction="asc") == ["delta", "echo", "alpha", "zulu", "beta", "charlie"]
        assert walk(sort="name", direction="desc", search="ta") == ["delta", "beta"]
        assert walk() == walk(sort="name", direction="asc")
        first = server.get("/mina/api/v1/projects", params={"sort": "last_run_at", "direction": "desc", "limit": 1}).json()
        cursor = first["next_cursor"]
        assert server.get("/mina/api/v1/projects", params={"sort": "run_count", "cursor": cursor}).status_code == 422
        assert server.get("/mina/api/v1/projects", params={"sort": "last_run_at", "direction": "asc", "cursor": cursor}).status_code == 422
        assert server.get("/mina/api/v1/projects", params={"sort": "last_run_at", "cursor": "invalid"}).status_code == 422
