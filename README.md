# Golden Box server setup

Golden Box is a static HTML application backed by Vercel serverless routes and TiDB Cloud. The database schema is in [`schema.sql`](./schema.sql). The API uses the existing `golden_box` database and does not expose SQL credentials to the browser.

## 1. Prepare TiDB

Run `schema.sql` in the TiDB Cloud SQL Editor for the `golden-box-prod` cluster in `eu-central-1`. The script creates missing tables and seeds an `app_users` row with `id='owner'`, `display_name='FRANK ABBAN'`, `staff_id='867615'`, `role='owner'`, `setup_required=1`, and `password_hash=NULL`, plus financial defaults, app profile, and the account-number sequence. It is safe to run again and does not reset a password after setup.

TiDB disables `CHECK` enforcement by default. The backend validates account numbers, positive monetary inputs, buffer ranges, and dates regardless. If your TiDB Cloud SQL user is allowed to change the cluster variable and you want SQL-level checks enforced too, run `SET GLOBAL tidb_enable_check_constraint = ON` before applying the schema.

The schema also adds contribution mode and Mobile Money detail columns to `contributions` and `archive_contributions`. Re-run `schema.sql` before deploying this version; the `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migrations keep existing rows and default them to `CASH`. The API can still bootstrap and accept Cash contributions against the legacy columns, but Mobile Money writes return `503 SCHEMA_MIGRATION_REQUIRED` until the migration has been applied.

## 2. Configure Vercel

Add these **server-side** environment variables to the Vercel project (Production, Preview, and Development as appropriate):

- `TIDB_HOST`: the connection host shown for `golden-box-prod` in TiDB Cloud. Use its public endpoint; do not use a browser-visible value.
- `TIDB_PORT`: `4000` unless the TiDB Cloud connection details specify otherwise.
- `TIDB_USER`: the TiDB SQL user.
- `TIDB_PASSWORD`: that SQL user’s password.
- `TIDB_DATABASE`: `golden_box`.
- `TIDB_CA` (optional): TiDB cluster CA certificate contents if the connection details require a custom CA.
- `SESSION_SECRET`: a newly generated random secret with at least 32 characters. Generate one with `openssl rand -base64 48` and keep it private.
- `SESSION_IDLE_WARNING_MINUTES` (optional): minutes before idle logout when the autosave warning appears. Defaults to `13`.
- `SESSION_IDLE_TIMEOUT_MINUTES` (optional): total inactivity minutes before logout. Defaults to `15` and must be greater than the warning value (maximum `120`).

Make sure the TiDB Cloud public endpoint is enabled and its network access list permits connections from the Vercel deployment. Use an approved static egress path if your cluster requires fixed source IPs.

Alternatively, set `DATABASE_URL` to the TiDB connection URI with database path `/golden_box`; the pool still enforces TLS 1.2 or newer and certificate verification. Do not set both forms unless you intend `DATABASE_URL` to take precedence. Never add these values to HTML, checked-in files, or `NEXT_PUBLIC_*` variables.

Deploy the repository as a Vercel project with the repository root as the project root. Install dependencies with `npm install`; `vercel.json` rewrites `/api/*` requests to the concrete `api/router.js` serverless function, which forwards the original route to `api/[...path].js`. This explicit function entry keeps authentication and all existing route authorization in the shared backend handler. The service worker keeps `/api/*` out of its static cache.

## 3. Initialize and check the service

Replace `https://YOUR-VERCEL-DOMAIN` below with the deployed origin. Owner setup is permitted only while the seeded `owner` row has `setup_required = 1` and no password hash. It sets a scrypt password hash and clears the setup flag. Store the returned cookie securely; it is HttpOnly and expires after seven days.

```sh
curl -i 'https://YOUR-VERCEL-DOMAIN/api/health'

curl -i -c cookies.txt \
  -H 'Content-Type: application/json' \
  -d '{"password":"REPLACE-WITH-A-UNIQUE-PASSWORD-AT-LEAST-12-CHARS"}' \
  'https://YOUR-VERCEL-DOMAIN/api/auth/setup-owner'

curl -i -b cookies.txt 'https://YOUR-VERCEL-DOMAIN/api/auth/me'
curl -i -b cookies.txt 'https://YOUR-VERCEL-DOMAIN/api/bootstrap'
```

For subsequent owner sign-in, use username `owner` and the password selected during setup:

```sh
curl -i -c cookies.txt \
  -H 'Content-Type: application/json' \
  -d '{"username":"owner","password":"YOUR-OWNER-PASSWORD"}' \
  'https://YOUR-VERCEL-DOMAIN/api/auth/login'
```

In a browser, open the deployed site, select **First-time owner setup**, set the owner password, and confirm that the dashboard loads. Register a member and check that their account number is `22011020` followed by five digits. Record a contribution, issue a loan, add a repayment, reload the page, and confirm the records remain. The service worker may serve the app shell offline, but API-backed sign-in and writes require a network connection.

Members continue to sign in with their registered full name and staff ID, as in the existing product flow. This is an identity check rather than a member password; deployments that require stronger member authentication should add a member password setup/reset flow before opening access beyond the savings group.

## API routes

The catch-all handler implements health, auth/session, bootstrap, members, contributions, loans/tranches/repayments and requests, settings, profile, deleted-record restore, archives, and owner-only `migrate-local`. All writes use server-side role checks and parameterized SQL. Session cookies are signed, HttpOnly, Secure, and SameSite=Lax. Database traffic uses verified TLS. Monetary amounts and rates are stored as `DECIMAL(12,2)`. Repayment bounds, persisted interest/principal allocations, and archive interest shares are calculated by the API in integer cents; browser calculations are display-only and do not authorize or persist transactions.

New member account numbers use the `22011020XXXXX` format, where the five-digit suffix is generated with Node's cryptographic random source and shuffled to avoid identical or sequential digits. The database has a unique index and format check. Runtime startup migrates legacy member account numbers in place while retaining each stable member ID, so contributions, loans, requests, repayments, interest shares, and archive relationships stay linked. `GET /api/members/by-account/:accountNumber` validates the format, enforces member ownership, and returns profile, balances, contributions, loans/top-ups, requests, repayments, interest shares, take-home amounts, archives, and transaction history. Monetary records retain foreign keys to `members.id`; supplied account numbers are verified against those IDs before contribution or loan creation.

`POST /api/migrate-local` imports a JSON body shaped as `{ "data": <contents of localStorage key gb6> }`. It is owner-only. The browser reads `gb6` only after the user chooses the explicit import action; it is never used to validate credentials or as the live data source. The API uses idempotent inserts and uniqueness constraints to skip records already imported. Keep the browser’s local data until the import count and resulting statements have been reviewed.

Contribution records use `contribution_mode` (`CASH` or `MOBILE_MONEY`) with nullable `momo_network`, `momo_phone`, and `momo_transaction_id`. `POST /api/contributions` creates records, `POST /api/contributions/:id/corrections` records authorized corrections, and `GET /api/contributions` plus `/api/bootstrap` return the payment details. Cash writes always clear all Mobile Money fields.

The seeded owner may also sign in with `{"name":"FRANK ABBAN","staff_id":"867615","password":"..."}` after setup. Do not insert a plain-text password into SQL. Invalid owner passwords return `401`; attempts before initial setup return `428`; non-owner mutation attempts return `403`; malformed amounts or dates return `400`; overpayments return `400` or `409`. Successful writes are followed by a fresh `/api/bootstrap` read in the UI. Repayment bounds and interest-first allocation are calculated by the API in integer cents. January close computes closed loans and interest shares from database rows inside its transaction; client-supplied share values are ignored.

`npm test` runs contribution, role, loan-request, and autosave validation tests plus optional TiDB integration checks. Runtime startup creates `app_sessions` and `session_autosaves` if needed; they are also included in `schema.sql`. Session idle expiry and revocation are checked against TiDB on every authenticated API request. Only explicit user activity renews the server-side idle expiry; background app requests do not. The UI saves in-progress form values (never password fields) per authenticated user before the warning and offers recovery after sign-in. To run the autosave integration test, set `TIDB_TEST_DATABASE_URL` to a disposable database with `schema.sql` applied and `TEST_SESSION_SECRET` to a temporary 32-character-or-longer secret; test users and session records are removed afterward.

The **Demo and data** settings card provides `POST /api/demo/load` and `POST /api/demo/reset`. Both routes require an active authenticated `owner` account; other roles receive `403` and unauthenticated callers receive `401`. Loaded sample rows are tracked by batch in `demo_data_records`, and the reset removes only tracked demo rows. Existing untagged members are reused without claiming or deleting them, and any sample member or loan that has acquired non-sample references is retained. The local `gb6` import flow is separate and is not changed by demo reset. For TiDB integration coverage, configure the same disposable test database variables documented above; the demo integration test verifies owner access, idempotent loading, and preservation of an untagged contribution.
