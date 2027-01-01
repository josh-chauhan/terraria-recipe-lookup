"""
User accounts: email/password and Google sign-in, stored in PostgreSQL.

Recipes can stay in SQLite; only users and their stars need a database that
survives restarts. Accounts are switched off until SECRET_KEY and a PostgreSQL
connection are configured, so the recipe lookup works without them.
"""

import os
import re
import secrets
import urllib.parse

import requests
from flask import Blueprint, jsonify, redirect, request, session
from werkzeug.security import check_password_hash, generate_password_hash

FRONTEND_URL = os.environ.get("FRONTEND_URL", "http://localhost:3000").rstrip("/")
GOOGLE_REDIRECT_URI = FRONTEND_URL + "/api/auth/google/callback"

MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_LENGTH = 256
MAX_LOGIN_FAILURES = 10  # per email, within 15 minutes

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    google_sub TEXT UNIQUE,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stars (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, item_name)
);

CREATE TABLE IF NOT EXISTS login_failures (
    email TEXT NOT NULL,
    failed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_login_failures_email ON login_failures(email, failed_at);

-- Supabase can expose public tables through its web API. With RLS on and no
-- policies, only the owner (this app) can read or write them.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE stars ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_failures ENABLE ROW LEVEL SECURITY;
"""

# Checked when an email has no password, so response time doesn't reveal that.
DUMMY_HASH = generate_password_hash(secrets.token_hex())

bp = Blueprint("accounts", __name__, url_prefix="/api")
schema_ready = False


def users_db_url():
    return os.environ.get("USERS_DATABASE_URL") or os.environ.get("DATABASE_URL")


def accounts_enabled():
    return bool(
        os.environ.get("SECRET_KEY") and (users_db_url() or os.environ.get("PGHOST"))
    )


def google_enabled():
    return bool(
        os.environ.get("GOOGLE_CLIENT_ID") and os.environ.get("GOOGLE_CLIENT_SECRET")
    )


def users_db():
    """Connection for a `with` block: commits on success, always closes."""
    global schema_ready
    import psycopg
    from psycopg.rows import dict_row

    # An empty URL makes psycopg read the PG* environment variables.
    conn = psycopg.connect(users_db_url() or "", row_factory=dict_row)
    if not schema_ready:
        try:
            # The lock stops two workers from creating the tables at once.
            conn.execute("SELECT pg_advisory_xact_lock(727274)")
            conn.execute(SCHEMA)
            conn.commit()
        except Exception:
            conn.close()
            raise
        schema_ready = True
    return conn


def sign_in(user):
    session.clear()
    session.permanent = True
    session["user_id"] = user["id"]
    session["version"] = user["session_version"]


def current_user(conn):
    if "user_id" not in session:
        return None
    return conn.execute(
        "SELECT id, email FROM users WHERE id = %s AND session_version = %s",
        (session["user_id"], session.get("version")),
    ).fetchone()


def error(message, status):
    return jsonify({"error": message}), status


def read_credentials():
    # get_json() rejects non-JSON bodies, which also blocks cross-site form posts.
    data = request.get_json()
    if not isinstance(data, dict):
        return None
    email, password = data.get("email"), data.get("password")
    if not isinstance(email, str) or not isinstance(password, str):
        return None
    email = email.strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^@\s\x00]+@[^@\s\x00]+\.[^@\s\x00]+", email):
        return None
    if len(password) > MAX_PASSWORD_LENGTH:
        return None
    return email, password


@bp.before_request
def require_accounts():
    if not accounts_enabled() and request.endpoint != "accounts.me":
        return error("Accounts are not available.", 503)


@bp.after_request
def never_cache(response):
    response.headers["Cache-Control"] = "no-store"
    return response


@bp.route("/auth/me")
def me():
    if not accounts_enabled():
        return jsonify({"enabled": False, "google": False, "user": None})
    user = None
    if "user_id" in session:
        with users_db() as conn:
            user = current_user(conn)
    return jsonify(
        {
            "enabled": True,
            "google": google_enabled(),
            "user": {"email": user["email"]} if user else None,
        }
    )


@bp.route("/auth/signup", methods=["POST"])
def signup():
    credentials = read_credentials()
    if not credentials:
        return error("Enter a valid email and password.", 400)
    email, password = credentials
    if len(password) < MIN_PASSWORD_LENGTH:
        return error(f"Use at least {MIN_PASSWORD_LENGTH} characters for your password.", 400)

    with users_db() as conn:
        user = conn.execute(
            "INSERT INTO users (email, password_hash) VALUES (%s, %s) "
            "ON CONFLICT (email) DO NOTHING RETURNING id, email, session_version",
            (email, generate_password_hash(password)),
        ).fetchone()
    if not user:
        return error("An account with that email already exists. Try signing in.", 409)
    sign_in(user)
    return jsonify({"user": {"email": user["email"]}}), 201


@bp.route("/auth/login", methods=["POST"])
def login():
    credentials = read_credentials()
    if not credentials:
        return error("Enter a valid email and password.", 400)
    email, password = credentials

    with users_db() as conn:
        # shortcut: limits guesses per email, not per IP; add IP limits if bots spray many emails
        conn.execute("DELETE FROM login_failures WHERE failed_at < now() - interval '15 minutes'")
        failures = conn.execute(
            "SELECT COUNT(*) AS n FROM login_failures WHERE email = %s", (email,)
        ).fetchone()["n"]
        if failures >= MAX_LOGIN_FAILURES:
            return error("Too many attempts. Try again in 15 minutes.", 429)

        user = conn.execute(
            "SELECT id, email, password_hash, session_version FROM users WHERE email = %s",
            (email,),
        ).fetchone()
        stored_hash = (user and user["password_hash"]) or DUMMY_HASH
        if not check_password_hash(stored_hash, password) or not user:
            conn.execute("INSERT INTO login_failures (email) VALUES (%s)", (email,))
            return error(
                "Wrong email or password. If you have used Google before, continue with Google.",
                401,
            )
        conn.execute("DELETE FROM login_failures WHERE email = %s", (email,))
    sign_in(user)
    return jsonify({"user": {"email": user["email"]}})


@bp.route("/auth/logout", methods=["POST"])
def logout():
    session.clear()
    return "", 204


@bp.route("/auth/google")
def google_start():
    if not google_enabled():
        return error("Google sign-in is not available.", 503)
    session["google_state"] = secrets.token_urlsafe(32)
    query = urllib.parse.urlencode(
        {
            "client_id": os.environ["GOOGLE_CLIENT_ID"],
            "redirect_uri": GOOGLE_REDIRECT_URI,
            "response_type": "code",
            "scope": "openid email",
            "state": session["google_state"],
        }
    )
    return redirect("https://accounts.google.com/o/oauth2/v2/auth?" + query)


def fetch_google_profile(code):
    token = requests.post(
        "https://oauth2.googleapis.com/token",
        data={
            "code": code,
            "client_id": os.environ["GOOGLE_CLIENT_ID"],
            "client_secret": os.environ["GOOGLE_CLIENT_SECRET"],
            "redirect_uri": GOOGLE_REDIRECT_URI,
            "grant_type": "authorization_code",
        },
        timeout=10,
    )
    token.raise_for_status()
    profile = requests.get(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": "Bearer " + token.json()["access_token"]},
        timeout=10,
    )
    profile.raise_for_status()
    return profile.json()


@bp.route("/auth/google/callback")
def google_callback():
    failed = redirect(FRONTEND_URL + "/?signin=failed")
    expected_state = session.pop("google_state", None)
    state, code = request.args.get("state", ""), request.args.get("code")
    if (
        not google_enabled()
        or not expected_state
        or not code
        or not secrets.compare_digest(expected_state.encode(), state.encode())
    ):
        return failed
    try:
        profile = fetch_google_profile(code)
        google_sub, email = profile["sub"], profile["email"].strip().lower()
    except (requests.RequestException, KeyError, ValueError):
        return failed
    if profile.get("email_verified") is not True:
        return failed

    with users_db() as conn:
        user = conn.execute(
            "SELECT id, session_version FROM users WHERE google_sub = %s", (google_sub,)
        ).fetchone()
        if not user:
            # Password sign-ups don't prove who owns the email, but Google does. Taking over
            # the account drops its password and sessions, so nobody who signed up with
            # someone else's email keeps access.
            user = conn.execute(
                "INSERT INTO users (email, google_sub) VALUES (%s, %s) "
                "ON CONFLICT (email) DO UPDATE SET google_sub = EXCLUDED.google_sub, "
                "password_hash = NULL, session_version = users.session_version + 1 "
                "RETURNING id, session_version",
                (email, google_sub),
            ).fetchone()
    sign_in(user)
    return redirect(FRONTEND_URL + "/")
