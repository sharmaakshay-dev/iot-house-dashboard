# IoT House Dashboard Builder v2

A student-friendly dashboard builder for Adafruit IO feeds.

## Supported block types
- Toggle: publish configurable ON/OFF values
- Momentary button: publish a configured value
- Slider: publish a numeric value
- Gauge: read and display the latest numeric value
- Indicator: read latest value and show its status
- Value: display latest feed value
- Line chart: display recent numeric feed history

These are custom website widgets that read/write Adafruit IO feeds using the Adafruit IO REST API. They are not Adafruit-hosted dashboard blocks. Each widget requires an existing Adafruit IO feed. Feed keys (not MQTT topics) are entered in the builder.

## Deploy backend
Deploy `backend/` as a FastAPI service. Set environment variables:
- `AIO_USERNAME`
- `AIO_KEY`

The backend exposes:
- `POST /feeds/{feed_key}/data` with JSON `{"value":"ON"}`
- `GET /feeds/{feed_key}/data?limit=30`

## Deploy dashboard
Publish the contents of `dashboard/` on GitHub Pages. In `dashboard/script.js`, set `API_BASE_URL` to the deployed backend URL.

## Student workflow
1. Create a feed in Adafruit IO.
2. Add a block in the website.
3. Choose its widget type and enter its feed key.
4. Save. The block configuration is stored in that browser's local storage.
5. Remove or edit blocks from the card controls.

## Important
- A widget does not create an Adafruit IO feed automatically.
- Slider/gauge/chart feeds should contain numeric values.
- Toggle/button feeds can use text values such as ON/OFF.
- The ESP32 MQTT topic format remains `<username>/feeds/<feed-key>`.
- The chart refreshes periodically and reads recent feed history.
- The sample is a classroom prototype and intentionally has no user authentication.
