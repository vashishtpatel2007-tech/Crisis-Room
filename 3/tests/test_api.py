import json
import os
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import psycopg
import uvicorn

from importlib import import_module

create_app = import_module("3.round3.api").create_app

ADMIN_TOKEN = "organizer-token"
HIGH_TOKEN = "h" * 43
LOW_TOKEN = "l" * 43
SEED_TOKEN = "s" * 43


def test_database(name):
    folder = Path(os.environ["CRISIS_TEST_PG_SOCKET"])
    if (folder.parent != Path("/tmp") or not folder.name.startswith("cr-r2-pg.")
            or not (folder / "data/postmaster.pid").is_file()):
        raise RuntimeError("Expected the disposable database from run-local.sh")
    return psycopg.conninfo.make_conninfo(host=str(folder), dbname=name)


@contextmanager
def live_server(env):
    # A developer may have sourced the event environment before running tests.
    isolated = {"ROUND3_DATABASE_URL": "", "ROUND2_API_ORIGIN": "http://127.0.0.1:0", **env}
    with patch.dict(os.environ, isolated):
        app = create_app()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="on", ws="none"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started:
                if not thread.is_alive() or time.monotonic() >= deadline:
                    raise RuntimeError("HTTP test server failed to start")
                time.sleep(0.01)
            yield f"http://127.0.0.1:{port}"
        finally:
            server.should_exit = True
            thread.join(timeout=5)
            if thread.is_alive():
                raise RuntimeError("HTTP test server failed to stop")


class FinalXpApi(BaseHTTPRequestHandler):
    ended = False
    profile_status = 200
    snapshot_id = "55000000-0000-4000-8000-000000000001"
    atlas = "55000000-0000-4000-8000-000000000002"
    beacon = "55000000-0000-4000-8000-000000000003"
    teams = [{"teamId": atlas, "name": "Linked Atlas", "round2Xp": 152.75},
             {"teamId": beacon, "name": "Linked Beacon", "round2Xp": 75.25}]

    def log_message(self, *_args):
        pass

    def do_GET(self):
        role = {
            "Bearer event-organizer": {"role": "ORGANIZER", "team_id": None},
            "Bearer atlas-session": {"role": "TEAM", "team_id": self.atlas},
            "Bearer beacon-session": {"role": "TEAM", "team_id": self.beacon},
        }.get(self.headers.get("Authorization"))
        teams = self.teams
        if self.path == "/api/results":
            status, body = 200, {"teams": teams if self.ended else []}
        elif self.path == "/api/auth/profile" and role:
            status, body = (200, role) if self.profile_status == 200 else (self.profile_status, {"detail": "Shared sign-in temporarily unavailable"})
        elif self.path == "/api/admin/handoff" and role and role["role"] == "ORGANIZER":
            status, body = (200, {"snapshotId": self.snapshot_id, "teams": teams}) if self.ended else (400, {"message": "End Round 2 first"})
        else:
            status, body = 403, {"message": "Forbidden"}
        content = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


class Round3ApiTest(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.config = folder / "budget.toml"
        self.config.write_text("baseAmount = 200\nbonusPool = 800\n", encoding="utf-8")
        self.env = {
            "ROUND3_CONFIG_PATH": str(self.config),
            "ROUND3_DB_PATH": str(folder / "round3.sqlite3"),
            "ROUND3_ADMIN_TOKEN": ADMIN_TOKEN,
        }
        self.servers = self.enterContext(ExitStack())
        self.url = self.servers.enter_context(live_server(self.env))

    def request(self, method, path, payload=None, token=None, key=None):
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        if key is not None:
            headers["Idempotency-Key"] = key
        encoded = json.dumps(payload).encode() if payload is not None else None
        request = Request(self.url + path, data=encoded, headers=headers, method=method)
        try:
            response = urlopen(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            return response.status, json.load(response)

    def start_round(self, high_xp=40, low_xp=20, token=ADMIN_TOKEN, open_pitch=True):
        teams = [
            {"teamId": "high", "name": "High", "round2Xp": high_xp, "token": HIGH_TOKEN},
            {"teamId": "low", "name": "Low", "round2Xp": low_xp, "token": LOW_TOKEN},
            {"teamId": "seed", "name": "Seed", "round2Xp": 0, "token": SEED_TOKEN},
        ]
        result = self.request("POST", "/api/round/start", {"teams": teams}, token)
        if result[0] == 201 and open_pitch:
            self.assertEqual(self.pitch("low")[0], 200)
        return result

    def pitch(self, team_id, token=ADMIN_TOKEN):
        return self.request("POST", "/api/admin/pitch", {"teamId": team_id}, token)

    def bid(self, amount, token=HIGH_TOKEN, target="low", key=None, version=1):
        return self.request("POST", "/api/bids", {
            "targetTeamId": target, "amount": amount, "pitchVersion": version,
        }, token, key)

    def budget(self, token=HIGH_TOKEN):
        status, result = self.request("GET", "/api/budget", token=token)
        self.assertEqual(status, 200, result)
        return result

    def results(self):
        status, result = self.request("GET", "/api/results", token=ADMIN_TOKEN)
        self.assertEqual(status, 200, result)
        return {team["teamId"]: team["totalInvestment"] for team in result["teams"]}

    def test_organizer_config_scales_starting_budgets_by_xp(self):
        status, result = self.start_round()
        self.assertEqual(status, 201, result)
        self.assertEqual([team["startingBudget"] for team in result["teams"]], [1000, 600, 200])
        self.assertEqual(self.budget()["startingBudget"], 1000)
        self.assertEqual(self.budget(LOW_TOKEN)["startingBudget"], 600)
        self.assertEqual(self.results(), {"high": 0, "low": 0, "seed": 0})

    def test_all_zero_xp_uses_base_budget(self):
        status, result = self.start_round(high_xp=0, low_xp=0)
        self.assertEqual(status, 201, result)
        self.assertEqual([team["startingBudget"] for team in result["teams"]], [200, 200, 200])

    def test_round_events_refresh_team_and_projector_without_exposing_standings(self):
        def expect_change(stream):
            self.assertEqual(stream.readline(), b"event: round-changed\n")
            self.assertEqual(stream.readline(), b"data: {}\n")
            self.assertEqual(stream.readline(), b"\n")

        with ExitStack() as clients:
            streams = [
                clients.enter_context(urlopen(self.url + "/api/round/events", timeout=3))
                for _ in range(2)
            ]
            for stream in streams:
                self.assertEqual(stream.headers.get_content_type(), "text/event-stream")
                self.assertEqual(stream.readline(), b": connected\n")
                self.assertEqual(stream.readline(), b"\n")

            self.assertEqual(self.start_round(open_pitch=False)[0], 201)
            for stream in streams:
                expect_change(stream)

            self.assertEqual(self.pitch("low")[0], 200)
            for stream in streams:
                expect_change(stream)

            self.assertEqual(self.bid(300)[0], 201)
            for stream in streams:
                expect_change(stream)
            self.assertEqual(self.request("GET", "/api/round/state")[1]["teams"], [])
            team = self.request("GET", "/api/round/state", token=LOW_TOKEN)[1]
            self.assertEqual(team["pitch"]["totalInvestment"], 300)

            self.assertEqual(self.request("POST", "/api/admin/leaderboard", {"published": True}, ADMIN_TOKEN)[0], 200)
            for stream in streams:
                expect_change(stream)
            self.assertEqual(self.request("GET", "/api/round/state")[1]["pitch"]["totalInvestment"], 300)

    def test_bid_api_rejects_over_cap_and_accepts_exactly_30_percent_of_current_balance(self):
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(301), (422, {
            "detail": {"code": "BID_CAP_EXCEEDED", "remainingBudget": 1000, "maxBid": 300},
        }))
        self.assertEqual(self.budget()["remainingBudget"], 1000)
        self.assertEqual(self.results()["low"], 0)

        status, accepted = self.bid(300)
        self.assertEqual(status, 201, accepted)
        self.assertEqual(accepted["remainingBudget"], 700)
        self.assertEqual(self.bid(211), (422, {
            "detail": {"code": "BID_CAP_EXCEEDED", "remainingBudget": 700, "maxBid": 210},
        }))
        self.assertEqual(self.budget()["remainingBudget"], 700)
        self.assertEqual(self.results()["low"], 300)

        status, accepted = self.bid(210)
        self.assertEqual(status, 201, accepted)
        self.assertEqual(accepted["remainingBudget"], 490)
        self.assertEqual(self.results()["low"], 510)

    def test_fractional_cap_is_rounded_down_to_a_whole_credit(self):
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(1)[0], 201)
        self.assertEqual(self.bid(300), (422, {
            "detail": {"code": "BID_CAP_EXCEEDED", "remainingBudget": 999, "maxBid": 299},
        }))
        self.assertEqual(self.bid(299)[0], 201)

    def test_concurrent_bids_cannot_both_use_the_same_balance(self):
        self.assertEqual(self.start_round()[0], 201)
        ready = threading.Barrier(2)

        def send_bid():
            ready.wait(timeout=5)
            return self.bid(300)

        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = [pool.submit(send_bid) for _ in range(2)]
            responses = [future.result(timeout=5) for future in pending]

        self.assertEqual(sorted(status for status, _ in responses), [201, 422])
        rejected = next(body["detail"] for status, body in responses if status == 422)
        self.assertEqual(rejected, {"code": "BID_CAP_EXCEEDED", "remainingBudget": 700, "maxBid": 210})
        self.assertEqual(self.budget()["remainingBudget"], 700)
        self.assertEqual(self.results()["low"], 300)

    def test_retry_with_same_key_charges_once(self):
        self.assertEqual(self.start_round()[0], 201)
        original = self.bid(300, key="first-bid")
        self.assertEqual(original[0], 201)
        self.assertEqual(self.bid(300, key="first-bid"), original)
        self.assertEqual(self.bid(200, key="first-bid")[0], 409)
        self.assertEqual(self.budget()["remainingBudget"], 700)
        self.assertEqual(self.results()["low"], 300)

    def test_authentication_and_invalid_bids(self):
        self.assertEqual(self.start_round(token=HIGH_TOKEN)[0], 401)
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(30, token=None)[0], 401)
        self.assertEqual(self.bid(30, token=ADMIN_TOKEN)[0], 401)
        self.assertEqual(self.bid(30, target="unknown")[0], 409)
        for invalid in (0, -1, 1.5, True, "1"):
            self.assertEqual(self.bid(invalid)[0], 422)
        self.assertEqual(self.request("POST", "/api/bids", {
            "bidderTeamId": "high", "targetTeamId": "seed", "amount": 10, "pitchVersion": 1,
        }, LOW_TOKEN)[0], 422)
        self.assertEqual(self.budget()["remainingBudget"], 1000)
        self.assertEqual(self.results()["low"], 0)

    def test_totals_and_allocated_budgets_survive_service_reload(self):
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(300)[0], 201)
        self.assertEqual(self.bid(60, token=SEED_TOKEN)[0], 201)
        self.config.write_text("baseAmount = 900\nbonusPool = 300\n", encoding="utf-8")
        self.servers.close()
        self.url = self.servers.enter_context(live_server(self.env))
        self.assertEqual(self.results(), {"low": 360, "high": 0, "seed": 0})
        self.assertEqual(self.budget()["startingBudget"], 1000)
        self.assertEqual(self.budget()["remainingBudget"], 700)
        self.assertEqual(self.start_round()[0], 409)

    def test_pitches_are_admin_controlled_and_old_windows_do_not_reopen(self):
        self.assertEqual(self.start_round(open_pitch=False)[0], 201)
        self.assertEqual(self.bid(10)[0], 409)
        self.assertEqual(self.pitch("low", HIGH_TOKEN)[0], 401)
        self.assertEqual(self.pitch("unknown")[0], 404)
        self.assertEqual(self.pitch("low")[0], 200)
        self.assertEqual(self.bid(10, token=LOW_TOKEN)[0], 422)
        first = self.bid(10, key="first-window")
        self.assertEqual(first[0], 201)
        self.assertEqual(self.pitch("seed")[0], 200)
        self.assertEqual(self.bid(10)[0], 409)
        self.assertEqual(self.bid(10, key="first-window"), first)
        self.assertEqual(self.pitch("low")[0], 200)
        self.assertEqual(self.bid(10)[0], 409)
        self.assertEqual(self.bid(10, version=3)[0], 201)
        self.assertEqual(self.pitch(None)[0], 200)
        self.assertEqual(self.bid(10, version=3)[0], 409)
        self.assertEqual(self.results()["low"], 20)

    def test_leaderboard_stays_private_until_an_admin_publishes(self):
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(75)[0], 201)
        self.assertEqual(self.request("GET", "/api/results"), (200, {"teams": []}))
        _, public = self.request("GET", "/api/round/state")
        self.assertTrue(public["started"])
        self.assertIsNone(public["pitch"])
        self.assertEqual(public["teams"], [])
        _, team = self.request("GET", "/api/round/state", token=HIGH_TOKEN)
        self.assertEqual(team["pitch"], {"teamId": "low", "name": "Low", "totalInvestment": 75, "version": 1})
        self.assertEqual(team["teams"], [])
        self.assertEqual(self.request("POST", "/api/admin/leaderboard", {"published": True}, HIGH_TOKEN)[0], 401)
        self.assertEqual(self.request("POST", "/api/admin/leaderboard", {"published": True}, ADMIN_TOKEN)[0], 200)
        self.assertEqual(self.request("GET", "/api/results")[1]["teams"][0]["totalInvestment"], 75)
        self.assertEqual(self.request("POST", "/api/admin/leaderboard", {"published": False}, ADMIN_TOKEN)[0], 200)
        self.assertEqual(self.request("GET", "/api/results"), (200, {"teams": []}))

    def test_void_refunds_an_accepted_bid_once_and_preserves_its_history(self):
        self.assertEqual(self.start_round()[0], 201)
        _, bid = self.bid(75, key="void-me")
        path = f"/api/admin/bids/{bid['bidId']}/void"
        self.assertEqual(self.request("GET", "/api/admin/bids", token=HIGH_TOKEN)[0], 401)
        self.assertEqual(self.request("POST", path, token=HIGH_TOKEN)[0], 401)
        self.assertEqual(self.request("POST", path, token=ADMIN_TOKEN)[0], 200)
        self.assertEqual(self.request("POST", path, token=ADMIN_TOKEN)[0], 200)
        wallet = self.budget()
        self.assertEqual(wallet["remainingBudget"], 1000)
        self.assertTrue(wallet["bids"][0]["voided"])
        self.assertEqual(self.results()["low"], 0)
        self.assertEqual(self.bid(75, key="void-me")[0], 409)

    def test_equity_conversion_applies_to_twenty_percent_and_rounds_at_the_end(self):
        self.config.write_text("coinsPerXp = 3\n", encoding="utf-8")
        self.servers.close()
        self.url = self.servers.enter_context(live_server(self.env))
        status, result = self.start_round(high_xp=500, low_xp=23)
        self.assertEqual(status, 201, result)
        self.assertEqual([team["startingBudget"] for team in result["teams"]], [300, 13, 0])

    def test_existing_roster_and_bids_survive_the_pitch_schema_upgrade(self):
        self.assertEqual(self.start_round()[0], 201)
        self.assertEqual(self.bid(75)[0], 201)
        self.servers.close()
        with closing(sqlite3.connect(self.env["ROUND3_DB_PATH"])) as db:
            db.executescript("""
                DROP TABLE voided_bids;
                DROP TABLE round_state;
                ALTER TABLE bids DROP COLUMN pitch_version;
            """)
        self.url = self.servers.enter_context(live_server(self.env))
        self.assertEqual(self.budget()["remainingBudget"], 925)
        self.assertEqual(self.results()["low"], 75)
        self.assertEqual(self.request("GET", "/api/results"), (200, {"teams": []}))
        self.assertEqual(self.pitch("low")[0], 200)
        self.assertEqual(self.bid(25)[0], 201)
        self.assertEqual(self.results()["low"], 100)


    def test_round_closure_freezes_bids_but_allows_publication(self):
        self.assertEqual(self.start_round()[0], 201)
        _, bid = self.bid(100)
        self.assertEqual(self.request("POST", "/api/admin/close", {}, HIGH_TOKEN)[0], 401)
        closed = self.request("POST", "/api/admin/close", {}, ADMIN_TOKEN)
        self.assertEqual(closed[0], 200)
        self.assertEqual(self.request("POST", "/api/admin/close", {}, ADMIN_TOKEN), closed)
        status, state = self.request("GET", "/api/round/state")
        self.assertEqual(status, 200)
        self.assertTrue(state["closed"])
        self.assertIsNone(state["pitch"])
        self.assertEqual(self.budget()["maxBid"], 0)
        self.assertEqual(self.pitch("seed")[0], 409)
        self.assertEqual(self.bid(10)[0], 409)
        self.assertEqual(self.request("POST", f"/api/admin/bids/{bid['bidId']}/void", {}, ADMIN_TOKEN)[0], 409)
        self.assertEqual(self.request("GET", "/api/results")[1]["teams"], [])
        self.assertEqual(self.request("POST", "/api/admin/leaderboard", {"published": True}, ADMIN_TOKEN)[0], 200)
        self.assertEqual(self.request("GET", "/api/results")[1]["teams"][0]["totalInvestment"], 100)

    def test_organizer_edits_conversion_once_before_budget_freeze(self):
        endpoint = "/api/admin/budget-settings"
        self.assertEqual(self.request("POST", endpoint, {"coinsPerXp": 3}, HIGH_TOKEN)[0], 401)
        self.assertEqual(self.request("POST", endpoint, {"coinsPerXp": 0}, ADMIN_TOKEN)[0], 422)
        self.assertEqual(self.request("POST", endpoint, {"coinsPerXp": 3}, ADMIN_TOKEN)[0], 200)
        self.assertEqual(self.request("GET", "/api/round/state", token=ADMIN_TOKEN)[1]["coinsPerXp"], 3)
        status, result = self.start_round(high_xp=500, low_xp=250)
        self.assertEqual(status, 201)
        self.assertEqual([team["startingBudget"] for team in result["teams"]], [300, 150, 0])
        self.assertEqual(self.request("POST", endpoint, {"coinsPerXp": 5}, ADMIN_TOKEN)[0], 409)

    def test_scaled_settings_persist_and_lock(self):
        path = "/api/admin/budget-settings"
        rule = {"baseAmount": 125, "bonusPool": 750}
        self.assertEqual(self.request("POST", path, rule, HIGH_TOKEN)[0], 401)
        self.assertEqual(self.request("POST", path, {**rule, "bonusPool": 0}, ADMIN_TOKEN)[0], 422)
        self.assertEqual(self.request("POST", path, rule, ADMIN_TOKEN), (200, rule))
        self.servers.close()
        self.url = self.servers.enter_context(live_server(self.env))
        self.assertEqual(self.request("GET", "/api/round/state", token=ADMIN_TOKEN)[1]["bonusPool"], 750)
        self.start_round()
        self.assertEqual([self.budget(t)["startingBudget"] for t in (HIGH_TOKEN, LOW_TOKEN, SEED_TOKEN)], [875, 500, 125])
        self.assertEqual(self.request("POST", path, rule, ADMIN_TOKEN)[0], 409)

    def test_linked_workflow(self):
        # Reopen with the real equity conversion and a deterministic upstream API.
        self.servers.close()
        self.config.write_text("coinsPerXp = 2\n", encoding="utf-8")
        database_url = None
        if os.environ.get("CRISIS_TEST_PG_SOCKET"):
            database_url = test_database("round3_rehearsal")
            self.env["ROUND3_DATABASE_URL"] = psycopg.conninfo.make_conninfo(database_url, options="-c role=crisis_round3_runtime")
            with psycopg.connect(database_url) as db:
                db.execute("INSERT INTO public.rounds(id) VALUES (%s)", (FinalXpApi.snapshot_id,))
                for team in FinalXpApi.teams:
                    db.execute("INSERT INTO public.teams(id,name) VALUES (%s,%s)", (team["teamId"], team["name"]))
                    db.execute("INSERT INTO public.team_xp(team_id,total_xp) VALUES (%s,%s)",
                               (team["teamId"], team["round2Xp"]))
                db.execute("UPDATE public.rounds SET status='ENDED',ends_at=now() WHERE id=%s", (FinalXpApi.snapshot_id,))
        upstream = ThreadingHTTPServer(("127.0.0.1", 0), FinalXpApi)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        self.servers.callback(upstream.server_close)
        self.servers.callback(thread.join, 5)
        self.servers.callback(upstream.shutdown)
        self.env["ROUND2_API_ORIGIN"] = f"http://127.0.0.1:{upstream.server_port}"
        self.url = self.servers.enter_context(live_server(self.env))
        self.assertEqual(self.request("GET", "/api/round2/results")[1]["teams"], [])
        self.assertEqual(self.request("POST", "/api/round/start-from-round2", {}, "atlas-session")[0], 403)
        self.assertEqual(self.request("POST", "/api/round/start", {"teams": [
            {**team, "token": HIGH_TOKEN if team["teamId"] == FinalXpApi.atlas else LOW_TOKEN}
            for team in FinalXpApi.teams
        ]}, "r2.event-organizer")[0], 403)
        self.assertEqual(self.request("POST", "/api/round/start-from-round2", {}, "event-organizer")[0], 400)
        if database_url:
            deadline = time.monotonic() + 6
            while not self.request("GET", "/api/round/state")[1]["started"]:
                self.assertLess(time.monotonic(), deadline, "Server did not complete the scheduled handoff")
                time.sleep(.1)
            with psycopg.connect(database_url) as db:
                self.assertTrue(db.execute("SELECT round3_initialized_at IS NOT NULL FROM public.round2_xp_snapshots WHERE round_id=%s",
                                           (FinalXpApi.snapshot_id,)).fetchone()[0])
                with db.transaction():
                    db.execute("SET LOCAL ROLE anon")
                    self.assertTrue(db.execute("SELECT (public.event_progress()->>'roundThreeReady')::boolean").fetchone()[0])
        FinalXpApi.ended = True
        self.addCleanup(setattr, FinalXpApi, "ended", False)
        status, result = self.request("POST", "/api/round/start-from-round2", {}, "event-organizer")
        self.assertEqual(status, 201, result)
        self.assertEqual([team["startingBudget"] for team in result["teams"]], [61, 30])
        self.assertNotIn("organizerToken", result)
        self.assertEqual(result["snapshotId"], FinalXpApi.snapshot_id)
        status, linked = self.request("POST", "/api/round/team-from-round2", {}, "atlas-session")
        self.assertEqual(status, 200)
        self.assertEqual(self.budget(linked["teamToken"])["round2Xp"], 152.75)
        FinalXpApi.profile_status = 503
        self.addCleanup(setattr, FinalXpApi, "profile_status", 200)
        self.assertEqual(self.pitch(FinalXpApi.beacon, token="r2.event-organizer"),
                         (503, {"detail": "Shared sign-in temporarily unavailable"}))
        self.assertIsNone(self.request("GET", "/api/round/state")[1]["pitch"])
        FinalXpApi.profile_status = 200
        self.assertEqual(self.pitch(FinalXpApi.beacon, token="r2.atlas-session")[0], 401)
        self.assertEqual(self.pitch(FinalXpApi.beacon, token="r2.event-organizer")[0], 200)
        self.assertEqual(self.bid(19, token=linked["teamToken"], target=FinalXpApi.beacon)[0], 422)
        self.assertEqual(self.bid(18, token=linked["teamToken"], target=FinalXpApi.beacon)[0], 201)
        status, retry = self.request("POST", "/api/round/start-from-round2", {}, "event-organizer")
        self.assertEqual(status, 201)
        self.assertEqual(retry["teams"][0]["startingBudget"], 61)
        self.assertEqual(retry["teams"][0]["remainingBudget"], 43)
        original = FinalXpApi.snapshot_id
        try:
            FinalXpApi.snapshot_id = "55000000-0000-4000-8000-000000000004"
            self.assertEqual(self.request("POST", "/api/round/start-from-round2", {}, "event-organizer")[0], 409)
        finally:
            FinalXpApi.snapshot_id = original
        self.assertEqual(self.budget(linked["teamToken"])["remainingBudget"], 43)
        barrier = threading.Barrier(2)

        def simultaneous_bid():
            barrier.wait(timeout=5)
            return self.bid(12, token=linked["teamToken"], target=FinalXpApi.beacon)[0]

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(simultaneous_bid) for _ in range(2)]
            self.assertEqual(sorted(future.result(timeout=7) for future in futures), [201, 422])
        self.assertEqual(self.budget(linked["teamToken"])["remainingBudget"], 31)
        closed = self.request("POST", "/api/admin/close", {}, "r2.event-organizer")
        self.assertEqual(closed[0], 200)
        self.assertEqual(self.request("POST", "/api/admin/close", {}, "r2.event-organizer"), closed)
        self.assertEqual(self.bid(1, token=linked["teamToken"], target=FinalXpApi.beacon)[0], 409)
        if database_url:
            with psycopg.connect(database_url) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM crisis_round3.teams WHERE xp_snapshot_id=%s",
                                            (FinalXpApi.snapshot_id,)).fetchone()[0], 2)
                self.assertTrue(db.execute("SELECT round3_initialized_at IS NOT NULL FROM public.round2_xp_snapshots WHERE round_id=%s",
                                           (FinalXpApi.snapshot_id,)).fetchone()[0])
                with self.assertRaises(psycopg.errors.ForeignKeyViolation), db.transaction():
                    db.execute("UPDATE crisis_round3.teams SET round2_xp=0 WHERE id=%s", (FinalXpApi.atlas,))



@unittest.skipUnless(os.environ.get("ROUND3_PIPELINE_TEST"), "Run from the PostgreSQL integration script")
class Round3PipelineTest(unittest.TestCase):
    def test_pipeline_snapshot_allocates_wallets_without_a_browser_or_round2_api(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        config = folder / "budget.toml"
        config.write_text("coinsPerXp = 2\n", encoding="utf-8")
        env = {
            "ROUND3_CONFIG_PATH": str(config),
            "ROUND2_API_ORIGIN": "http://127.0.0.1:0",
            "ROUND3_ADMIN_TOKEN": ADMIN_TOKEN,
        }
        database_url = test_database("postgres")
        env["ROUND3_DATABASE_URL"] = psycopg.conninfo.make_conninfo(database_url, options="-c role=crisis_round3_runtime")

        def get(url, path):
            with urlopen(url + path, timeout=5) as response:
                return json.load(response)

        with psycopg.connect(database_url) as db:
            snapshot_id, requested_at, initialized_at = db.execute("""
                SELECT round_id::text, round3_requested_at, round3_initialized_at
                FROM public.round2_xp_snapshots
            """).fetchone()
            self.assertIsNotNone(requested_at)
            self.assertIsNone(initialized_at)
            self.assertEqual(db.execute("SELECT count(*) FROM crisis_round3.teams").fetchone()[0], 0)
            db.execute("UPDATE crisis_round3.round_state SET budget_rule = %s WHERE id = 1",
                       (json.dumps({"baseAmount": 200, "bonusPool": 800}),))

        with live_server(env) as url:
            deadline = time.monotonic() + 6
            while not get(url, "/api/round/state")["started"]:
                self.assertLess(time.monotonic(), deadline, "Server did not allocate the database snapshot")
                time.sleep(.1)

            with psycopg.connect(database_url) as db:
                wallets = db.execute("""
                    SELECT wallets.name, wallets.round2_xp, wallets.starting_budget,
                           wallets.remaining_budget, wallets.xp_snapshot_id
                    FROM crisis_round3.teams AS wallets
                    JOIN public.teams AS roster ON wallets.id = roster.id::text
                    ORDER BY wallets.name
                """).fetchall()
                self.assertEqual(wallets, [
                    ("Atlas", Decimal("8.33"), 1000, 1000, snapshot_id),
                    ("Beacon", Decimal("0"), 200, 200, snapshot_id),
                ])
                db.execute("SET LOCAL ROLE anon")
                self.assertTrue(db.execute(
                    "SELECT (public.event_progress()->>'roundThreeReady')::boolean"
                ).fetchone()[0])

        with live_server(env) as url:
            self.assertTrue(get(url, "/api/round/state")["started"])
            self.assertEqual(get(url, "/api/results")["teams"], [])
            with psycopg.connect(database_url) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM crisis_round3.teams").fetchone()[0], 2)


if __name__ == "__main__":
    unittest.main()
