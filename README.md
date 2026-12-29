# AMS by VSCodesLabs

An Appointment Management System from VSCodesLabs. Appointments, walk-ins, clients, billing with a credit cycle,
collections, offers, packages and memberships, messaging, attendance and analytics for appointment businesses, in one
multi-tenant product. Salons and salon groups are the first industry; clinics, law firms and consultants are next. One owner can run many branches; each branch sees
only its own data; every role gets a screen built for what they do all day.

**For the people who use it:** plain language everywhere, the common jobs in two or three taps (book, walk-in, bill,
collect), keyboard shortcuts at the desk, a phone-first "My day" for stylists, undo where it is safe, and an online booking
page customers can use without an account. See [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

**For the people who run it:** a PostgreSQL-enforced tenant boundary, double-booking that is impossible rather than unlikely,
an append-only ledger whose balances can always be re-derived, an audit trail, optional or required two-step sign-in
(authenticator app) for owners and managers, tested backups and restores. See
[docs/SECURITY.md](docs/SECURITY.md) and [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md).

## Stack

| Layer | Technology |
| --- | --- |
| Web | React 19, TypeScript (strict), Vite 7, Tailwind v4, Radix UI, TanStack Query, React Router 7, React Hook Form + Zod, Recharts |
| API | Node 24, Express 5, TypeScript, Kysely, Zod, Pino, Helmet, Argon2id, JOSE (JWT) |
| Data | PostgreSQL 17: row-level security, exclusion constraints, trigger-maintained balances, SQL migrations |
| Shared | `packages/shared`: Zod schemas, permission catalogue, status machine, money maths, DTO types (used by browser and API) |
| Tests | Vitest + Supertest (API), Playwright + axe-core (browser, accessibility, mobile) |
| Ops | Docker images, nginx, compose stack, backup/restore scripts, GitHub Actions |

## Try it in your browser (GitHub Codespaces)

Runs AMS against the staging database on Supabase, with nothing to install:

1. Once: add the staging app password as a Codespaces secret at
   [github.com/settings/codespaces](https://github.com/settings/codespaces): *New secret*, name `DB_APP_PASSWORD` (the
   `salon_app` password, as in the GitHub environment `staging`), repository access *ShantanuKyada/SaloonSaas*.
2. On the repository page: **Code → Codespaces → Create codespace on main**.
3. Wait for the set-up (a few minutes the first time). AMS starts by itself and opens in a new tab; sign in as
   `owner@glow.test` / `Welcome@2026`. If the tab does not open: *Ports* tab, globe icon next to *AMS*.

The codespace stops when idle; reopening it from **Code → Codespaces** restarts the app. Configuration:
`.devcontainer/`.

## Quick start (development)

Prerequisites: Node 24+, PostgreSQL 17 with a superuser you can use locally.

```bash
npm install
cp .env.example .env            # then edit: set the database passwords and generate the three secrets (see comments)
npm run db:setup                # creates the owner and app roles and the databases (needs DATABASE_SUPERUSER_URL)
npm run db:migrate              # applies the SQL migrations
npm run db:seed                 # demo salon "Glow Salon Group": two branches, a team, 6 months of realistic history
npm run dev                     # API :4000, worker, web http://localhost:5173
```

### Database in Docker

You do not have to install PostgreSQL: a development database runs in Docker (`docker-compose.dev.yml`, PostgreSQL 17,
listening on `127.0.0.1:5433` only). It also helps when an installed PostgreSQL cannot be used, for example when the operating
system refuses to load one of its extension files. Docker Desktop must be running.

```bash
# in .env: put a long random password in DEV_DB_SUPERUSER_PASSWORD, and use port 5433 in every database URL
# (the superuser one as postgres://postgres:<that password>@localhost:5433/postgres); .env.example explains it
npm run db:docker:up            # starts the database and waits until it is healthy
npm run db:setup && npm run db:migrate && npm run db:seed
npm run dev
```

`npm run db:docker:down` stops it; the data is kept in a Docker volume (`docker compose -f docker-compose.dev.yml down -v`
deletes it too). The demo history is generated relative to the day you seed, so re-run `npm run db:reset && npm run db:seed`
when dashboards and reports start to look empty.

Sign in at <http://localhost:5173> with any of these (password `Welcome@2026`):

| Role | Sign-in | Lands on |
| --- | --- | --- |
| Owner | `owner@glow.test` | Business dashboard (all branches) |
| Branch manager | `manager.rajkot@glow.test`, `manager.ahmedabad@glow.test` | Today at the salon |
| Receptionist | `reception.rajkot@glow.test`, `reception.ahmedabad@glow.test` | Front desk |
| Stylist | `rahul@glow.test`, `priya@glow.test` | My day (phone view) |
| Platform admin (VSCodesLabs, the developer: sees every screen, including ones still in development; works inside a salon in support mode) | `admin@ams.test` | Platform (all salons) |

Two-step sign-in is off for the demo accounts; try it under *Account security* (the account button, top right). If a demo
account is ever locked out of it, `USER_EMAIL=owner@glow.test npm run user:reset-2fa -w @salon/api` switches it off.

Customers can book at <http://localhost:5173/book/glow>. API documentation (OpenAPI) is at
<http://localhost:4000/api/docs>. Messages are written to the server log in development (`NOTIFICATIONS_MODE=console`).

## Everyday commands

| Command | What it does |
| --- | --- |
| `npm run dev` | API + worker + web with reload |
| `npm run typecheck` | TypeScript for every package and the end-to-end tests |
| `npm test` | Unit and API integration tests (needs the local PostgreSQL; builds an isolated `salon_test` database) |
| `npm run test:e2e` | Browser tests against the running stack (see below) |
| `npm run build` | Production build of shared, API and web |
| `npm run db:reset` | Development only: wipe and re-migrate the dev database |
| `npm run db:erd -w @salon/api` | Regenerate `docs/ERD.md` from the live schema |

### End-to-end tests

```bash
npm run db:reset && npm run db:seed          # the tests expect the demo data
RATE_LIMIT_MULTIPLIER=50                     # add to .env: the tests sign in many times from one address
npm run test:e2e                             # Playwright starts the API and web servers if they are not running
# use the Chrome you already have instead of downloading Playwright's browser:
E2E_BROWSER_CHANNEL=chrome npm run test:e2e
```

The suite creates its own customers and bookings with unique names, restores anything it changes (settings, templates,
working hours) and retires the staff it adds, so it can be run repeatedly. Run it against a throwaway database, not production.
Walk-in tests skip themselves when nobody is free (for example, when the salon is closed at the time you run them).

## Repository layout

```
apps/api         Express API, worker, SQL migrations, seed (TypeScript)
apps/web         React single-page app
packages/shared  Schemas, permissions, status machine, money helpers shared by both
e2e              Playwright tests (flows, roles, mobile, accessibility)
deploy           Dockerfiles, compose stack, nginx, backup and restore scripts
docs             Architecture, decisions, ERD, security, deployment, backup, readiness, user guide
```

## Documentation

| Document | For |
| --- | --- |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Owners, managers, receptionists and stylists: how to do the daily jobs |
| [docs/WHATSAPP_SETUP.md](docs/WHATSAPP_SETUP.md) | Automatic WhatsApp, email and SMS messages: what you need to do on Meta's side and in AMS by VSCodesLabs |
| [docs/DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) | For the developer (VSCodesLabs): work inside any salon, and test and release screens |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system is built and why |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Assumptions and trade-offs not obvious from the code |
| [docs/ERD.md](docs/ERD.md) | Generated entity-relationship diagrams and where each integrity rule is enforced |
| [docs/SECURITY.md](docs/SECURITY.md) | Controls, threat model, operating checklist and known limitations |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Configuration, first deployment, TLS, upgrades, monitoring |
| [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md) | RPO/RTO, nightly backups, restore drills, disaster checklist |
| [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) | What was verified, with evidence, and what is still open |

## Deploying

```bash
cp deploy/.env.example deploy/.env       # fill in every value
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Full instructions (TLS, managed PostgreSQL, upgrades, backups) are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
