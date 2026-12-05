import os
from typing import Any

import requests
from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SUPABASE_ANON_KEY = os.environ["SUPABASE_ANON_KEY"]
SUPABASE_SERVICE_ROLE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
APP_ENCRYPTION_KEY = os.environ["APP_ENCRYPTION_KEY"]
fernet = Fernet(APP_ENCRYPTION_KEY.encode())

app = FastAPI(title="IoT House Student Dashboard API", version="3.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict to the GitHub Pages domain before public production use.
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["*"],
)

class DashboardBody(BaseModel):
    blocks: list[dict[str, Any]] = Field(default_factory=list, max_length=50)

class AdafruitCredentials(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    key: str = Field(min_length=10, max_length=300)

class FeedValue(BaseModel):
    value: str | float | int


def supabase_headers(prefer: str | None = None) -> dict[str, str]:
    headers = {
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers


def current_user(authorization: str | None) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Please sign in first.")
    token = authorization.split(" ", 1)[1].strip()
    try:
        response = requests.get(
            f"{SUPABASE_URL}/auth/v1/user",
            headers={"apikey": SUPABASE_ANON_KEY, "Authorization": f"Bearer {token}"},
            timeout=15,
        )
        if response.status_code != 200:
            raise HTTPException(status_code=401, detail="Your session expired. Please sign in again.")
        return response.json()
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Authentication service unavailable: {exc}")


def db_request(method: str, path: str, **kwargs):
    try:
        response = requests.request(
            method, f"{SUPABASE_URL}/rest/v1/{path}",
            headers=supabase_headers(kwargs.pop("prefer", None)), timeout=20, **kwargs
        )
        if not response.ok:
            raise HTTPException(status_code=502, detail=f"Database error: {response.text[:400]}")
        return response.json() if response.content else []
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Database request failed: {exc}")


def get_student_row(user_id: str) -> dict:
    rows = db_request("GET", "student_dashboards", params={
        "user_id": f"eq.{user_id}", "select": "user_id,blocks,adafruit_username,adafruit_key_encrypted", "limit": "1"
    })
    if rows:
        return rows[0]
    created = db_request("POST", "student_dashboards", json={"user_id": user_id, "blocks": []}, prefer="return=representation")
    return created[0]


def save_student_row(user_id: str, values: dict) -> dict:
    result = db_request(
        "POST", "student_dashboards?on_conflict=user_id",
        json={"user_id": user_id, **values},
        prefer="resolution=merge-duplicates,return=representation",
    )
    return result[0] if result else {}


def adafruit_credentials(user_id: str) -> tuple[str, str]:
    row = get_student_row(user_id)
    username = row.get("adafruit_username")
    encrypted = row.get("adafruit_key_encrypted")
    if not username or not encrypted:
        raise HTTPException(status_code=400, detail="Connect your Adafruit IO account first.")
    try:
        key = fernet.decrypt(encrypted.encode()).decode()
    except (InvalidToken, ValueError):
        raise HTTPException(status_code=500, detail="Stored Adafruit credential could not be decrypted.")
    return username, key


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
    return {"message": "IoT House Student Dashboard API is running", "version": "3.0.0"}

@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/dashboard")
def get_dashboard(authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    row = get_student_row(user["id"])
    return {"blocks": row.get("blocks") or [], "adafruit_connected": bool(row.get("adafruit_username")),
            "adafruit_username": row.get("adafruit_username")}

@app.put("/dashboard")
def put_dashboard(body: DashboardBody, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    # Keep the accepted widget fields small and predictable.
    allowed_types = {"toggle", "button", "slider", "gauge", "indicator", "value", "chart"}
    cleaned = []
    for block in body.blocks:
        if block.get("type") not in allowed_types or not block.get("title") or not block.get("feed"):
            raise HTTPException(status_code=400, detail="One or more dashboard blocks are invalid.")
        cleaned.append({k: block.get(k) for k in ("id", "type", "title", "feed", "min", "max", "onValue", "offValue") if k in block})
    save_student_row(user["id"], {"blocks": cleaned})
    return {"status": "saved", "blocks": cleaned}

@app.post("/adafruit/connect")
def connect_adafruit(body: AdafruitCredentials, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    username = body.username.strip()
    key = body.key.strip()
    # Verify the key against the student's Adafruit account before storing it.
    aio_request("GET", username, key, "/feeds", params={"limit": 1})
    encrypted = fernet.encrypt(key.encode()).decode()
    save_student_row(user["id"], {"adafruit_username": username, "adafruit_key_encrypted": encrypted})
    return {"status": "connected", "username": username}

@app.delete("/adafruit/connect")
def disconnect_adafruit(authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    db_request("PATCH", f"student_dashboards?user_id=eq.{user['id']}", json={
        "adafruit_username": None, "adafruit_key_encrypted": None
    }, prefer="return=minimal")
    return {"status": "disconnected"}

@app.post("/feeds/{feed_key}/data")
def publish_feed_value(feed_key: str, body: FeedValue, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    username, key = adafruit_credentials(user["id"])
    result = aio_request("POST", username, key, f"/feeds/{feed_key}/data", json={"value": body.value})
    return {"status": "success", "data": result}

@app.get("/feeds/{feed_key}/data")
def get_feed_data(feed_key: str, limit: int = Query(default=30, ge=1, le=100), authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    username, key = adafruit_credentials(user["id"])
    return aio_request("GET", username, key, f"/feeds/{feed_key}/data", params={"limit": limit})
