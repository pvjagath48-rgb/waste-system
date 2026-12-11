# Plastic Waste Collection Monitoring System

GreenLoop is a responsive Flask application for coordinating plastic collection between community members, administrators, and waste collectors. Authentication, records, assignments, collection reports, and private image storage use Supabase directly; the application does not substitute sample records or a local database.

## What it does

- **Citizens:** Create an account, submit a pickup with type, estimated weight, address, optional map coordinates, photo and notes, then follow its status and collection history.
- **Administrators:** Review all requests, assign registered collectors, monitor actual collected weights, manage collector accounts, and export a date-filtered CSV report.
- **Collectors:** Sign in to view their assigned pickups and citizen contact/location details, start a collection, and record its actual weight with a confirmation photo.
- **Dashboards:** Role-specific statistics, recent requests, and a six-month collected-weight chart.
- **Access control:** Supabase Auth sessions are kept in HTTP-only cookies. Supabase Row Level Security policies control database and private image access independently of the Flask interface.

## Project layout

```text
.
├── app.py                  # Flask routes and Supabase REST/Auth integration
├── requirements.txt
├── .env.example            # Environment variable template
├── README.md
├── sql/
│   └── schema.sql          # Tables, indexes, triggers, RPC functions and RLS
├── templates/
│   └── index.html          # Responsive application shell
├── static/
│   ├── css/styles.css
│   └── js/app.js
└── tests/
    └── test_app.py
```

## Setup

### 1. Create a Supabase project

Create a project in [Supabase](https://supabase.com/), then open **Project Settings → API** and copy the project URL and publishable/anon key. The service-role key is needed only for the administrator feature that creates collector Auth accounts; keep it private.

### 2. Create the database objects and policies

Open **SQL Editor → New query**, paste all of [`sql/schema.sql`](sql/schema.sql), and run it. This creates the tables and profile trigger, restricted private storage buckets, role-specific RLS policies, and two atomic workflow functions:

- `assign_collection` validates the administrator and collector, assigns a pending request, and changes its status in one transaction.
- `complete_collection` validates the assigned collector, records the actual quantity and proof image, and marks the request collected in one transaction.

### 3. Configure authentication and environment

In **Authentication → Providers → Email**, enable email/password sign-in. For a local classroom demonstration, either turn off email confirmation or confirm new accounts using the email Supabase sends. In production, leave confirmation enabled and configure the Supabase site URL and redirect URLs for your deployed domain.

In PowerShell, create a virtual environment and local environment file:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Edit `.env`:

```dotenv
SUPABASE_URL=https://your-project-id.supabase.co
SUPABASE_ANON_KEY=your-publishable-or-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
COOKIE_SECURE=false
PORT=5000
FLASK_DEBUG=false
```

The service-role key must remain exclusively in this server-side environment file or hosting-provider secret settings. Never put it in `static/`, a template, or a public repository. `COOKIE_SECURE=false` is for local HTTP only; use `true` when the site is served over HTTPS.

### 4. Bootstrap the first administrator

First register a citizen account through the app and confirm its email if required. In Supabase SQL Editor, promote that account using its exact email:

```sql
update public.users
set role = 'admin'
where id = (
  select id from auth.users
  where lower(email) = lower('admin@example.com')
);
```

Confirm exactly one row was updated. Sign in again as that account. The administrator dashboard can create subsequent collector accounts; those accounts are confirmed by the server and receive the `collector` role. Citizen registration never accepts a role from the browser.

### 5. Run locally

```powershell
.\.venv\Scripts\Activate.ps1
python app.py
```

Open `http://127.0.0.1:5000`. Run the small local checks with:

```powershell
python -m unittest discover -s tests -v
```

The health endpoint at `/api/health` reports whether the Supabase URL and public key are configured. All operational API routes use Supabase and return an explicit setup error when configuration is missing.

## Deployment

Deploy to a Python web host such as Render, Railway, or an equivalent service. Use the repository root as the project root and configure:

- **Build command:** `pip install -r requirements.txt`
- **Start command:** `gunicorn app:app`
- **Environment:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `COOKIE_SECURE=true`
- **Supabase Auth site URL / redirect URL:** your deployed HTTPS origin

Set secrets through the host's environment-variable manager, not in source files. HTTPS is required in production so authentication cookies are sent only over secure connections. The service-role key is used only by the protected administrator endpoint for creating collector Auth users; ordinary app data operations use the signed-in user's access token and are additionally constrained by RLS.

## Data model

| Table | Purpose |
| --- | --- |
| `users` | Supabase Auth-linked profiles and trusted `citizen`, `admin`, or `collector` role |
| `collectors` | Collector team and vehicle details |
| `collection_requests` | Waste type, estimated kg, address/coordinates, optional photo and lifecycle status |
| `assignments` | One collector per request, including the assigning administrator and time |
| `collection_reports` | Actual collected kg, private proof image and collection time |

Uploaded images are stored in private Supabase Storage buckets. The Flask media route proxies authenticated reads, and the storage policies authorize each image owner, assigned collector, request owner, or administrator as appropriate.

### Request lifecycle

`pending → assigned → in_progress → collected`

Only an administrator can assign a pending request. Only its assigned collector can start and complete it. A completed report must include a positive actual weight and a proof image. Supabase validates these transitions and the caller's role even if the UI is bypassed.

## Notes

- The monthly chart reflects completed collection reports grouped by their collection date.
- The report export includes estimated and actual weights, request status, location, and submitted/collection timestamps. Admin exports are capped at 5,000 requests per download.
- Map pins are optional; entered collection addresses are required. OpenStreetMap links are shown when coordinates are supplied.
- Bootstrap, Bootstrap Icons, Chart.js, and web fonts are loaded from CDNs; an internet connection is needed for those UI assets.
- Supabase free-tier limits, email delivery configuration, and project-specific API quotas apply.
