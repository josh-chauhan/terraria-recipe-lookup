"""Run against a throwaway PostgreSQL: TEST_DATABASE_URL=... python -m unittest test_accounts"""

import os
import secrets
import unittest
import urllib.parse
from unittest import mock

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
if TEST_DATABASE_URL:
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("PGHOST", None)
    os.environ.update(
        USERS_DATABASE_URL=TEST_DATABASE_URL,
        SECRET_KEY="test",
        GOOGLE_CLIENT_ID="test",
        GOOGLE_CLIENT_SECRET="test",
    )

import accounts
from app import app

PASSWORD = "correct horse battery"


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not set")
class AccountsTest(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        self.email = f"{secrets.token_hex(8)}@example.com"

    def post(self, action, client=None, **overrides):
        body = {"email": self.email, "password": PASSWORD, **overrides}
        return (client or self.client).post(f"/api/auth/{action}", json=body)

    def user(self, client=None):
        return (client or self.client).get("/api/auth/me").json["user"]

    def google(self, client, state=None, **profile):
        start = client.get("/api/auth/google")
        query = urllib.parse.parse_qs(urllib.parse.urlparse(start.location).query)
        profile = {"sub": secrets.token_hex(8), "email": self.email, "email_verified": True, **profile}
        with mock.patch.object(accounts, "fetch_google_profile", return_value=profile):
            return client.get(
                "/api/auth/google/callback",
                query_string={"code": "x", "state": state or query["state"][0]},
            )

    def test_signup_login_logout(self):
        created = self.post("signup", email=self.email.upper())
        self.assertEqual(created.status_code, 201)
        cookie = created.headers["Set-Cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertEqual(self.user(), {"email": self.email})
        self.client.post("/api/auth/logout")
        self.assertIsNone(self.user())
        self.assertEqual(self.post("login", password="wrong password").status_code, 401)
        self.assertEqual(self.post("login").status_code, 200)
        self.assertEqual(self.post("signup").status_code, 409)
        with accounts.users_db() as conn:
            row = conn.execute(
                "SELECT password_hash FROM users WHERE email = %s", (self.email,)
            ).fetchone()
        self.assertTrue(row["password_hash"].startswith("scrypt:"))

    def test_rejects_bad_input(self):
        self.assertEqual(self.post("signup", password="short").status_code, 400)
        self.assertEqual(self.post("signup", email="nope").status_code, 400)
        self.assertEqual(self.post("signup", email=None).status_code, 400)
        form = self.client.post("/api/auth/login", data={"email": self.email, "password": PASSWORD})
        self.assertEqual(form.status_code, 415)

    def test_login_throttle(self):
        self.post("signup")
        for _ in range(accounts.MAX_LOGIN_FAILURES):
            self.assertEqual(self.post("login", password="wrong password").status_code, 401)
        self.assertEqual(self.post("login").status_code, 429)

    def test_stars_belong_to_one_user(self):
        self.assertEqual(self.client.get("/api/stars").status_code, 401)
        self.assertEqual(self.client.put("/api/stars/Zenith").status_code, 401)
        self.post("signup")
        for _ in range(2):
            self.assertEqual(self.client.put("/api/stars/Zenith").status_code, 204)
        self.assertEqual(self.client.put("/api/stars/Not%20An%20Item").status_code, 404)
        self.assertEqual([s["name"] for s in self.client.get("/api/stars").json], ["Zenith"])

        other = app.test_client()
        self.post("signup", other, email="other-" + self.email)
        self.assertEqual(other.get("/api/stars").json, [])
        other.delete("/api/stars/Zenith")
        self.assertEqual(len(self.client.get("/api/stars").json), 1)
        self.client.delete("/api/stars/Zenith")
        self.assertEqual(self.client.get("/api/stars").json, [])

    def test_google_sign_in(self):
        self.google(self.client, sub="g-" + self.email)
        self.assertEqual(self.user(), {"email": self.email})
        # The Google ID identifies the user even after their email changes.
        again = app.test_client()
        self.google(again, sub="g-" + self.email, email="new-" + self.email)
        self.assertEqual(self.user(again), {"email": self.email})

    def test_google_rejects_bad_state_and_unverified_email(self):
        self.assertIn("signin=failed", self.google(self.client, state="forged").location)
        self.assertIn("signin=failed", self.google(self.client, email_verified=False).location)
        self.assertIsNone(self.user())

    def test_google_owner_locks_out_password_squatter(self):
        self.post("signup")
        owner = app.test_client()
        self.google(owner)
        self.assertEqual(self.user(owner), {"email": self.email})
        self.assertIsNone(self.user())
        self.assertEqual(self.post("login").status_code, 401)

    def test_other_database_roles_see_no_rows(self):
        self.post("signup")
        self.client.put("/api/stars/Zenith")
        self.post("login", password="wrong password")
        with accounts.users_db() as conn:
            conn.execute("CREATE ROLE public_api_test")
            conn.execute("GRANT SELECT ON users, stars, login_failures TO public_api_test")
            conn.execute("SET LOCAL ROLE public_api_test")
            for table in ("users", "stars", "login_failures"):
                rows = conn.execute(f"SELECT * FROM {table}").fetchall()
                self.assertEqual(rows, [], table)
            conn.rollback()

    def test_disabled_without_secret_key(self):
        with mock.patch.dict(os.environ, {"SECRET_KEY": ""}):
            self.assertFalse(self.client.get("/api/auth/me").json["enabled"])
            self.assertEqual(self.post("signup").status_code, 503)
            self.assertEqual(self.client.get("/api/search?q=zenith").status_code, 200)


if __name__ == "__main__":
    unittest.main()
