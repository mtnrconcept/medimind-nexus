"""Authenticated campaign API, mounted by main or run alongside an existing GPU on port 8318."""
from contextlib import asynccontextmanager
import hmac
import json
import os
import uuid

from fastapi import APIRouter, FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from renal_lab import read_report
from lab_jobs import Worker, default_queue
from lab_runtime import LabError, health
from lab_watch import Notebook, ResearchService

queue = default_queue()
worker = Worker(queue)
research = ResearchService(Notebook(queue))
router = APIRouter()


def dispatch(command):
    if not isinstance(command, dict):
        raise ValueError("Invalid command")
    action = command.get("action")
    if action == "status" and set(command) == {"action"}:
        try:
            gpu, issue = health(), None
        except LabError as exc:
            gpu, issue = None, exc.code
        return {"schema": 1, "gpu": gpu, "issue": issue, "campaigns": queue.list()}
    if action == "discovery" and set(command) == {"action"}:
        return {**research.notebook.read(), "renal": read_report(queue.directory)}
    if action == "set_discovery" and set(command) == {"action", "enabled"}:
        research.notebook.enable(command["enabled"])
        if command["enabled"]:
            research.start()
        return {**research.notebook.read(), "renal": read_report(queue.directory)}
    expected = {"action", "id", "profile", "minutes"} if action == "start" else {"action", "id"}
    if set(command) != expected or action not in ("start", "report", "cancel"):
        raise ValueError("Invalid fields")
    identifier = command["id"]
    if not isinstance(identifier, str) or str(uuid.UUID(identifier)) != identifier or uuid.UUID(identifier).version != 4:
        raise ValueError("Invalid identifier")
    if action == "start":
        queue.create(identifier, command["profile"], command["minutes"])
        worker.start()
        return {"id": identifier}
    return queue.cancel(identifier) if action == "cancel" else queue.get(identifier)


@router.post("/lab")
async def lab(request: Request):
    key = os.getenv("CELLGEMMA_INFERENCE_TOKEN", "")
    header = request.headers.get("authorization", "")
    if not key or not hmac.compare_digest(header.encode(), ("Bearer " + key).encode()):
        raise HTTPException(401, "Unauthorized")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 1024:
            raise HTTPException(413, "Too large")
        data.extend(chunk)
    try:
        return await run_in_threadpool(dispatch, json.loads(data))
    except (TypeError, ValueError):
        raise HTTPException(400, "invalid_command") from None
    except LabError as exc:
        status = {"unknown_campaign": 404, "campaign_active": 409, "request_id_conflict": 409, "archive_full": 507}
        raise HTTPException(status.get(exc.code, 503), exc.code) from None


@asynccontextmanager
async def lifecycle(_):
    worker.start()
    research.start()
    try:
        yield
    finally:
        worker.close()
        research.close()


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifecycle)
app.include_router(router)
