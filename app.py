import csv
import io
import logging
import os
import re
import uuid
from datetime import datetime, timezone
from functools import wraps
from urllib.parse import quote

import requests
from dotenv import load_dotenv
from flask import Flask, Response, g, jsonify, make_response, render_template, request
from werkzeug.exceptions import HTTPException

load_dotenv()

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 6 * 1024 * 1024
app.config["JSON_SORT_KEYS"] = False

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
ALLOWED_WASTE_TYPES = {"PET bottles", "Plastic bags", "Packaging", "Mixed plastics", "Other"}
ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}


class APIError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _supabase_request(method, path, *, token=None, service_role=False, params=None, payload=None, headers=None, raw=False):
    if not SUPABASE_URL or not SUPABASE_ANON_KEY:
        raise APIError("Supabase is not configured. Copy .env.example to .env and add your project URL and anon key.", 503)

    key = SUPABASE_SERVICE_ROLE_KEY if service_role else SUPABASE_ANON_KEY
    if service_role and not key:
        raise APIError("Set SUPABASE_SERVICE_ROLE_KEY to enable administrator account management.", 503)

    request_headers = {"apikey": key, "Authorization": "Bearer " + (token or key)}
    if headers:
        request_headers.update(headers)
    if payload is not None and "Content-Type" not in request_headers:
        request_headers["Content-Type"] = "application/json"

    try:
        result = requests.request(
            method,
            SUPABASE_URL + path,
            headers=request_headers,
            params=params,
            json=payload if payload is not None and "Content-Type" not in (headers or {}) else None,
            data=payload if payload is not None and "Content-Type" in (headers or {}) else None,
            timeout=25,
        )
    except requests.RequestException as exc:
        app.logger.exception("Supabase request failed")
        raise APIError("Could not reach Supabase. Check the project URL and network connection.", 502) from exc

    if not result.ok:
        try:
            body = result.json()
            message = body.get("msg") or body.get("message") or body.get("error_description") or body.get("error") or "Supabase request failed."
        except ValueError:
            message = "Supabase request failed."
        app.logger.warning("Supabase returned HTTP %s: %s", result.status_code, message)
        status = result.status_code if 400 <= result.status_code < 500 else 502
        raise APIError(message, status)
    if raw:
        return result
    if not result.content:
        return None
    try:
        return result.json()
    except ValueError as exc:
        raise APIError("Supabase returned an unexpected response.", 502) from exc


def _query(table, token, params):
    return _supabase_request("GET", "/rest/v1/" + table, token=token, params=params) or []


def _profile(user_id, token):
    rows = _query("users", token, {
        "id": "eq." + user_id,
        "select": "id,full_name,phone,role,created_at",
        "limit": "1",
    })
    return rows[0] if rows else None


def _set_auth_cookies(response, auth):
    options = {
        "httponly": True,
        "secure": COOKIE_SECURE,
        "samesite": "Lax",
        "path": "/",
    }
    response.set_cookie("pw_access", auth.get("access_token", ""), max_age=auth.get("expires_in", 3600), **options)
    response.set_cookie("pw_refresh", auth.get("refresh_token", ""), max_age=60 * 60 * 24 * 30, **options)
    return response


def _clear_auth_cookies(response):
    for name in ("pw_access", "pw_refresh"):
        response.delete_cookie(name, path="/", secure=COOKIE_SECURE, httponly=True, samesite="Lax")
    return response


def _get_authenticated_profile():
    access_token = request.cookies.get("pw_access")
    if not access_token:
        raise APIError("Please sign in to continue.", 401)

    try:
        auth_user = _supabase_request("GET", "/auth/v1/user", token=access_token)
    except APIError as exc:
        refresh_token = request.cookies.get("pw_refresh")
        if exc.status != 401 or not refresh_token:
            g.clear_auth_cookies = True
            raise APIError("Your session has expired. Please sign in again.", 401) from exc
        try:
            refreshed = _supabase_request(
                "POST",
                "/auth/v1/token",
                payload={"refresh_token": refresh_token},
                params={"grant_type": "refresh_token"},
            )
        except APIError as refresh_error:
            g.clear_auth_cookies = True
            raise APIError("Your session has expired. Please sign in again.", 401) from refresh_error
        g.refreshed_auth = refreshed
        access_token = refreshed["access_token"]
        auth_user = _supabase_request("GET", "/auth/v1/user", token=access_token)

    profile = _profile(auth_user["id"], access_token)
    if not profile:
        raise APIError("Your profile is not ready yet. Please try signing in again.", 403)
    g.user = profile
    g.auth_user = auth_user
    g.access_token = access_token
    return profile


def require_user(*roles):
    def decorate(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            profile = _get_authenticated_profile()
            if roles and profile["role"] not in roles:
                raise APIError("You do not have permission to perform this action.", 403)
            return view(*args, **kwargs)
        return wrapped
    return decorate


def _json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise APIError("Please submit a valid form.")
    return body


def _image_url(bucket, path):
    if not path:
        return None
    encoded_path = "/".join(quote(part, safe="") for part in path.split("/"))
    return "/media/{}/{}".format(bucket, encoded_path)


def _request_image_fields(rows):
    for row in rows:
        row["image_url"] = _image_url("collection-images", row.get("image_path"))
    return rows


def _report_image_fields(rows):
    for row in rows:
        row["confirmation_image_url"] = _image_url("confirmation-images", row.get("confirmation_image_path"))
    return rows


def _parse_quantity(value, field_name):
    try:
        quantity = float(value)
    except (TypeError, ValueError):
        raise APIError("{} must be a number greater than zero.".format(field_name))
    if not 0 < quantity <= 100000:
        raise APIError("{} must be between 0 and 100,000 kg.".format(field_name))
    return round(quantity, 2)


def _parse_location(body):
    address = str(body.get("address", "")).strip()
    if not address or len(address) > 400:
        raise APIError("Enter a collection address (up to 400 characters).")
    latitude = body.get("latitude")
    longitude = body.get("longitude")
    if latitude in (None, "") and longitude in (None, ""):
        return address, None, None
    try:
        latitude, longitude = float(latitude), float(longitude)
    except (TypeError, ValueError):
        raise APIError("Location coordinates must be valid numbers.")
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        raise APIError("Location coordinates are outside the valid range.")
    return address, latitude, longitude


@app.after_request
def refresh_session_cookie(response):
    auth = getattr(g, "refreshed_auth", None)
    if auth:
        _set_auth_cookies(response, auth)
    elif getattr(g, "clear_auth_cookies", False):
        _clear_auth_cookies(response)
    return response


@app.errorhandler(APIError)
def handle_api_error(error):
    return jsonify({"error": error.message}), error.status


@app.errorhandler(413)
def handle_file_too_large(_error):
    return jsonify({"error": "The image is too large. Choose a file smaller than 5 MB."}), 413


@app.errorhandler(HTTPException)
def handle_http_error(error):
    if request.path.startswith("/api/") or request.path.startswith("/media/"):
        return jsonify({"error": error.description}), error.code
    return error


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "supabase_configured": bool(SUPABASE_URL and SUPABASE_ANON_KEY)})


@app.post("/api/auth/register")
def register():
    body = _json_body()
    full_name = str(body.get("full_name", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    password = body.get("password", "")
    phone = str(body.get("phone", "")).strip()
    if not full_name or len(full_name) > 100:
        raise APIError("Enter your name (up to 100 characters).")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise APIError("Enter a valid email address.")
    if not isinstance(password, str) or len(password) < 8:
        raise APIError("Your password must be at least 8 characters.")
    if len(phone) > 30:
        raise APIError("Phone number must be 30 characters or fewer.")

    auth = _supabase_request(
        "POST",
        "/auth/v1/signup",
        payload={"email": email, "password": password, "data": {"full_name": full_name, "phone": phone}},
    )
    if auth.get("access_token"):
        response = jsonify({"message": "Your account is ready.", "user": _profile(auth["user"]["id"], auth["access_token"])})
        return _set_auth_cookies(response, auth), 201
    return jsonify({"message": "Account created. Check your email to confirm your address, then sign in."}), 201


@app.post("/api/auth/login")
def login():
    body = _json_body()
    email = str(body.get("email", "")).strip().lower()
    password = body.get("password", "")
    if not email or not isinstance(password, str) or not password:
        raise APIError("Enter your email and password.")
    auth = _supabase_request(
        "POST",
        "/auth/v1/token",
        params={"grant_type": "password"},
        payload={"email": email, "password": password},
    )
    profile = _profile(auth["user"]["id"], auth["access_token"])
    if not profile:
        raise APIError("Your profile is not ready yet. Contact your administrator.", 403)
    response = jsonify({"user": profile})
    return _set_auth_cookies(response, auth)


@app.post("/api/auth/logout")
def logout():
    response = jsonify({"message": "Signed out."})
    access_token = request.cookies.get("pw_access")
    if access_token and SUPABASE_URL and SUPABASE_ANON_KEY:
        try:
            _supabase_request("POST", "/auth/v1/logout", token=access_token)
        except APIError as exc:
            response = jsonify({"error": "Your local session was cleared, but Supabase sign-out could not be confirmed: " + exc.message})
            response.status_code = exc.status
    return _clear_auth_cookies(response)


@app.get("/api/auth/me")
@require_user()
def me():
    return jsonify({"user": g.user})


@app.post("/api/upload")
@require_user("citizen", "collector")
def upload_image():
    image = request.files.get("image")
    if not image or not image.filename:
        raise APIError("Choose an image to upload.")
    if image.mimetype not in ALLOWED_IMAGE_TYPES:
        raise APIError("Use a JPG, PNG or WebP image.")
    content = image.read(5 * 1024 * 1024 + 1)
    if not content or len(content) > 5 * 1024 * 1024:
        raise APIError("Choose an image smaller than 5 MB.")

    bucket = "collection-images" if g.user["role"] == "citizen" else "confirmation-images"
    extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[image.mimetype]
    object_path = "{}/{}.{}".format(g.user["id"], uuid.uuid4().hex, extension)
    encoded_path = "/".join(quote(part, safe="") for part in object_path.split("/"))
    _supabase_request(
        "POST",
        "/storage/v1/object/{}/{}".format(bucket, encoded_path),
        token=g.access_token,
        payload=content,
        headers={"Content-Type": image.mimetype, "x-upsert": "false"},
    )
    return jsonify({"path": object_path, "url": _image_url(bucket, object_path)}), 201


@app.get("/media/<bucket>/<path:object_path>")
@require_user()
def get_media(bucket, object_path):
    if bucket not in {"collection-images", "confirmation-images"}:
        raise APIError("Image not found.", 404)
    encoded_path = "/".join(quote(part, safe="") for part in object_path.split("/"))
    result = _supabase_request(
        "GET",
        "/storage/v1/object/{}/{}".format(bucket, encoded_path),
        token=g.access_token,
        raw=True,
    )
    response = make_response(result.content)
    response.headers["Content-Type"] = result.headers.get("Content-Type", "application/octet-stream")
    response.headers["Cache-Control"] = "private, max-age=300"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.post("/api/requests")
@require_user("citizen")
def create_request():
    body = _json_body()
    waste_type = str(body.get("waste_type", "")).strip()
    if waste_type not in ALLOWED_WASTE_TYPES:
        raise APIError("Choose a valid waste type.")
    quantity = _parse_quantity(body.get("quantity_kg"), "Estimated quantity")
    address, latitude, longitude = _parse_location(body)
    notes = str(body.get("notes", "")).strip()
    if len(notes) > 1000:
        raise APIError("Notes must be 1,000 characters or fewer.")
    image_path = body.get("image_path")
    if image_path and not str(image_path).startswith(g.user["id"] + "/"):
        raise APIError("The uploaded image does not belong to your account.", 403)
    rows = _supabase_request("POST", "/rest/v1/collection_requests", token=g.access_token, payload={
        "user_id": g.user["id"],
        "waste_type": waste_type,
        "quantity_kg": quantity,
        "address": address,
        "latitude": latitude,
        "longitude": longitude,
        "notes": notes or None,
        "image_path": image_path or None,
        "status": "pending",
    }, headers={"Prefer": "return=representation"})
    return jsonify({"request": _request_image_fields(rows)[0]}), 201


@app.post("/api/requests/<request_id>/start")
@require_user("collector")
def start_collection(request_id):
    rows = _supabase_request("PATCH", "/rest/v1/collection_requests", token=g.access_token, params={
        "id": "eq." + request_id,
        "status": "eq.assigned",
    }, payload={"status": "in_progress"}, headers={"Prefer": "return=representation"})
    if not rows:
        raise APIError("This request is not assigned to you or has already started.", 409)
    return jsonify({"message": "Collection marked in progress."})


@app.post("/api/requests/<request_id>/complete")
@require_user("collector")
def complete_collection(request_id):
    body = _json_body()
    quantity = _parse_quantity(body.get("collected_quantity_kg"), "Collected quantity")
    image_path = body.get("confirmation_image_path")
    if not isinstance(image_path, str) or not image_path.startswith(g.user["id"] + "/"):
        raise APIError("Upload a collection confirmation image before completing this request.")
    _supabase_request(
        "POST",
        "/rest/v1/rpc/complete_collection",
        token=g.access_token,
        payload={
            "p_request_id": request_id,
            "p_collected_quantity_kg": quantity,
            "p_confirmation_image_path": image_path,
        },
    )
    return jsonify({"message": "Collection completed and recorded."})


@app.post("/api/admin/assignments")
@require_user("admin")
def assign_collector():
    body = _json_body()
    request_id = str(body.get("request_id", "")).strip()
    collector_id = str(body.get("collector_id", "")).strip()
    try:
        uuid.UUID(request_id)
        uuid.UUID(collector_id)
    except ValueError:
        raise APIError("Choose a valid collection request and collector.")
    _supabase_request(
        "POST",
        "/rest/v1/rpc/assign_collection",
        token=g.access_token,
        payload={"p_request_id": request_id, "p_collector_id": collector_id},
    )
    return jsonify({"message": "Collector assigned successfully."})


@app.post("/api/admin/collectors")
@require_user("admin")
def create_collector():
    body = _json_body()
    full_name = str(body.get("full_name", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    password = body.get("password", "")
    phone = str(body.get("phone", "")).strip()
    vehicle = str(body.get("vehicle", "")).strip()
    if not full_name or len(full_name) > 100:
        raise APIError("Enter the collector's name.")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise APIError("Enter a valid collector email address.")
    if not isinstance(password, str) or len(password) < 8:
        raise APIError("Set an initial password of at least 8 characters.")
    if len(phone) > 30 or len(vehicle) > 80:
        raise APIError("Phone or vehicle details are too long.")

    auth = _supabase_request("POST", "/auth/v1/admin/users", service_role=True, payload={
        "email": email,
        "password": password,
        "email_confirm": True,
        "user_metadata": {"full_name": full_name, "phone": phone},
    })
    user_id = auth["id"]
    try:
        _supabase_request("PATCH", "/rest/v1/users", service_role=True, params={"id": "eq." + user_id}, payload={
            "role": "collector",
            "full_name": full_name,
            "phone": phone or None,
        })
        _supabase_request("POST", "/rest/v1/collectors", service_role=True, payload={
            "id": user_id,
            "vehicle_details": vehicle or None,
        })
    except APIError as setup_error:
        try:
            _supabase_request("DELETE", "/auth/v1/admin/users/" + user_id, service_role=True)
        except APIError as cleanup_error:
            app.logger.exception("Collector profile cleanup failed for auth user %s", user_id)
            raise APIError("Collector setup failed and the new login could not be removed. Contact your Supabase administrator before retrying.", 502) from cleanup_error
        raise APIError("Collector setup failed; the incomplete login was removed. Check the database schema and retry. " + setup_error.message, 502) from setup_error
    return jsonify({"message": "Collector account created.", "collector": {"id": user_id, "full_name": full_name, "phone": phone, "vehicle_details": vehicle}}), 201


@app.get("/api/reports.csv")
@require_user("admin")
def download_report():
    start = request.args.get("start")
    end = request.args.get("end")
    params = {"select": "id,user_id,waste_type,quantity_kg,address,status,created_at", "order": "created_at.desc", "limit": "5000"}
    if start:
        params["created_at"] = "gte." + start
    rows = _query("collection_requests", g.access_token, params)
    if end:
        rows = [row for row in rows if row.get("created_at", "")[:10] <= end]

    user_ids = sorted({row["user_id"] for row in rows if row.get("user_id")})
    profiles = {}
    if user_ids:
        users = _query("users", g.access_token, {
            "id": "in.({})".format(",".join(user_ids)),
            "select": "id,full_name",
            "limit": "5000",
        })
        profiles = {profile["id"]: profile["full_name"] for profile in users}

    request_ids = [row["id"] for row in rows]
    reports = {}
    if request_ids:
        report_rows = _query("collection_reports", g.access_token, {
            "request_id": "in.({})".format(",".join(request_ids)),
            "select": "request_id,collected_quantity_kg,collected_at",
            "limit": "5000",
        })
        reports = {report["request_id"]: report for report in report_rows}

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Request ID", "Citizen", "Waste type", "Estimated kg", "Collected kg", "Address", "Status", "Submitted", "Collected"])
    for row in rows:
        report = reports.get(row["id"], {})
        citizen_name = profiles.get(row["user_id"], "")
        address = row["address"]
        if isinstance(citizen_name, str) and citizen_name[:1] in ("=", "+", "-", "@"):
            citizen_name = "'" + citizen_name
        if isinstance(address, str) and address[:1] in ("=", "+", "-", "@"):
            address = "'" + address
        writer.writerow([
            row["id"], citizen_name, row["waste_type"], row["quantity_kg"],
            report.get("collected_quantity_kg", ""), address, row["status"],
            row.get("created_at", ""), report.get("collected_at", ""),
        ])
    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": 'attachment; filename="plastic-collection-report.csv"'},
    )


@app.get("/api/dashboard")
@require_user()
def dashboard():
    role = g.user["role"]
    token = g.access_token
    users = []
    collectors = []
    assignments = []
    if role == "admin":
        requests_data = _query("collection_requests", token, {
            "select": "*", "order": "created_at.desc", "limit": "1000",
        })
        users = _query("users", token, {
            "select": "id,full_name,phone,role,created_at", "order": "full_name.asc", "limit": "1000",
        })
        collectors = _query("collectors", token, {
            "select": "id,vehicle_details,users(full_name,phone)", "limit": "1000",
        })
        assignments = _query("assignments", token, {
            "select": "request_id,collector_id,assigned_at", "limit": "1000",
        })
    elif role == "collector":
        assignments = _query("assignments", token, {
            "collector_id": "eq." + g.user["id"],
            "select": "request_id,collector_id,assigned_at",
            "limit": "1000",
        })
        request_ids = [assignment["request_id"] for assignment in assignments]
        requests_data = _query("collection_requests", token, {
            "id": "in.({})".format(",".join(request_ids)) if request_ids else "eq.00000000-0000-0000-0000-000000000000",
            "select": "*", "order": "created_at.desc", "limit": "1000",
        })
        citizen_ids = sorted({row["user_id"] for row in requests_data if row.get("user_id")})
        citizen_profiles = _query("users", token, {
            "id": "in.({})".format(",".join(citizen_ids)) if citizen_ids else "eq.00000000-0000-0000-0000-000000000000",
            "select": "id,full_name,phone",
            "limit": "1000",
        })
        citizen_map = {profile["id"]: profile for profile in citizen_profiles}
        for row in requests_data:
            row["citizen"] = citizen_map.get(row.get("user_id"), {})
    else:
        requests_data = _query("collection_requests", token, {
            "user_id": "eq." + g.user["id"],
            "select": "*", "order": "created_at.desc", "limit": "1000",
        })

    request_ids = {row["id"] for row in requests_data}
    reports = _query("collection_reports", token, {
        "select": "id,request_id,collected_quantity_kg,collected_at,confirmation_image_path,collector_id",
        "order": "collected_at.desc",
        "limit": "1000",
    })
    if role == "admin":
        user_map = {user["id"]: user for user in users}
        collector_map = {collector["id"]: collector for collector in collectors}
        assignment_map = {assignment["request_id"]: assignment for assignment in assignments}
        for row in requests_data:
            row["citizen"] = user_map.get(row.get("user_id"), {})
            assignment = assignment_map.get(row["id"])
            row["collector"] = collector_map.get(assignment["collector_id"], {}) if assignment else {}
    elif role == "collector":
        assignment_map = {assignment["request_id"]: assignment for assignment in assignments}
        for row in requests_data:
            row["assigned_at"] = assignment_map.get(row["id"], {}).get("assigned_at")

    requests_data = _request_image_fields(requests_data)
    reports = _report_image_fields(reports)
    if role != "admin":
        reports = [report for report in reports if report["request_id"] in request_ids]

    report_by_request = {report["request_id"]: report for report in reports}
    for row in requests_data:
        report = report_by_request.get(row["id"])
        row["collected_quantity_kg"] = report["collected_quantity_kg"] if report else None
        row["confirmation_image_url"] = report["confirmation_image_url"] if report else None

    completed = sum(1 for row in requests_data if row["status"] == "collected")
    total_kg = round(sum(float(report["collected_quantity_kg"]) for report in reports), 2)
    now = datetime.now(timezone.utc)
    month_labels = []
    month_values = []
    for offset in range(5, -1, -1):
        index = now.year * 12 + now.month - 1 - offset
        year, month = divmod(index, 12)
        month += 1
        month_labels.append(datetime(year, month, 1).strftime("%b"))
        month_values.append(0)
    for report in reports:
        try:
            collected_at = datetime.fromisoformat(report["collected_at"].replace("Z", "+00:00"))
            index = now.year * 12 + now.month - 1 - (collected_at.year * 12 + collected_at.month - 1)
            if 0 <= index < 6:
                month_values[5 - index] += float(report["collected_quantity_kg"])
        except (KeyError, ValueError):
            continue
    recent = sorted(requests_data, key=lambda row: row.get("created_at", ""), reverse=True)[:6]
    return jsonify({
        "user": g.user,
        "requests": requests_data,
        "reports": reports,
        "collectors": collectors,
        "recent": recent,
        "metrics": {
            "total_requests": len(requests_data) if role != "admin" else len(requests_data),
            "pending_requests": sum(1 for row in requests_data if row["status"] == "pending"),
            "completed_collections": completed,
            "total_collected_kg": total_kg,
            "total_users": sum(1 for user in users if user["role"] == "citizen") if role == "admin" else None,
            "total_collectors": len(collectors) if role == "admin" else None,
        },
        "chart": {"labels": month_labels, "values": [round(value, 2) for value in month_values]},
    })


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=os.getenv("FLASK_DEBUG", "false").lower() == "true")
