import os
import re
import uuid
from typing import Any

import requests
from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SUPABASE_SERVICE_ROLE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
APP_ENCRYPTION_KEY = os.environ["APP_ENCRYPTION_KEY"]
fernet = Fernet(APP_ENCRYPTION_KEY.encode())

app = FastAPI(title="IoT House Student Dashboard API", version="3.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

class StudentBody(BaseModel):
    username: str = Field(min_length=3, max_length=30)

class DashboardBody(BaseModel):
    blocks: list[dict[str, Any]] = Field(default_factory=list, max_length=50)

class AdafruitCredentials(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    key: str = Field(min_length=10, max_length=300)

class FeedValue(BaseModel):
    value: str | float | int

def normalize_username(value: str) -> str:
    username = value.strip().lower()
    if not re.fullmatch(r"[a-z0-9_-]{3,30}", username):
        raise HTTPException(status_code=400, detail="Username must be 3–30 characters using letters, numbers, underscores or hyphens.")
    return username

def db_headers(prefer: str | None = None):
    headers = {
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers

def db_request(method: str, path: str, **kwargs):
    prefer = kwargs.pop("prefer", None)
    try:
        response = requests.request(
            method, f"{SUPABASE_URL}/rest/v1/{path}",
            headers=db_headers(prefer), timeout=20, **kwargs
        )
        if not response.ok:
            raise HTTPException(status_code=502, detail=f"Database error: {response.text[:400]}")
        return response.json() if response.content else []
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Database request failed: {exc}")

def student_id(username: str) -> str:
    # Stable UUID lets us retain the existing user_id primary key.
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "iot-house-student:" + username))

def get_student_row(username: str, create: bool = False) -> dict:
    rows = db_request("GET", "student_dashboards", params={
        "username": f"eq.{username}",
        "select": "user_id,username,blocks,adafruit_username,adafruit_key_encrypted",
        "limit": "1"
    })
    if rows:
        return rows[0]
    if not create:
        raise HTTPException(status_code=404, detail="Student username not found. Create the dashboard first.")
    created = db_request("POST", "student_dashboards",
        json={"user_id": student_id(username), "username": username, "blocks": []},
        prefer="return=representation")
    return created[0]

def save_student_row(username: str, values: dict):
    row = get_student_row(username, create=True)
    db_request("PATCH", f"student_dashboards?username=eq.{username}",
        json=values, prefer="return=minimal")
    return row

def adafruit_credentials(username: str) -> tuple[str, str]:
    row = get_student_row(username)
    aio_username = row.get("adafruit_username")
    encrypted = row.get("adafruit_key_encrypted")
    if not aio_username or not encrypted:
        raise HTTPException(status_code=400, detail="Connect your Adafruit IO account first.")
    try:
        key = fernet.decrypt(encrypted.encode()).decode()
    except (InvalidToken, ValueError):
        raise HTTPException(status_code=500, detail="Stored Adafruit credential could not be decrypted.")
    return aio_username, key

def aio_request(method: str, username: str, key: str, path: str, **kwargs):
    try:
        response = requests.request(
            method, f"https://io.adafruit.com/api/v2/{username}{path}",
            headers={"X-AIO-Key": key}, timeout=15, **kwargs
        )
        if response.status_code == 401:
            raise HTTPException(status_code=400, detail="Adafruit IO rejected these credentials.")
        if not response.ok:
            raise HTTPException(status_code=502, detail=f"Adafruit IO error: {response.text[:400]}")
        return response.json() if response.content else {}
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Adafruit IO request failed: {exc}")

@app.get("/")
def root():
    return {"message": "IoT House Username Dashboard API", "version": "3.1.0"}

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/students")
def create_student(body: StudentBody):
    username = normalize_username(body.username)
    rows = db_request("GET", "student_dashboards", params={
        "username": f"eq.{username}", "select": "username", "limit": "1"
    })
    if rows:
        return {"status": "exists", "username": username}
    db_request("POST", "student_dashboards",
        json={"user_id": student_id(username), "username": username, "blocks": []},
        prefer="return=minimal")
    return {"status": "created", "username": username}

@app.get("/students/{username}/dashboard")
def get_dashboard(username: str):
    username = normalize_username(username)
    row = get_student_row(username)
    return {"username": username, "blocks": row.get("blocks") or [],
            "adafruit_connected": bool(row.get("adafruit_username")),
            "adafruit_username": row.get("adafruit_username")}

@app.put("/students/{username}/dashboard")
def put_dashboard(username: str, body: DashboardBody):
    username = normalize_username(username)
    get_student_row(username, create=True)
    allowed_types = {"toggle", "button", "slider", "gauge", "indicator", "value", "chart"}
    cleaned = []
    for block in body.blocks:
        if block.get("type") not in allowed_types or not block.get("title") or not block.get("feed"):
            raise HTTPException(status_code=400, detail="One or more dashboard blocks are invalid.")
        cleaned.append({k: block.get(k) for k in ("id", "type", "title", "feed", "min", "max", "onValue", "offValue") if k in block})
    save_student_row(username, {"blocks": cleaned})
    return {"status": "saved", "blocks": cleaned}

@app.post("/students/{username}/adafruit/connect")
def connect_adafruit(username: str, body: AdafruitCredentials):
    username = normalize_username(username)
    get_student_row(username, create=True)
    aio_username, key = body.username.strip(), body.key.strip()
    aio_request("GET", aio_username, key, "/feeds", params={"limit": 1})
    encrypted = fernet.encrypt(key.encode()).decode()
    save_student_row(username, {"adafruit_username": aio_username, "adafruit_key_encrypted": encrypted})
    return {"status": "connected", "username": aio_username}

@app.delete("/students/{username}/adafruit/connect")
def disconnect_adafruit(username: str):
    username = normalize_username(username)
    get_student_row(username)
    save_student_row(username, {"adafruit_username": None, "adafruit_key_encrypted": None})
    return {"status": "disconnected"}

@app.post("/students/{username}/feeds/{feed_key}/data")
def publish_feed_value(username: str, feed_key: str, body: FeedValue):
    username = normalize_username(username)
    aio_username, key = adafruit_credentials(username)
    result = aio_request("POST", aio_username, key, f"/feeds/{feed_key}/data", json={"value": body.value})
    return {"status": "success", "data": result}

@app.get("/students/{username}/feeds/{feed_key}/data")
def get_feed_data(username: str, feed_key: str, limit: int = Query(default=30, ge=1, le=100)):
    username = normalize_username(username)
    aio_username, key = adafruit_credentials(username)
    return aio_request("GET", aio_username, key, f"/feeds/{feed_key}/data", params={"limit": limit})
