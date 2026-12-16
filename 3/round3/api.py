from __future__ import annotations

import asyncio
import hashlib
import logging
import hmac
import json
import re
import os
import sqlite3
import tomllib
from contextlib import asynccontextmanager, closing, contextmanager, suppress
from decimal import Decimal
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request as UpstreamRequest, urlopen
from uuid import UUID
from typing import Annotated, Iterator

import psycopg
from psycopg.rows import dict_row

from websockets.asyncio.client import connect as open_socket
from websockets.exceptions import WebSocketException
from fastapi import WebSocket, WebSocketDisconnect, Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, JSONResponse, Response, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from pydantic.alias_generators import to_camel
from starlette.concurrency import run_in_threadpool

ROOT = Path(__file__).resolve().parents[1]
LOGGER = logging.getLogger(__name__)
MAX_CREDITS = 1_000_000_000_000
MAX_BID_PERCENT = 30
XP_CARRYOVER_PERCENT = 20
ROUND2_PATHS = re.compile(
    r"(?:health|results|event/progress|auth/(?:session|profile|refresh)|team/(?:state|answers)|hunt/(?:overview|setup|current|submit|admin|resource/[0-9]{1,3})"
    r"|admin/(?:overview|handoff|questions|settings|domains|domain-board|teams|team-accounts|registration|publication|round/(?:start|pause|resume|end)"
    r"|(?:push|retry)/[a-fA-F0-9-]{36}))"
)


def round2_request(origin: str, path: str, method: str = "GET", authorization: str | None = None,
                   body: bytes | None = None, content_type: str = "application/json"):
    headers = {"Content-Type": content_type}
    if authorization:
        headers["Authorization"] = authorization
    request = UpstreamRequest(origin + path, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=35) as result:
            return result.status, result.read(), result.headers.get("Content-Type", "application/json")
    except HTTPError as error:
        with error:
            return error.code, error.read(), error.headers.get("Content-Type", "application/json")
    except (URLError, TimeoutError):
        raise HTTPException(503, "Round 2 API is unavailable")


TeamId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
TeamToken = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{32,128}$")]
BearerToken = Annotated[
    HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    round2_xp INTEGER NOT NULL CHECK (round2_xp >= 0),
    xp_snapshot_id TEXT,
    token_hash BLOB NOT NULL UNIQUE,
    starting_budget INTEGER NOT NULL CHECK (starting_budget >= 0),
    remaining_budget INTEGER NOT NULL CHECK (
        remaining_budget >= 0 AND remaining_budget <= starting_budget
    )
);
CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY,
    bidder_id TEXT NOT NULL REFERENCES teams (id),
    target_id TEXT NOT NULL REFERENCES teams (id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    remaining_budget INTEGER NOT NULL,
    request_key TEXT,
    pitch_version INTEGER NOT NULL DEFAULT 0,
    UNIQUE (bidder_id, request_key)
);
CREATE INDEX IF NOT EXISTS bids_by_target ON bids (target_id);
CREATE TABLE IF NOT EXISTS round_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pitch_team_id TEXT REFERENCES teams (id),
    pitch_version INTEGER NOT NULL DEFAULT 0,
    leaderboard_published INTEGER NOT NULL DEFAULT 0,
    xp_snapshot_id TEXT,
    budget_rule TEXT,
    closed_at TEXT,
    configured_coins_per_xp INTEGER
);
INSERT OR IGNORE INTO round_state (id) VALUES (1);
CREATE TABLE IF NOT EXISTS voided_bids (
    bid_id INTEGER PRIMARY KEY REFERENCES bids (id)
);
"""


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel)


class BudgetConfig(Payload):
    base_amount: Annotated[int, Field(strict=True, ge=0, le=MAX_CREDITS)]
    bonus_pool: Annotated[int, Field(strict=True, gt=0, le=MAX_CREDITS)]


class EquityConfig(Payload):
    coins_per_xp: Annotated[int, Field(strict=True, gt=0, le=MAX_CREDITS)]


class TeamInput(Payload):
    team_id: TeamId
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    round2_xp: Annotated[Decimal, Field(ge=0, le=2**53 - 1, decimal_places=2)]
    token: TeamToken


class StartRound(Payload):
    teams: Annotated[list[TeamInput], Field(min_length=1)]


class BidInput(Payload):
    target_team_id: TeamId
    amount: Annotated[int, Field(strict=True, gt=0, le=2 * MAX_CREDITS)]
    pitch_version: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]


class PitchInput(Payload):
    team_id: TeamId | None


class CoinRateInput(Payload):
    coins_per_xp: Annotated[int, Field(strict=True, gt=0, le=MAX_CREDITS)]


class PublicationInput(Payload):
    published: Annotated[bool, Field(strict=True)]


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def unauthorized() -> HTTPException:
    return HTTPException(401, "Valid bearer token required", headers={"WWW-Authenticate": "Bearer"})


def team_for_token(db: Round3Connection, token: HTTPAuthorizationCredentials | None) -> sqlite3.Row:
    if token is None:
        raise unauthorized()
    team = db.execute("SELECT * FROM teams WHERE token_hash = ?", (token_hash(token.credentials),)).fetchone()
    if team is None:
        raise unauthorized()
    return team


@contextmanager
def database(path: Path) -> Iterator[sqlite3.Connection]:
    with closing(sqlite3.connect(path, timeout=10, isolation_level=None)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        yield db


class Round3Connection:
    def __init__(self, connection: sqlite3.Connection | psycopg.Connection, postgres: bool):
        self.connection = connection
        self.postgres = postgres

    def execute(self, statement: str, params: tuple = ()):
        if self.postgres:
            statement = statement.replace("?", "%s")
        return self.connection.execute(statement, params)

    def executemany(self, statement: str, params: list):
        cursor = self.connection.cursor()
        try:
            cursor.executemany(statement.replace("?", "%s") if self.postgres else statement, params)
        finally:
            cursor.close()

    @contextmanager
    def begin(self, write: bool):
        if self.postgres:
            # All Round 3 mutations share the same serialization point as SQLite's writer lock.
            # Read snapshots keep publication flags, pitch state, totals and balances consistent.
            with self.connection.transaction():
                if write:
                    self.execute("SELECT id FROM round_state WHERE id = 1 FOR UPDATE")
                else:
                    self.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                yield
        else:
            with self.connection:
                self.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield


def read_state(db: Round3Connection) -> sqlite3.Row:
    return db.execute(
        """SELECT round_state.*, EXISTS (SELECT 1 FROM teams) AS started
           FROM round_state WHERE id = 1"""
    ).fetchone()


def investment_totals(db: Round3Connection) -> list[dict]:
    return [dict(row) for row in db.execute(
        """SELECT teams.id AS "teamId", teams.name, COALESCE(SUM(bids.amount), 0) AS "totalInvestment"
           FROM teams LEFT JOIN bids ON bids.target_id = teams.id
             AND NOT EXISTS (SELECT 1 FROM voided_bids WHERE bid_id = bids.id)
           GROUP BY teams.id
           ORDER BY "totalInvestment" DESC, teams.id"""
    )]


def bid_history(db: Round3Connection, bidder_id: str | None = None) -> list[dict]:
    query = """SELECT bids.*, voided_bids.bid_id IS NOT NULL AS voided
               FROM bids LEFT JOIN voided_bids ON voided_bids.bid_id = bids.id"""
    args = ()
    if bidder_id is not None:
        query += " WHERE bids.bidder_id = ?"
        args = (bidder_id,)
    return [{**bid_response(row), "voided": bool(row["voided"])}
            for row in db.execute(query + " ORDER BY bids.id DESC", args)]


def xp_number(xp: Decimal) -> int | float:
    return int(xp) if xp == xp.to_integral_value() else float(xp)


def create_app() -> FastAPI:
    config_path = Path(os.environ.get("ROUND3_CONFIG_PATH", ROOT / "budget.toml"))
    database_path = Path(os.environ.get("ROUND3_DB_PATH", ROOT / "round3.sqlite3"))
    database_url = os.environ.get("ROUND3_DATABASE_URL")

    @contextmanager
    def connect():
        if database_url:
            with psycopg.connect(database_url, autocommit=True, row_factory=dict_row, connect_timeout=5) as db:
                db.execute("SET search_path TO crisis_round3")
                yield Round3Connection(db, postgres=True)
        else:
            with database(database_path) as db:
                yield Round3Connection(db, postgres=False)
    admin_token = os.environ.get("ROUND3_ADMIN_TOKEN")
    if not admin_token:
        raise RuntimeError("Set ROUND3_ADMIN_TOKEN before starting the API")
    admin_hash = token_hash(admin_token)
    round2_origin = os.environ.get("ROUND2_API_ORIGIN", "http://127.0.0.1:3000").rstrip("/")

    def round2_data(path: str, token: str) -> dict:
        status, body, _ = round2_request(round2_origin, "/api/" + path, authorization="Bearer " + token)
        try:
            payload = json.loads(body)
        except (ValueError, TypeError):
            payload = None
        if status != 200:
            message = next(
                (payload[key] for key in ("message", "detail") if isinstance(payload.get(key), str)),
                "Round 2 request failed",
            ) if isinstance(payload, dict) else "Round 2 request failed"
            raise HTTPException(status, message)
        if not isinstance(payload, dict):
            raise HTTPException(502, "Round 2 returned an unreadable response")
        return payload

    with config_path.open("rb") as config_file:
        config = tomllib.load(config_file)
    budget_config = (EquityConfig if "coinsPerXp" in config else BudgetConfig).model_validate(config)

    def effective_budget(state):
        if state["budget_rule"]:
            rule = json.loads(state["budget_rule"])
            if "baseAmount" in rule:
                return BudgetConfig.model_validate(rule)
            return EquityConfig.model_validate({"coinsPerXp": rule["coinsPerXp"]})
        if state["configured_coins_per_xp"]:
            return EquityConfig.model_validate({"coinsPerXp": state["configured_coins_per_xp"]})
        return budget_config

    def is_admin(token: HTTPAuthorizationCredentials | None) -> bool:
        if token is None:
            return False
        if token.credentials.startswith("r2."):
            try:
                return round2_data("auth/profile", token.credentials[3:]).get("role") == "ORGANIZER"
            except HTTPException as exc:
                if exc.status_code >= 500:
                    raise
                return False
        return hmac.compare_digest(token_hash(token.credentials), admin_hash)

    def require_admin(token: HTTPAuthorizationCredentials | None) -> None:
        if not is_admin(token):
            raise unauthorized()

    round_changed = asyncio.Event()
    event_loop: asyncio.AbstractEventLoop | None = None

    def notify_round_changed():
        def wake_listeners():
            nonlocal round_changed
            previous, round_changed = round_changed, asyncio.Event()
            previous.set()

        if event_loop is not None:
            event_loop.call_soon_threadsafe(wake_listeners)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        nonlocal event_loop
        event_loop = asyncio.get_running_loop()
        if database_url:
            with connect() as db:
                db.execute("SELECT xp_snapshot_id FROM round_state WHERE id = 1").fetchone()
            task = asyncio.create_task(watch_handoff())
            try:
                yield
            finally:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
            return
        database_path.parent.mkdir(parents=True, exist_ok=True)
        with database(database_path) as db:
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript(SCHEMA)
            with db:
                db.execute("BEGIN IMMEDIATE")
                upgrades = [
                    ("bids", "pitch_version", "INTEGER NOT NULL DEFAULT 0"),
                    ("teams", "xp_snapshot_id", "TEXT"),
                    ("round_state", "xp_snapshot_id", "TEXT"),
                    ("round_state", "budget_rule", "TEXT"),
                    ("round_state", "closed_at", "TEXT"),
                    ("round_state", "configured_coins_per_xp", "INTEGER"),
                ]
                for table, column, definition in upgrades:
                    if not any(row["name"] == column for row in db.execute(f"PRAGMA table_info({table})")):
                        db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
        yield

    app = FastAPI(title="Round 3 Investment API", lifespan=lifespan)

    @app.middleware("http")
    async def api_cache_control(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    if frontend_origin := os.environ.get("ROUND3_FRONTEND_ORIGIN"):
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[frontend_origin],
            allow_methods=["GET", "POST"],
            allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
        )

    @app.get("/api/round/events", include_in_schema=False)
    async def round_events():
        async def stream():
            changed = round_changed
            yield ": connected\n\n"
            while True:
                try:
                    await asyncio.wait_for(changed.wait(), timeout=15)
                except TimeoutError:
                    yield ": keepalive\n\n"
                else:
                    changed = round_changed
                    yield "event: round-changed\ndata: {}\n\n"

        return StreamingResponse(stream(), media_type="text/event-stream", headers={
            "X-Accel-Buffering": "no",
        })

    @app.exception_handler(RequestValidationError)
    async def invalid_payload(_: Request, error: RequestValidationError) -> JSONResponse:
        details = [{"loc": item["loc"], "msg": item["msg"]} for item in error.errors()]
        return JSONResponse(status_code=422, content={"detail": details})

    def record_handoff(db: Round3Connection, snapshot_id: str):
        if db.postgres:
            db.execute(
                """UPDATE public.round2_xp_snapshots SET round3_initialized_at = now()
                     WHERE round_id = ? AND round3_initialized_at IS NULL""", (snapshot_id,)
            )

    def complete_pending_handoff():
        with connect() as db:
            # A fresh allocation or a previous manual rehearsal already owns the single event.
            if db.execute("SELECT 1 FROM teams LIMIT 1").fetchone():
                return
            pending = db.execute(
                """SELECT round_id FROM public.round2_xp_snapshots
                     WHERE round3_requested_at IS NOT NULL AND round3_initialized_at IS NULL
                     ORDER BY round3_requested_at DESC LIMIT 1"""
            ).fetchone()
            if not pending:
                return
            snapshot_id = str(pending["round_id"])
            roster = db.execute(
                """SELECT team_id::text AS "teamId", name, xp AS "round2Xp"
                    FROM public.round2_xp_snapshot_teams WHERE round_id = ?
                    ORDER BY xp DESC, name, team_id""", (snapshot_id,)
            ).fetchall()
        initialize_linked_wallets(snapshot_id, roster)

    async def watch_handoff():
        previous_error = None
        while True:
            try:
                await run_in_threadpool(complete_pending_handoff)
                previous_error = None
            except (psycopg.Error, HTTPException, ValueError) as error:
                message = str(error)
                if message != previous_error:
                    LOGGER.error("Round 3 automatic handoff is waiting: %s", message)
                    previous_error = message
            await asyncio.sleep(2)

    def snapshot_wallets(db: Round3Connection, snapshot_id: str | None):
        teams = db.execute(
            """SELECT id AS "teamId", name, round2_xp AS "round2Xp",
                      starting_budget AS "startingBudget", remaining_budget AS "remainingBudget"
                 FROM teams ORDER BY round2_xp DESC, name, id"""
        ).fetchall()
        return {"snapshotId": snapshot_id, "teams": [dict(team) for team in teams]}

    def initialize_round(payload: StartRound, snapshot_id: str | None = None):
        teams = payload.teams
        team_hashes = {team.team_id: token_hash(team.token) for team in teams}
        if len(team_hashes) != len(teams) or len(set(team_hashes.values())) != len(teams):
            raise HTTPException(422, "Team IDs and team tokens must each be unique")
        if admin_hash in team_hashes.values():
            raise HTTPException(422, "Use a different token for the organizer")

        with connect() as db, db.begin(write=True):
            if db.execute("SELECT 1 FROM teams LIMIT 1").fetchone():
                state = read_state(db)
                if snapshot_id is not None and state["xp_snapshot_id"] == snapshot_id:
                    record_handoff(db, snapshot_id)
                    return snapshot_wallets(db, snapshot_id)
                raise HTTPException(409, "Round 3 has already started")

            settings = effective_budget(read_state(db))
            if isinstance(settings, EquityConfig):
                rate = settings.coins_per_xp
                budgets = [int(team.round2_xp * XP_CARRYOVER_PERCENT * rate // 100)
                           for team in teams]
                if max(budgets) > 2 * MAX_CREDITS:
                    raise HTTPException(422, "Starting budget exceeds the supported coin limit")
                rule = {"carryoverPercent": XP_CARRYOVER_PERCENT, "coinsPerXp": rate}
            else:
                highest_xp = max(team.round2_xp for team in teams)
                budgets = [int(settings.base_amount + (
                    team.round2_xp * settings.bonus_pool // highest_xp if highest_xp else 0
                )) for team in teams]
                rule = settings.model_dump(by_alias=True)

            db.executemany(
                """INSERT INTO teams (id, name, round2_xp, token_hash, starting_budget, remaining_budget, xp_snapshot_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                [(team.team_id, team.name, team.round2_xp if db.postgres else xp_number(team.round2_xp),
                  team_hashes[team.team_id], budget, budget, snapshot_id)
                 for team, budget in zip(teams, budgets)],
            )
            db.execute("UPDATE round_state SET xp_snapshot_id = ?, budget_rule = ? WHERE id = 1",
                       (snapshot_id, json.dumps(rule)))
            if snapshot_id:
                record_handoff(db, snapshot_id)
                result = snapshot_wallets(db, snapshot_id)
            else:
                result = {"teams": [
                    {"teamId": team.team_id, "name": team.name, "round2Xp": xp_number(team.round2_xp),
                     "startingBudget": budget, "remainingBudget": budget}
                    for team, budget in zip(teams, budgets)
                ]}

        notify_round_changed()
        return result

    @app.post("/api/round/start", status_code=201)
    def start_round(payload: StartRound, token: BearerToken):
        require_admin(token)
        if database_url or (token is not None and token.credentials.startswith("r2.")):
            raise HTTPException(403, "Use the finalized Round 2 XP to start a linked event")
        return initialize_round(payload)

    def linked_team_token(team_id: str) -> str:
        return hmac.new(admin_hash, ("crisis-room-round3:" + team_id).encode(), hashlib.sha256).hexdigest()

    def initialize_linked_wallets(snapshot_id: str, roster: list[dict]):
        if not roster:
            raise HTTPException(409, "Round 2 has no teams to carry into Round 3")
        payload = StartRound.model_validate({"teams": [
            {**row, "token": linked_team_token(row["teamId"])} for row in roster
        ]})
        try:
            return initialize_round(payload, snapshot_id)
        except psycopg.errors.ForeignKeyViolation:
            raise HTTPException(409, "Round 3 storage does not match the final Round 2 XP snapshot")

    @app.post("/api/round/start-from-round2", status_code=201)
    def start_from_round2(token: BearerToken):
        if token is None:
            raise unauthorized()
        handoff = round2_data("admin/handoff", token.credentials)
        try:
            snapshot_id = str(UUID(handoff["snapshotId"]))
        except (AttributeError, KeyError, TypeError, ValueError):
            raise HTTPException(502, "Round 2 did not return a valid final XP snapshot")
        return initialize_linked_wallets(snapshot_id, handoff["teams"])

    @app.post("/api/round/team-from-round2")
    def team_from_round2(token: BearerToken):
        if token is None:
            raise unauthorized()
        profile = round2_data("auth/profile", token.credentials)
        team_id = profile.get("team_id")
        if profile.get("role") != "TEAM" or not team_id:
            raise HTTPException(403, "A Round 2 team account is required")
        team_token = linked_team_token(team_id)
        with connect() as db:
            if not db.execute("SELECT 1 FROM teams WHERE id = ? AND token_hash = ?",
                              (team_id, token_hash(team_token))).fetchone():
                raise HTTPException(409, "The organizer has not opened Round 3 for this team")
        return {"teamToken": team_token}

    @app.get("/api/budget")
    def get_budget(token: BearerToken):
        with connect() as db, db.begin(write=False):
            team = team_for_token(db, token)
            remaining = team["remaining_budget"]
            return {
                "teamId": team["id"],
                "name": team["name"],
                "round2Xp": team["round2_xp"],
                "startingBudget": team["starting_budget"],
                "remainingBudget": remaining,
                "maxBid": 0 if read_state(db)["closed_at"] is not None else remaining * MAX_BID_PERCENT // 100,
                "bids": bid_history(db, team["id"]),
            }

    @app.get("/api/round/state")
    def get_round_state(token: BearerToken):
        with connect() as db, db.begin(write=False):
            state = read_state(db)
            organizer = is_admin(token)
            published = bool(state["leaderboard_published"])
            authorized_team = token is not None and db.execute(
                "SELECT 1 FROM teams WHERE token_hash = ?", (token_hash(token.credentials),)
            ).fetchone() is not None
            visible = organizer or published
            pitch = None
            if state["pitch_team_id"] is not None and (visible or authorized_team):
                row = db.execute(
                    """SELECT teams.id AS "teamId", teams.name, COALESCE(SUM(bids.amount), 0) AS "totalInvestment"
                       FROM teams LEFT JOIN bids ON bids.target_id = teams.id
                         AND NOT EXISTS (SELECT 1 FROM voided_bids WHERE bid_id = bids.id)
                       WHERE teams.id = ? GROUP BY teams.id""",
                    (state["pitch_team_id"],),
                ).fetchone()
                pitch = {**dict(row), "version": state["pitch_version"]}
            return {
                "started": bool(state["started"]), "closed": state["closed_at"] is not None,
                "published": published, "isOrganizer": organizer,
                **(effective_budget(state).model_dump(by_alias=True) if organizer else {}),
                "pitch": pitch, "teams": investment_totals(db) if visible else [],
            }

    @app.post("/api/admin/budget-settings")
    def set_budget_settings(payload: BudgetConfig | CoinRateInput, token: BearerToken):
        require_admin(token)
        with connect() as db, db.begin(write=True):
            if read_state(db)["started"]:
                raise HTTPException(409, "The budget formula is locked after budgets are allocated")
            rule = payload.model_dump(by_alias=True)
            db.execute("UPDATE round_state SET budget_rule = ?, configured_coins_per_xp = ? WHERE id = 1",
                       (json.dumps(rule), getattr(payload, "coins_per_xp", None)))
        notify_round_changed()
        return rule

    @app.post("/api/admin/pitch")
    def set_pitch(payload: PitchInput, token: BearerToken):
        require_admin(token)
        with connect() as db, db.begin(write=True):
            state = read_state(db)
            if not state["started"]:
                raise HTTPException(409, "Start Round 3 before opening a pitch")
            if state["closed_at"] is not None:
                raise HTTPException(409, "Round 3 has ended")
            if payload.team_id is not None and not db.execute(
                "SELECT 1 FROM teams WHERE id = ?", (payload.team_id,)
            ).fetchone():
                raise HTTPException(404, "Pitching team not found")
            changed = payload.team_id != state["pitch_team_id"]
            if changed:
                db.execute(
                    "UPDATE round_state SET pitch_team_id = ?, pitch_version = pitch_version + 1 WHERE id = 1",
                    (payload.team_id,),
                )
        if changed:
            notify_round_changed()
        return {"teamId": payload.team_id}

    @app.post("/api/admin/close")
    def close_round(token: BearerToken):
        require_admin(token)
        with connect() as db, db.begin(write=True):
            state = read_state(db)
            if not state["started"]:
                raise HTTPException(409, "Start Round 3 before closing it")
            closed_at = state["closed_at"]
            changed = closed_at is None
            if changed:
                closed_at = datetime.now(timezone.utc).isoformat()
                db.execute(
                    """UPDATE round_state SET closed_at = ?, pitch_team_id = NULL, pitch_version = pitch_version + 1
                       WHERE id = 1""", (closed_at,)
                )
        if changed:
            notify_round_changed()
        # Normalize the PostgreSQL datetime and the standalone SQLite value.
        when = closed_at if isinstance(closed_at, datetime) else datetime.fromisoformat(closed_at)
        return {"closedAt": when.astimezone(timezone.utc).isoformat()}

    @app.post("/api/admin/leaderboard")
    def set_publication(payload: PublicationInput, token: BearerToken):
        require_admin(token)
        with connect() as db, db.begin(write=True):
            if not read_state(db)["started"]:
                raise HTTPException(409, "Start Round 3 before displaying its leaderboard")
            db.execute("UPDATE round_state SET leaderboard_published = ? WHERE id = 1", (int(payload.published),))
        notify_round_changed()
        return {"published": payload.published}

    @app.get("/api/admin/bids")
    def list_bids(token: BearerToken):
        require_admin(token)
        with connect() as db:
            return {"bids": bid_history(db)}

    @app.post("/api/admin/bids/{bid_id}/void")
    def void_bid(bid_id: int, token: BearerToken):
        require_admin(token)
        with connect() as db, db.begin(write=True):
            if read_state(db)["closed_at"] is not None:
                raise HTTPException(409, "Round 3 results are final")
            bid = db.execute("SELECT bidder_id, amount FROM bids WHERE id = ?", (bid_id,)).fetchone()
            if bid is None:
                raise HTTPException(404, "Bid not found")
            inserted = db.execute("INSERT INTO voided_bids (bid_id) VALUES (?) ON CONFLICT (bid_id) DO NOTHING", (bid_id,))
            if inserted.rowcount == 1:
                db.execute(
                    "UPDATE teams SET remaining_budget = remaining_budget + ? WHERE id = ?",
                    (bid["amount"], bid["bidder_id"]),
                )
        if inserted.rowcount == 1:
            notify_round_changed()
        return {"bidId": bid_id, "voided": True}

    @app.post("/api/bids", status_code=201)
    def place_bid(
        payload: BidInput,
        token: BearerToken,
        idempotency_key: Annotated[str | None, Header(min_length=1, max_length=128)] = None,
    ):
        with connect() as db, db.begin(write=True):
            bidder = team_for_token(db, token)
            if idempotency_key is not None:
                previous = db.execute(
                    "SELECT * FROM bids WHERE bidder_id = ? AND request_key = ?",
                    (bidder["id"], idempotency_key),
                ).fetchone()
                if previous is not None:
                    if (previous["target_id"], previous["amount"], previous["pitch_version"]) != (
                        payload.target_team_id, payload.amount, payload.pitch_version
                    ):
                        raise HTTPException(409, "Idempotency-Key was already used for a different bid")
                    if db.execute("SELECT 1 FROM voided_bids WHERE bid_id = ?", (previous["id"],)).fetchone():
                        raise HTTPException(409, "The organizer voided this bid")
                    return bid_response(previous)

            state = read_state(db)
            if (state["pitch_team_id"], state["pitch_version"]) != (payload.target_team_id, payload.pitch_version):
                raise HTTPException(409, {"code": "PITCH_CHANGED", "message": "This pitch is no longer open for bids."})
            if payload.target_team_id == bidder["id"]:
                raise HTTPException(422, "Teams cannot invest in their own pitch")

            remaining = bidder["remaining_budget"]
            max_bid = remaining * MAX_BID_PERCENT // 100
            if payload.amount > max_bid:
                raise HTTPException(422, {
                    "code": "BID_CAP_EXCEEDED",
                    "remainingBudget": remaining,
                    "maxBid": max_bid,
                })

            new_remaining = remaining - payload.amount
            db.execute("UPDATE teams SET remaining_budget = ? WHERE id = ?", (new_remaining, bidder["id"]))
            bid = db.execute(
                """INSERT INTO bids (bidder_id, target_id, amount, remaining_budget, request_key, pitch_version)
                   VALUES (?, ?, ?, ?, ?, ?)
                   RETURNING id, bidder_id, target_id, amount, remaining_budget""",
                (bidder["id"], payload.target_team_id, payload.amount, new_remaining, idempotency_key, payload.pitch_version),
            ).fetchone()
        notify_round_changed()
        return bid_response(bid)

    @app.get("/api/results")
    def results(token: BearerToken):
        with connect() as db, db.begin(write=False):
            visible = is_admin(token) or bool(read_state(db)["leaderboard_published"])
            return {"teams": investment_totals(db) if visible else []}

    async def proxy_round2(request: Request, path: str):
        body = await request.body() if request.method == "POST" else None
        status, data, media = await run_in_threadpool(
            round2_request, round2_origin, path, request.method, request.headers.get("Authorization"), body,
            request.headers.get("Content-Type", "application/json"),
        )
        return Response(data, status_code=status, headers={"Content-Type": media, "Cache-Control": "no-store"})

    @app.get("/leaderboard", include_in_schema=False)
    def projector():
        return RedirectResponse("/#/leaderboard")

    @app.get("/clues/current")
    async def current_clue(request: Request):
        return await proxy_round2(request, "/api/clues/current")

    @app.post("/clues/answer")
    async def answer_clue(request: Request):
        return await proxy_round2(request, "/api/clues/answer")

    @app.api_route("/api/round2/{route:path}", methods=["GET", "POST"], include_in_schema=False)
    async def round2_api(route: str, request: Request):
        if not ROUND2_PATHS.fullmatch(route):
            raise HTTPException(404)
        return await proxy_round2(request, "/api/" + route)

    @app.websocket("/round2/socket.io/")
    async def socket_upgrade(client: WebSocket):
        # Keep the upstream fixed. Socket.IO authenticates each private namespace.
        upstream = re.sub(r"^http", "ws", round2_origin) + "/round2/socket.io/?" + client.url.query
        try:
            async with open_socket(upstream, open_timeout=5, close_timeout=1, proxy=None) as peer:
                await client.accept()

                async def to_nest():
                    while True:
                        packet = await client.receive()
                        if packet["type"] == "websocket.disconnect":
                            return
                        await peer.send(packet["text"] if "text" in packet else packet["bytes"])

                async def to_browser():
                    async for packet in peer:
                        if isinstance(packet, str):
                            await client.send_text(packet)
                        else:
                            await client.send_bytes(packet)

                tasks = [asyncio.create_task(to_nest()), asyncio.create_task(to_browser())]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        except (OSError, WebSocketException, WebSocketDisconnect):
            pass
        finally:
            with suppress(RuntimeError, WebSocketDisconnect):
                await client.close()

    @app.api_route("/round2/socket.io/", methods=["GET", "POST"], include_in_schema=False)
    async def round2_socket(request: Request):
        query = request.url.query
        return await proxy_round2(request, "/round2/socket.io/" + ("?" + query if query else ""))

    frontend_path = ROOT / "frontend" / "dist"
    if (frontend_path / "index.html").is_file():
        app.mount("/", StaticFiles(directory=frontend_path, html=True), name="frontend")

    return app


def bid_response(bid: sqlite3.Row) -> dict:
    return {
        "bidId": bid["id"],
        "bidderTeamId": bid["bidder_id"],
        "targetTeamId": bid["target_id"],
        "amount": bid["amount"],
        "remainingBudget": bid["remaining_budget"],
    }
