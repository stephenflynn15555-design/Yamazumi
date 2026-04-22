# Yamazumi — Line Balancing Tool

Interactive Yamazumi chart and line balancing tool for manufacturing operations.
Built for CI and manufacturing engineering teams to balance work across operators
and machines, design future-state lines, support kaizen events, and identify
bottlenecks and waste.

## Features

- **Interactive Yamazumi chart** — vertical stacked bars per resource with drag-and-drop reordering
- **Mixed operator + machine lines** — tasks typed by resource requirement (operator-only, machine-only, shared)
- **Real-time metrics** — line balance %, cycle time per resource, idle, overload, bottleneck
- **Constraint validation** — machine/operator type enforcement, precedence checking, locked tasks
- **Scenario management** — save, load, clone, and compare scenarios side-by-side
- **Multi-user** — Supabase-backed, each user has their own scenarios (RLS-enforced)
- **Import/export** — JSON export for sharing scenarios via git, email, or shared drives

## Stack

- React 18 + Vite + Tailwind CSS
- Supabase (Postgres + Auth + Row Level Security)
- Auto-deploy via Vercel or Netlify

## Setup

### 1. Clone and install

```bash
git clone https://github.com/YOUR_USERNAME/yamazumi.git
cd yamazumi
npm install
```

### 2. Create a Supabase project

1. Go to [supabase.com](https://supabase.com) → new project
2. Open **SQL Editor** → paste the contents of [`supabase/schema.sql`](supabase/schema.sql) → run
3. **Authentication → Providers**: keep Email enabled; optionally enable GitHub OAuth
4. **Project Settings → API**: copy your Project URL and anon key

### 3. Configure environment variables

```bash
cp .env.example .env.local
```

Edit `.env.local` and paste your Supabase URL and anon key.

### 4. Run

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Sign in via magic link (or GitHub if enabled).

## Deploy to Vercel

1. Push this repo to GitHub
2. Go to [vercel.com](https://vercel.com) → **Add New → Project** → import the repo
3. Framework preset auto-detects as **Vite**
4. Add environment variables:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
5. Deploy

Every push to `main` triggers an auto-deploy. PRs get preview URLs.

**Important**: in Supabase → **Authentication → URL Configuration**, add your Vercel
URL to both **Site URL** and **Redirect URLs**, otherwise magic-link and GitHub OAuth
callbacks will fail in production.

## Data model

```
scenarios
├── id            text (primary key)
├── owner_id      uuid (auth.users)
├── name          text
├── takt_seconds  numeric
├── resources     jsonb  — [{ id, name, type: operator|machine }]
├── tasks         jsonb  — [{ id, name, time_seconds, category, resource_type,
│                             assigned_resource, sequence, fixed, precedence[] }]
├── created_at    timestamptz
└── updated_at    timestamptz (auto)
```

Row Level Security enforces that users only see their own scenarios.

## Formulas

- `cycle_time(r)   = Σ task.time for task in r`
- `idle_time(r)    = max(0, takt − cycle_time)`
- `overload(r)     = max(0, cycle_time − takt)`
- `bottleneck     = argmax(cycle_time)`
- `line_balance % = Σ(all task times) / (num_resources × max_cycle) × 100`

## Validation rules

- Machine-only tasks cannot be assigned to operator resources
- Operator-only tasks cannot be assigned to machine resources
- Fixed (locked) tasks cannot move unless explicitly unlocked
- Precedence violations trigger warnings in the validation panel
- Over-takt resources are flagged visually and in metrics

## Project structure

```
yamazumi/
├── .github/workflows/ci.yml   — CI build check on PRs
├── public/                    — static assets (favicon)
├── src/
│   ├── App.jsx                — main app (chart, panels, logic)
│   ├── AuthGate.jsx           — login screen
│   ├── main.jsx               — entry point
│   ├── storage.js             — Supabase-backed window.storage shim
│   ├── supabase.js            — Supabase client
│   └── index.css              — Tailwind entrypoint
├── supabase/schema.sql        — DB schema (run in SQL editor)
├── .env.example               — copy to .env.local
├── index.html
├── package.json
├── tailwind.config.js
├── vite.config.js
└── vercel.json
```

## License

MIT
