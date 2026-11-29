import os
import requests
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(title="IoT House Adafruit IO API")

# Classroom prototype: permissive CORS. Restrict to your GitHub Pages origin later if desired.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

AIO_USERNAME = os.environ["AIO_USERNAME"]
AIO_KEY = os.environ["AIO_KEY"]
AIO_BASE = f"https://io.adafruit.com/api/v2/{AIO_USERNAME}"

class FeedValue(BaseModel):
    value: str | float | int

def aio_request(method: str, path: str, **kwargs):
    try:
        response = requests.request(
            method,
            f"{AIO_BASE}{path}",
            headers={"X-AIO-Key": AIO_KEY},
            timeout=15,
            **kwargs,
        )
        response.raise_for_status()
        return response.json() if response.content else {}
    except requests.HTTPError as exc:
        detail = exc.response.text[:500] if exc.response is not None else str(exc)
        raise HTTPException(status_code=502, detail=f"Adafruit IO error: {detail}")
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Adafruit IO request failed: {exc}")

@app.get("/")
def root():
    return {"message": "IoT House API is running"}

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/feeds/{feed_key}/data")
def publish_feed_value(feed_key: str, body: FeedValue):
    # feed_key is the Adafruit IO feed key, e.g. led-control
    result = aio_request("POST", f"/feeds/{feed_key}/data", json={"value": body.value})
    return {"status": "success", "data": result}

@app.get("/feeds/{feed_key}/data")
def get_feed_data(feed_key: str, limit: int = 30):
    if limit < 1 or limit > 100:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 100")
    result = aio_request("GET", f"/feeds/{feed_key}/data", params={"limit": limit})
    return result
