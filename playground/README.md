# System Design Lab (playground)

A local learning app: 13 lessons, each with **Read → Try it → Check yourself**, plus the full
System Design Primer at `/primer/` and a live Docker lab with real servers.

## Run

```bash
cd system-design-mastery/playground
npm install        # first time only
npm start          # → http://localhost:3000
```

The primer is served from `../../system-design-primer` (a sibling clone of
https://github.com/donnemartin/system-design-primer). Without it, `/primer/` returns 404 and
everything else still works.

## Live infrastructure (Docker)

Every lesson has a 🐳 Live lab that runs on real containers. They need Docker Desktop running
("Engine running"). Start the stack from any live lab's "Start the Docker stack" button, or by hand:

```bash
cd infra
cp .env.example .env           # optional: change credentials/ports (defaults work without it)
docker compose up -d --build
docker compose logs -f lb      # watch Nginx route requests live
docker compose down            # stop everything (add -v to also delete the Postgres data volume)
```

| Service | Address (localhost only) | What it is |
|---|---|---|
| `lb` | http://localhost:8080 | Nginx load balancer in front of app1–app3 (refresh `/` to watch it rotate) |
| `edge` | http://localhost:8081 | Nginx CDN-style cache in front of `lb` (`X-Cache-Status` header) |
| `app1`–`app3` | via `lb` | Node.js app servers (build: `infra/app`) |
| `redis` / `redis-replica` | localhost:6379 / :6380 | Redis primary and its replica |
| `db` | localhost:5432 | Postgres 17, data in the `sdlab_pgdata` volume |

### Postgres credentials

Credentials and ports live in `infra/.env` (copied from the committed `infra/.env.example`, which is
what new users get). `infra/.env` is git-ignored so local changes stay local; if it's missing,
`docker-compose.yml` falls back to the same defaults.

| Setting | Default |
|---|---|
| Host / port | `localhost` / `5432` (`POSTGRES_PORT`) |
| User | `lab` (`POSTGRES_USER`) |
| Password | `lab_password` (`POSTGRES_PASSWORD`) |
| Database | `lab` (`POSTGRES_DB`) |

Connect with any client, for example `psql -h localhost -U lab -d lab`, or DBeaver/pgAdmin with the
values above. Tables (created automatically by the app containers): `products` (1,000 rows),
`users_idx` / `users_noidx` (200,000 rows each, with and without an index on `email`), `counters`,
`urls`.

If you change the user/password after the first start, recreate the data volume so Postgres
re-initialises: `docker compose down -v && docker compose up -d`. These are local development
credentials; every port binds to 127.0.0.1 and isn't reachable from other machines.

## Layout

- `server.ts`: HTTP server. API for the four repo examples (imported from the sibling folders),
  static files, and `/primer/`.
- `live.ts`: drives Docker Compose and sends real traffic through Nginx (`/api/live/*`).
- `infra/`: compose file, app container, Nginx config (regenerated when you switch algorithms), DB seed.
- `public/`: the app shell (`app.js`, `lib.js`, `app.css`) and one file per lesson in `public/lessons/`
  (see `public/lessons/README.md` for the lesson format).
