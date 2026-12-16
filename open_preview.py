"""Local, disposable rehearsal. No Supabase credentials or hosted writes."""
import asyncio
import hashlib
import hmac
import json
import os
import secrets
import subprocess
import tempfile
from contextlib import asynccontextmanager, suppress
from importlib import import_module
from pathlib import Path
from typing import Annotated
from threading import RLock
from time import monotonic
from uuid import UUID, uuid4

import psycopg
import uvicorn
from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import HTMLResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware

ROOT = Path(__file__).resolve().parent
HOST = "10000000-0000-4000-8000-000000000001"



class HuntSubmission(BaseModel):
    position: Annotated[int, Field(strict=True, ge=1, le=100)]
    answer: Annotated[str, Field(min_length=1, max_length=4000)]
    submissionKey: UUID


class CrisisSubmission(BaseModel):
    questionId: UUID
    body: Annotated[str, Field(min_length=1, max_length=4000)]
    idempotencyKey: UUID


def create_preview(folder, port, *, existing_accounts=None):
    dsn = f"host={folder} dbname=postgres"
    # Keep linked wallet tokens valid when the same rehearsal database is reopened.
    with psycopg.connect(dsn) as db:
        db.execute("""create table if not exists auth.preview_runtime (
            id boolean primary key check (id),
            round3_token text not null
        )""")
        db.execute("""insert into auth.preview_runtime(id,round3_token) values (true,%s)
                      on conflict (id) do nothing""", (secrets.token_urlsafe(32),))
        round3_token = db.execute("select round3_token from auth.preview_runtime where id=true").fetchone()[0]
    os.environ.update(ROUND3_DATABASE_URL=dsn + " options='-c role=crisis_round3_runtime'",
                      ROUND3_ADMIN_TOKEN=round3_token,
                      ROUND2_API_ORIGIN=f"http://127.0.0.1:{port}",
                      ROUND3_CONFIG_PATH=str(ROOT / "3/budget.toml"))
    app = import_module("3.round3.api").create_app()
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])
    parent_lifespan = app.router.lifespan_context
    updates = 0
    update_lock = RLock()

    def hunt_changed():
        nonlocal updates
        with update_lock:
            updates += 1

    def expire():
        with psycopg.connect(dsn, connect_timeout=3) as db:
            expired = db.execute("select hunt_expire()").fetchone()[0]
        if expired:
            hunt_changed()

    async def watch_deadline():
        while True:
            try:
                await asyncio.to_thread(expire)
            except psycopg.OperationalError:
                pass  # The next tick will retry a disconnected database.
            await asyncio.sleep(0.5)

    @asynccontextmanager
    async def lifespan(application):
        async with parent_lifespan(application):
            watcher = asyncio.create_task(watch_deadline())
            try:
                yield
            finally:
                watcher.cancel()
                with suppress(asyncio.CancelledError):
                    await watcher

    app.router.lifespan_context = lifespan
    router = APIRouter()
    lock = RLock()
    sessions = {}
    # Presence is separate from authentication. Idle tabs age out without revoking their login.
    presence = {}
    presence_timeout = 20
    accounts = {}

    def password_hash(password, salt):
        return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 120_000)

    def credential(password, actor):
        salt = secrets.token_bytes(16)
        return actor, salt, password_hash(password, salt)

    def create_account(db, password, team):
        actor = str(uuid4())
        db.execute("insert into auth.users(id) values (%s)", (actor,))
        db.execute("""insert into profiles(id,role,display_name,team_id)
                    select %s,'TEAM',name,id from teams where id=%s""", (actor, team))
        db.execute("insert into team_members(team_id,user_id) values (%s,%s)", (team, actor))
        return credential(password, actor)

    accounts["vasp"] = credential("vasp", HOST)
    if existing_accounts is not None:
        accounts = {login: credential(password, actor)
                    for login, (password, actor) in existing_accounts.items()}
    else:
        with psycopg.connect(dsn) as db:
            db.execute("insert into auth.users(id) values (%s)", (HOST,))
            db.execute("insert into profiles(id,role,display_name) values (%s,'ORGANIZER','Organizer')", (HOST,))
    with psycopg.connect(dsn) as db:
        db.execute("""create table if not exists auth.preview_credentials (
            login text primary key,
            actor uuid not null references auth.users(id) on delete cascade,
            salt bytea not null,
            password_hash bytea not null
        )""")

    @router.get("/")
    def home():
        page = (ROOT / '3/frontend/dist/index.html').read_text()
        return HTMLResponse(page.replace('<head>', '<head><meta name="crisis-rehearsal" content="local">'),
                            headers={"Cache-Control": "no-store"})

    @router.get("/sample-log.txt")
    def resource():
        return PlainTextResponse("08:15 Pune\n09:00 Delhi\n", headers={"Content-Disposition": "attachment; filename=dispatch.txt"})

    @router.get("/api/round2/hunt/events")
    async def hunt_events():
        async def stream():
            seen = -1
            last_ping = monotonic()
            while True:
                with update_lock:
                    current = updates
                if current != seen:
                    yield "event: hunt-changed\ndata: {}\n\n"
                    seen = current
                    last_ping = monotonic()
                elif monotonic() - last_ping >= 15:
                    yield ": heartbeat\n\n"
                    last_ping = monotonic()
                await asyncio.sleep(0.2)
        return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})

    @router.get("/api/auth/profile")
    @router.get("/api/admin/handoff")
    @router.api_route("/api/round2/{path:path}", methods=["GET", "POST"])
    def handle(request: Request, path: str = "", data: dict | None = Body(None)):
        route = request.url.path.removeprefix('/api/').removeprefix('round2/')
        reads = {"auth/profile", "event/progress", "hunt/overview", "hunt/setup", "hunt/current",
                 "team/state", "admin/overview", "admin/handoff", "results"}
        if route != "admin/registration" and request.method != ("GET" if route in reads else "POST"):
            raise HTTPException(405)
        payload = data or {}
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        with lock:
            try:
                with psycopg.connect(dsn) as db:
                    def one(sql, *params):
                        return db.execute(sql, params).fetchone()[0]

                    def check_team_access():
                        state = one("select event_team_session()")
                        if state == "DISABLED":
                            raise HTTPException(401, "This team did not advance to Round 2")
                        if state != "OK":
                            raise HTTPException(401, "Sign in again for Round 2")

                    def set_identity(actor, session_id=None):
                        one("select set_config('request.jwt.claim.sub',%s,true)", actor or "")
                        one("select set_config('request.jwt.claims',%s,true)", json.dumps({"session_id": session_id}))

                    if route == "auth/session":
                        login = str(payload.get("loginId", "")).strip().lower()
                        password = str(payload.get("password", ""))
                        entry = db.execute(
                            "select actor::text,salt,password_hash from auth.preview_credentials where login=%s",
                            (login,),
                        ).fetchone() or accounts.get(login)
                        if not entry or len(password) > 512 or not hmac.compare_digest(password_hash(password, entry[1]), entry[2]):
                            raise HTTPException(401, "Invalid username or password")
                        actor = entry[0]
                        profile = one("select (select to_jsonb(p) from profiles p where id=%s)", actor)
                        if not profile:
                            raise HTTPException(401, "Invalid username or password")
                        access = secrets.token_urlsafe(32)
                        session_id = str(uuid4())
                        db.execute("insert into auth.sessions(id,user_id) values (%s,%s)", (session_id, actor))
                        set_identity(actor, session_id)
                        if profile["role"] == "TEAM":
                            check_team_access()
                        db.commit()
                        sessions[access] = (actor, session_id)
                        return {"accessToken": access, "profile": profile}

                    actor, session_id = sessions.get(token, (None, None))
                    if route == "auth/logout":
                        sessions.pop(token, None)
                        if session_id:
                            db.execute("delete from auth.sessions where id=%s", (session_id,))
                        for key in [key for key in presence if key[0] == token]:
                            del presence[key]
                        return {"signedOut": True}
                    if not actor and route not in ("event/progress", "hunt/overview", "results"):
                        raise HTTPException(401, "Sign in to continue")
                    organizer = actor == HOST
                    if route.startswith("admin/") and not organizer:
                        raise HTTPException(403)
                    profile = one("select (select to_jsonb(p) from profiles p where id=%s)", actor)
                    if actor and not profile:
                        sessions.pop(token, None)
                        raise HTTPException(401, "Sign in to continue")
                    team = profile["team_id"] if profile else None
                    set_identity(actor, session_id)
                    if team:
                        check_team_access()
                    if route == "auth/presence":
                        if not team:
                            raise HTTPException(403, "A team account is required")
                        try:
                            tab_id = UUID(str(payload.get("tabId", "")))
                        except ValueError:
                            raise HTTPException(400, "A valid tab ID is required") from None
                        key = (token, tab_id)
                        if payload.get("leaving") is True:
                            presence.pop(key, None)
                        else:
                            presence[key] = (team, monotonic())
                        return {"ok": True}

                    if route == "admin/reset":
                        if payload.get("confirmation") != "RESET":
                            raise HTTPException(400, "Confirm the event reset")
                        db.execute("""DO $$ declare names text; begin
                            select string_agg(format('%I.%I', schemaname, tablename), ', ' order by schemaname,tablename)
                            into names from pg_tables where schemaname in ('public','crisis_round3');
                            execute 'truncate ' || names || ', auth.users restart identity cascade';
                        end $$""")
                        db.execute("insert into auth.users(id) values (%s)", (HOST,))
                        db.execute("insert into profiles(id,role,display_name) values (%s,'ORGANIZER','Organizer')", (HOST,))
                        db.execute("insert into hunt_state default values")
                        db.execute("insert into rounds(name) values ('Round 02')")
                        db.execute("insert into crisis_round3.round_state(id) values (1)")
                        db.commit()
                        for login in list(accounts):
                            if accounts[login][0] != HOST:
                                del accounts[login]
                        sessions.clear()
                        presence.clear()
                        sessions[token] = (HOST, None)
                        hunt_changed()
                        return {"reset": True}
                    if route == "admin/registration":
                        if request.method == "GET":
                            return one("select event_registration_status()")
                        name = payload.get("name")
                        password = payload.get("password")
                        if not isinstance(name, str) or not isinstance(password, str):
                            raise HTTPException(400, "Enter a team name and password")
                        name = name.strip()
                        login = name.lower()
                        if not 1 <= len(name) <= 100 or "@" in name or any(ord(c)<32 or ord(c)==127 for c in name):
                            raise HTTPException(400, "Enter a team name without @")
                        if not 6 <= len(password) <= 72 or len(password.encode()) > 72:
                            raise HTTPException(400, "Use a password of 6 characters or more, up to 72 bytes")
                        if not one("select event_registration_status()")["open"]:
                            raise HTTPException(409, "Registration is closed")
                        if login in accounts or db.execute(
                            "select 1 from auth.preview_credentials where login=%s", (login,)
                        ).fetchone():
                            raise HTTPException(409, "This team name is already registered")
                        actor_id = str(uuid4())
                        metadata = {"crisis_registration_name": name, "crisis_organizer_id": actor}
                        db.execute("insert into auth.users(id,raw_app_meta_data) values (%s,%s)",
                                   (actor_id, json.dumps(metadata)))
                        _, salt, hashed = credential(password, actor_id)
                        db.execute("""insert into auth.preview_credentials(login,actor,salt,password_hash)
                                      values (%s,%s,%s,%s)""", (login,actor_id,salt,hashed))
                        return {"name": name}
                    if route.startswith("admin/registration/"):
                        _, _, team_id, action = route.split("/")
                        team_id = UUID(team_id)
                        if action not in ("rename", "password", "delete"):
                            raise HTTPException(404)
                        name = payload.get("name") if action == "rename" else None
                        if action == "rename":
                            if not isinstance(name, str) or name.strip().lower() in accounts:
                                raise HTTPException(409, "Choose a valid team name that is available")
                            result = one("select event_registration_manage(%s,%s,%s)", team_id, action, name.strip())
                            db.execute("""update auth.preview_credentials set login=%s where actor in (
                                select p.id from profiles p join auth.users u on u.id=p.id
                                where p.team_id=%s and u.raw_app_meta_data ? 'crisis_registration_name'
                            )""", (result["name"].lower(), team_id))
                        elif action == "password":
                            password = payload.get("password")
                            if not isinstance(password, str) or not 6 <= len(password) <= 72 or len(password.encode()) > 72:
                                raise HTTPException(400, "Use a password of 6 characters or more, up to 72 bytes")
                            result = one("select event_registration_manage(%s,%s,%s)", team_id, action, None)
                            _, salt, hashed = credential(password, result["accountId"])
                            saved = db.execute("update auth.preview_credentials set salt=%s,password_hash=%s where actor=%s",
                                               (salt, hashed, result["accountId"]))
                            if not saved.rowcount:
                                raise HTTPException(404, "Team sign-in account is missing")
                        else:
                            result = one("select event_registration_manage(%s,%s,%s)", team_id, action, None)
                        return {"name": result["name"]}
                    if route == "admin/team-accounts":
                        login = str(payload.get("email", "")).strip().lower()
                        password = str(payload.get("password", ""))
                        if not login or len(login) > 320 or not 1 <= len(password) <= 72:
                            raise HTTPException(400, "Enter a valid username and password")
                        if login in accounts or db.execute(
                            "select 1 from auth.preview_credentials where login=%s", (login,)
                        ).fetchone():
                            raise HTTPException(409, "Username already exists")
                        team_name = one("select (select name from teams where id=%s and archived_at is null)", payload["teamId"])
                        if not team_name:
                            raise HTTPException(404, "Team not found")
                        entry = create_account(db, password, payload["teamId"])
                        db.commit()
                        accounts[login] = entry
                        return {"teamName": team_name, "email": login}
                    expired = route in ("hunt/overview", "hunt/current", "event/progress") and one("select hunt_expire()")
                    result = respond(route, payload, one, team, organizer)
                    if expired or route == "hunt/admin" and payload.get("action") != "editor" or (
                        route == "hunt/submit" and result.get("correct")
                    ):
                        db.commit()
                        hunt_changed()
                    if route == "hunt/overview" and organizer:
                        cutoff = monotonic() - presence_timeout
                        for key in [key for key, (_, seen_at) in presence.items() if seen_at < cutoff]:
                            del presence[key]
                        active_teams = {team_id for team_id, _ in presence.values()}
                        result["joinedTeams"] = [
                            {"id": row["id"], "name": row["name"]}
                            for row in sorted(result["teams"], key=lambda item: item["name"].casefold())
                            if row["id"] in active_teams
                        ]
                    return result
            except ValidationError as exc:
                # Avoid reflecting submitted answers or passwords back in validation errors.
                fields = ", ".join(str(error["loc"][0]) for error in exc.errors() if error["loc"])
                raise HTTPException(422, f"Check these fields: {fields}") from exc
            except (KeyError, TypeError, ValueError) as exc:
                raise HTTPException(400, "Missing or invalid request fields") from exc
            except psycopg.errors.UniqueViolation as exc:
                raise HTTPException(409, "This team name is already registered") from exc
            except psycopg.OperationalError as exc:
                raise HTTPException(503, "The local event database is temporarily unavailable") from exc
            except psycopg.Error as exc:
                status = {"PT404": 404, "PT409": 409, "42501": 403}.get(exc.sqlstate, 400)
                raise HTTPException(status, exc.diag.message_primary or "Check the rehearsal settings") from exc

    app.router.routes[0:0] = router.routes
    return app


def respond(path, data, one, team, organizer):
    if path == "auth/profile":
        return {"role": "ORGANIZER" if organizer else "TEAM", "team_id": None if organizer else team}
    if path == "event/progress":
        return one("select event_progress()")
    if path == "hunt/overview":
        return one("select hunt_overview()")
    if path == "hunt/current":
        return one("select hunt_current()")
    if path == "hunt/submit":
        submission = HuntSubmission.model_validate(data)
        return one("select hunt_submit(%s,%s,%s)", submission.position,
                   submission.answer, submission.submissionKey)
    if path == "hunt/setup" and organizer:
        missing = one("""select coalesce(jsonb_agg(t.name), '[]') from teams t
                         where not exists(select 1 from team_members m where m.team_id=t.id)""")
        missing_domain = one("""select coalesce(jsonb_agg(t.name order by t.name), '[]') from teams t
                                left join domains d on d.id=t.domain_id and d.archived_at is null
                                where t.archived_at is null and d.id is null""")
        missing_context = one("""select coalesce(jsonb_agg(t.name order by t.name), '[]') from teams t
                                 left join business_contexts c on c.team_id=t.id
                                 where t.archived_at is null and coalesce(trim(c.background),'')=''""")
        return dict(count=one("select count(*) from teams where archived_at is null"),
                    missingLogin=missing, missingDomain=missing_domain, missingContext=missing_context, aiConfigured=True)
    if path == "hunt/admin" and organizer:
        if data["action"] == "start" and not one("select count(*) from teams"):
            raise HTTPException(400, "Add participants first")
        if data["action"] == "hint":
            hint = {"position": data.get("position"), "message": data.get("message")}
            return one("select hunt_admin('hint',%s)", json.dumps(hint))
        if data["action"] in ("start","proceed"):
            key = "durationSeconds" if data["action"] == "start" else "teamIds"
            if key not in data:
                raise HTTPException(400, "Enter a duration or select the advancing teams")
            return one("select hunt_admin(%s,%s)", data["action"], json.dumps({key:data[key]}))
        clues = data.get("clues")
        if clues and any(not c.get('resourceUrl') for c in clues):
            raise HTTPException(400, "Use sample download URLs for local rehearsal. Private storage stays disconnected.")
        return one("select hunt_admin(%s,%s)", data["action"], json.dumps(clues) if clues else None)
    if path == "team/state":
        one("select round2_release()")
        return one("select team_current_state(%s)", team)
    if path == "team/answers":
        submission = CrisisSubmission.model_validate(data)
        result = one("select submit_team_answer(%s,%s,%s,%s)", team, submission.questionId,
                     submission.body, submission.idempotencyKey)
        aid = result["answerId"]
        claim = one("select round2_claim_answer(%s)", aid)
        if claim:
            weights = one("select settings->'weights' from round2_evaluation_inputs where answer_id=%s", aid)
            weights = weights or dict(creativity=1/3, accuracy=1/3, conciseness=1/3)
            scores = dict(creativity=7, accuracy=8, conciseness=9)
            xp = round(sum(scores[k]*weights[k] for k in scores), 2)
            score = dict(**scores, weights=weights, xp=xp, reasoning={}, mistakes=[])
            question_number = one("""select count(*) from questions q where q.team_id=%s and q.status<>'CANCELLED' and q.round_id=(
                select round_id from questions where id=%s)""", team, submission.questionId)
            prior_choice = " ".join(submission.body.split())[:140]
            follow = dict(
                title=f"Rehearsal follow-up {question_number + 1}",
                question=(f"Scenario {question_number + 1}: Your funding falls by 15%. "
                          f"Your previous response was: “{prior_choice}”. What would you protect first, and what would you defer?"),
            )
            one("select round2_finish_answer(%s,%s,%s,%s)", aid, claim, json.dumps(score), json.dumps(follow))
        return result
    if path in ("admin/handoff", "results"):
        state = one("select to_jsonb(r) from rounds r order by created_at desc limit 1")
        if path == "admin/handoff" and state["status"] != "ENDED":
            raise HTTPException(409, "End Round 2 first")
        rows = []
        if organizer or state["standings_published"]:
            if state["status"] == "ENDED":
                rows = one("""select coalesce(jsonb_agg(jsonb_build_object('teamId',team_id,'name',name,'round2Xp',xp)
                    order by xp desc,name),'[]') from round2_xp_snapshot_teams where round_id=%s""", state["id"])
            else:
                rows = one("""select coalesce(jsonb_agg(jsonb_build_object('teamId',t.id,'name',t.name,'round2Xp',coalesce(x.total_xp,0))
                    order by coalesce(x.total_xp,0) desc,t.name),'[]') from teams t
                    left join team_xp x on x.team_id=t.id where t.archived_at is null""")
        return dict(snapshotId=state["id"], status=state["status"], published=state["standings_published"], teams=rows)
    if path == "admin/overview":
        result = one("select admin_round_overview()")
        result.update(aiConfigured=True, domains=one("""select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'board_slot',d.board_slot,
          'triggered',exists(select 1 from crises c join teams t on c.team_id=t.id where t.domain_id=d.id)) order by d.name),'[]'::jsonb) from domains d where d.archived_at is null"""),
                      weights=one("select (select to_jsonb(s) from scoring_configs s order by created_at desc limit 1)"),
                      prompts=one("select (select to_jsonb(p) from ai_prompt_configs p where scope='GLOBAL' limit 1)"),
                      scopedPrompts=one("select coalesce(jsonb_agg(to_jsonb(p) order by p.updated_at desc,p.id desc),'[]') from ai_prompt_configs p where scope<>'GLOBAL'"))
        return result
    if path.startswith("admin/cancel-question/"):
        one("select round2_cancel_scheduled_question(%s)", UUID(path.rsplit('/', 1)[-1]))
        return {"cancelled": True}
    if path == "admin/questions":
        if data.get("scheduledFor"):
            return one("select round2_schedule_opening(%s,%s,%s,%s)", data["title"], data["body"],
                       data["scope"], data["scheduledFor"])
        return one("select organizer_create_question(%s,%s,%s,%s)", data["title"], data["body"], data["scope"], HOST)
    if path.startswith("admin/push/"):
        return dict(released=len(one("select round2_release(%s,true)", path.split('/')[-1])))
    if path.startswith("admin/round/"):
        return one("select organizer_round_action(%s,%s)", path.split('/')[-1], HOST)
    if path == "admin/publication":
        one("select round2_publish_standings(%s)", data['published'])
    elif path == "admin/domains":
        one("insert into domains(name) values (%s) returning id", data['name'])
    elif path == "admin/domain-board":
        domain_id = UUID(data["domainId"]) if data.get("domainId") else None
        team_id = UUID(data["teamId"]) if data.get("teamId") else None
        one("select round2_domain_board_change(%s,%s,%s,%s,%s)", data["action"],
            domain_id, data.get("slot"), data.get("name"), team_id)
    elif path == "admin/teams":
        one("select round2_save_team(%s,%s,%s,%s,%s)", data['name'],data['domainId'],data['background'],data['updates'],data['caseStudy'])
    elif path == "admin/scoped-prompts":
        one("select round2_save_scoped_prompts(%s,%s,%s,%s,%s)", data["scope"], UUID(data["target"]),
            data["generationPrompt"], data["scoringPrompt"], data["difficulty"])
    elif path == "admin/settings":
        total = sum(data['weights'].values())
        if total <= 0:
            raise HTTPException(400, "Choose positive scoring weights")
        weights = {k:v/total for k,v in data['weights'].items()}
        one("select round2_save_settings(%s,%s,%s,%s,%s,%s)", data['interval'], data['limit'], data['showXp'],
            json.dumps(weights), data['generationPrompt'], data['scoringPrompt'])
    else:
        raise HTTPException(404)
    return {"saved": True}


if __name__ == "__main__":
    for key in list(os.environ):
        if key.startswith(("PG", "SUPABASE_", "ROUND3_", "LLM_", "GROK_")):
            del os.environ[key]
    port = int(os.environ.get('EVENT_PORT', '8010'))
    with tempfile.TemporaryDirectory(prefix="cr-open-", dir="/tmp") as folder:
        cluster = folder + "/data"
        def run(*args):
            subprocess.run(args, check=True, stdout=subprocess.DEVNULL)
        run("initdb", "-D", cluster, "-A", "trust")
        run("pg_ctl", "-D", cluster, "-l", folder+"/log", "-o", f"-k {folder} -c listen_addresses=''", "-w", "start")
        try:
            for file in [ROOT/'2/supabase/tests/local-auth.sql', *sorted((ROOT/'2/supabase/migrations').glob("*.sql"))]:
                run("psql", "-h", folder, "-v", "ON_ERROR_STOP=1", "postgres", "-f", str(file))
            uvicorn.run(create_preview(folder, port), host="127.0.0.1", port=port, timeout_graceful_shutdown=2)
        finally:
            run("pg_ctl", "-D", cluster, "-m", "fast", "-w", "stop")
