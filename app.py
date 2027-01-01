#!/usr/bin/env python3
"""
Flask backend for the Terraria Recipe Lookup app.

Reads from the local terraria.db SQLite file (built by scraper.py) and
exposes a small JSON API consumed by the Next.js frontend.
"""

import os
import sqlite3
import urllib.parse

import requests
from flask import Flask, Response, jsonify, request

import accounts

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "terraria.db")
WIKI_FILE_PATH = "https://terraria.wiki.gg/wiki/Special:FilePath/" # Renowned wiki for the game, common grounds for info of the game on the web
WIKI_IMAGE_HEADERS = {
    "User-Agent": "TerrariaRecipeLookup/1.0 (personal/educational project)" # Passes requester as personal project use to the Wiki
}

app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.environ.get("SECRET_KEY"),
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=accounts.FRONTEND_URL.startswith("https://"),
    # Only send the cookie when it changes, never on cacheable responses like images.
    SESSION_REFRESH_EACH_REQUEST=False,
)


def get_db():
    if os.environ.get("DATABASE_URL") or os.environ.get("PGHOST"):
        import psycopg
        from psycopg.rows import dict_row

        database_url = os.environ.get("DATABASE_URL")
        if database_url:
            return psycopg.connect(database_url, row_factory=dict_row)
        return psycopg.connect(row_factory=dict_row)

    if not os.path.exists(DB_PATH):
        raise RuntimeError(
            "terraria.db not found. Run `python scraper.py` first to build the database."
        )
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def execute_query(conn, query, parameters=()):
    """Execute a query using placeholders supported by the active database."""
    if not isinstance(conn, sqlite3.Connection):
        query = query.replace("?", "%s")
    return conn.execute(query, parameters)


def image_url(item_name):
    """
    Return a same-origin URL so the frontend can load wiki sprites through
    the app's image proxy, including when the wiki blocks cross-origin images.
    """
    filename = item_name.replace(" ", "_") + ".png"
    return "/api/image/" + urllib.parse.quote(filename, safe="")


def format_coins(copper):
    """
    Format a total-copper-coin value the way Terraria displays currency:
    1 Platinum = 100 Gold = 10,000 Silver = 1,000,000 Copper.
    """
    if not copper:
        return None
    platinum, remainder = divmod(copper, 1_000_000)
    gold, remainder = divmod(remainder, 10_000)
    silver, copper_rem = divmod(remainder, 100)
    parts = []
    if platinum:
        parts.append(f"{platinum} Platinum")
    if gold:
        parts.append(f"{gold} Gold")
    if silver:
        parts.append(f"{silver} Silver")
    if copper_rem or not parts:
        parts.append(f"{copper_rem} Copper")
    return " ".join(parts)


def fetch_recipes_for(conn, name):
    """All recipe rows that craft `name`, each with its ingredient list."""
    recipe_rows = execute_query(
        conn,
        "SELECT id, result_amount, station FROM recipes WHERE result_name = ?",
        (name,),
    ).fetchall()
    recipes = []
    for r in recipe_rows:
        ing_rows = execute_query(
            conn,
            "SELECT ingredient_name, amount FROM recipe_ingredients WHERE recipe_id = ?",
            (r["id"],),
        ).fetchall()
        recipes.append(
            {
                "station": r["station"],
                "result_amount": r["result_amount"],
                "ingredients": [
                    {
                        "name": i["ingredient_name"],
                        "amount": i["amount"],
                        "image": image_url(i["ingredient_name"]),
                    }
                    for i in ing_rows
                ],
            }
        )
    return recipes


def fetch_used_in(conn, name):
    rows = execute_query(
        conn,
        "SELECT DISTINCT r.result_name, r.result_amount, r.station "
        "FROM recipes r JOIN recipe_ingredients ri ON ri.recipe_id = r.id "
        "WHERE ri.ingredient_name = ? ORDER BY r.result_name",
        (name,),
    ).fetchall()
    return [
        {
            "name": r["result_name"],
            "amount": r["result_amount"],
            "station": r["station"],
            "image": image_url(r["result_name"]),
        }
        for r in rows
    ]


@app.route("/api/image/<path:filename>")
def proxy_image(filename):
    if (
        filename.startswith("/")
        or "\\" in filename
        or any(part in {".", ".."} for part in filename.split("/"))
        or not filename.lower().endswith((".png", ".gif"))
    ):
        return jsonify({"error": "Invalid image filename."}), 400

    encoded_filename = urllib.parse.quote(filename, safe="")
    upstream = requests.get(
        WIKI_FILE_PATH + encoded_filename,
        headers=WIKI_IMAGE_HEADERS,
        timeout=20,
    )
    return Response(
        upstream.content,
        status=upstream.status_code,
        content_type=upstream.headers.get("Content-Type", "application/octet-stream"),
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.route("/api/health")
def health():
    conn = get_db()
    try:
        execute_query(conn, "SELECT 1").fetchone()
    finally:
        conn.close()
    return jsonify({"status": "ok"}), 200, {"Cache-Control": "no-store"}


@app.route("/api/search")
def search():
    q = request.args.get("q", "").strip()
    try:
        limit = min(int(request.args.get("limit", 20)), 50)
    except ValueError:
        limit = 20
    if not q:
        return jsonify([])

    conn = get_db()
    rows = execute_query(
        conn,
        "SELECT name, type FROM items WHERE LOWER(name) LIKE LOWER(?) "
        "ORDER BY CASE WHEN LOWER(name) LIKE LOWER(?) THEN 0 ELSE 1 END, LENGTH(name) "
        "LIMIT ?",
        (f"%{q}%", f"{q}%", limit),
    ).fetchall()
    conn.close()

    return jsonify(
        [{"name": r["name"], "type": r["type"], "image": image_url(r["name"])} for r in rows]
    )


@app.route("/api/item/<path:name>")
def item_detail(name):
    conn = get_db()
    item = execute_query(conn, "SELECT * FROM items WHERE name = ?", (name,)).fetchone()

    recipes = fetch_recipes_for(conn, name)
    if not item and not recipes:
        conn.close()
        return jsonify({"error": f'"{name}" was not found.'}), 404

    result = {
        "name": name,
        "type": item["type"] if item else None,
        "rarity": item["rarity"] if item else None,
        "sell_value": format_coins(item["sell_copper"]) if item else None,
        "research": item["research"] if item else None,
        "image": image_url(name),
        "recipes": recipes,
        "used_in": fetch_used_in(conn, name),
    }
    conn.close()
    return jsonify(result)


@app.route("/api/tree/<path:name>")
def item_tree(name):
    try:
        max_depth = min(int(request.args.get("depth", 5)), 8)
    except ValueError:
        max_depth = 5

    conn = get_db()
    budget = [1500]  # hard cap on total nodes so huge trees (e.g. Zenith) don't blow up

    def build(item_name, ancestors):
        node = {"name": item_name, "image": image_url(item_name)}
        budget[0] -= 1

        if item_name in ancestors:
            node["circular"] = True
            return node
        if len(ancestors) >= max_depth or budget[0] <= 0:
            node["truncated"] = True
            return node

        recipes = fetch_recipes_for(conn, item_name)
        if not recipes:
            node["base_material"] = True
            return node

        new_ancestors = ancestors | {item_name}
        node["recipes"] = [
            {
                "station": r["station"],
                "result_amount": r["result_amount"],
                "ingredients": [
                    {**build(ing["name"], new_ancestors), "amount": ing["amount"]}
                    for ing in r["ingredients"]
                ],
            }
            for r in recipes
        ]
        return node

    tree = build(name, frozenset())
    conn.close()
    return jsonify(tree)


@accounts.bp.route("/stars")
def list_stars():
    with accounts.users_db() as conn:
        user = accounts.current_user(conn)
        if not user:
            return accounts.error("Sign in to see your starred items.", 401)
        rows = conn.execute(
            "SELECT item_name FROM stars WHERE user_id = %s ORDER BY created_at DESC",
            (user["id"],),
        ).fetchall()
    return jsonify(
        [{"name": r["item_name"], "image": image_url(r["item_name"])} for r in rows]
    )


@accounts.bp.route("/stars/<path:name>", methods=["PUT", "DELETE"])
def change_star(name):
    with accounts.users_db() as users_conn:
        user = accounts.current_user(users_conn)
        if not user:
            return accounts.error("Sign in to star items.", 401)
        if request.method == "DELETE":
            users_conn.execute(
                "DELETE FROM stars WHERE user_id = %s AND item_name = %s", (user["id"], name)
            )
            return "", 204

        conn = get_db()
        try:
            known = execute_query(
                conn,
                "SELECT 1 FROM items WHERE name = ? "
                "UNION SELECT 1 FROM recipes WHERE result_name = ?",
                (name, name),
            ).fetchone()
        finally:
            conn.close()
        if not known:
            return accounts.error(f'"{name}" was not found.', 404)
        users_conn.execute(
            "INSERT INTO stars (user_id, item_name) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (user["id"], name),
        )
    return "", 204


app.register_blueprint(accounts.bp)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)
