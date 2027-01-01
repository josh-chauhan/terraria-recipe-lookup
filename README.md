# Terraria Recipe Lookup

Search Terraria items for their crafting recipes, uses, and ingredient trees.
Data comes from the [Official Terraria Wiki](https://terraria.wiki.gg)'s
structured **Cargo database** through its public `action=cargoquery` API.
Content is CC BY-NC-SA 4.0; this is an unofficial fan tool created by me, I am not affiliated
with Re-Logic.

**This project is intended to strengthen my ability to develop full stack applications and explore system design options. I attempted to use many industrial tools and conventions in making this.**

<u>Although many crafting recipe's are made public on the sites wiki, **my goal is to make the process of finding them a lot less time consuming and cluttered.**

**A responsive, light and easily used user interface was crucial in the creation of this site.**</u>

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system overview, technology
choices, trade-offs, and alternatives considered.

## Architecture and deployments

The hosted website and the optional Docker Compose setup use different
deployment paths:

1. **Structured wiki data:** [`scraper.py`](./scraper.py) queries the wiki's
   Cargo API and builds the local `terraria.db` SQLite dataset. This avoids
   depending on the layout of rendered wiki pages.
2. **Hosted website:** Vercel serves the Next.js frontend, which forwards API
   requests to the Flask backend hosted on Render. The Render service reads
   the checked-in SQLite dataset.
3. **Optional Docker Compose setup:** [`docker-compose.yml`](./docker-compose.yml)
   runs the Next.js frontend, Flask API, and PostgreSQL together. On first
   startup, [`migrate_sqlite_to_postgres.py`](./migrate_sqlite_to_postgres.py)
   imports the SQLite snapshot into a persistent PostgreSQL volume.

The current hosted path is **Vercel → Flask on Render → SQLite**. The optional
Compose path is **SQLite snapshot → PostgreSQL → Flask API → Next.js UI**.
On the hosted site, PostgreSQL is used only for accounts and starred items.

## Run the full app with Docker Compose

Docker Compose starts the Next.js frontend, Flask API, and PostgreSQL database.
On first start, the API imports the checked-in `terraria.db` SQLite dataset
into PostgreSQL. PostgreSQL data is stored in a named Docker volume, so it
survives container rebuilds and `docker compose down`.

```bash
docker compose up --build
```

Open http://localhost:3000. The API is available at http://localhost:5000.
Use `docker compose up --build -d` to run in the background, and
`docker compose logs -f` to follow the logs.

The default PostgreSQL password is intended for local development only. Before
deploying, create a `.env` file based on `.env.example` and set a strong,
unique `POSTGRES_PASSWORD`. Keep `.env` private; it is git-ignored.

Stop the stack without deleting the database:

```bash
docker compose down
```

`docker compose down -v` also deletes the PostgreSQL volume and its data. Use
that only when you explicitly want to reset the database.

### Refresh the PostgreSQL dataset

After updating `terraria.db` with `scraper.py`, rebuild the API image and
explicitly replace the PostgreSQL data:

```bash
docker compose build api
docker compose run --rm api python migrate_sqlite_to_postgres.py --replace
docker compose up -d api
```

The `--replace` option deletes the current item, recipe, and ingredient rows
before importing the updated SQLite dataset.

### Deploy the Compose stack

Deploy the repository to a Docker host that supports Docker Compose, set
`POSTGRES_PASSWORD` securely in the host environment or its private `.env`
file, and run `docker compose up --build -d`. Keep the named `postgres_data`
volume persistent and back it up. The app stays available while the remote
host is running; turning off your laptop does not stop a remote host.

## Run Flask locally without Docker

For the local SQLite setup, create and activate a Python environment, then
install requirements:

```bash
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

The API is available at http://localhost:5000/api/health. If `DATABASE_URL` or `PGHOST` is configured, the
Flask API uses PostgreSQL instead of the local SQLite file.

## Accounts and starred items

Visitors can sign in with email and password or Google, and star items.
[`accounts.py`](./accounts.py) stores users and stars in PostgreSQL and creates
its tables on first use. Passwords are stored only as scrypt hashes. Accounts
stay hidden until these backend environment variables are set:

| Variable | Value |
|---|---|
| `USERS_DATABASE_URL` | PostgreSQL URL for users and stars. Recipes keep coming from SQLite. Defaults to `DATABASE_URL` or `PGHOST`. |
| `SECRET_KEY` | Long random value that signs session cookies. Changing it signs everyone out. |
| `FRONTEND_URL` | Public site address, such as `https://terraria-recipe-lookup.vercel.app` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional. Enables Google sign-in. |

The hosted site keeps accounts on Supabase. In the Supabase dashboard, open
**Connect**, choose **Session pooler** (port 5432), and use that URL with
`?sslmode=require` added to the end as `USERS_DATABASE_URL`. Percent-encode any
special characters in the password. The direct connection is IPv6-only on the
free plan. The app turns on row-level security for its tables, so Supabase's
public API can't read them.

In the Google OAuth client, add `<FRONTEND_URL>/api/auth/google/callback` as an
authorized redirect URI.

Run the account tests against a throwaway PostgreSQL database:

```bash
TEST_DATABASE_URL=postgresql://... python -m unittest test_accounts
```

## Refresh the source dataset

Run the scraper to update `terraria.db` from the wiki:

```bash
python scraper.py
```

Then follow the PostgreSQL refresh steps above to import the updated data.

## Notes on the data

- Item/ingredient images load through the app's image proxy from the wiki's
  `Special:FilePath/<Item_Name>.png` endpoint. Some unusual names may not have
  an image; the UI hides a broken image in that case.
- Items can have multiple valid recipes, which appear as separate recipe cards.
- The ingredient tree limits depth (default 5, adjustable through `?depth=`
  on `/api/tree/<name>`) and total nodes to keep large trees manageable.
