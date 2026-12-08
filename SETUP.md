# Windows setup and run guide

## 1. Prerequisites (install only if missing)

| Tool | Where | Action |
|---|---|---|
| Node.js 22.12+ or newer supported LTS | Browser | https://nodejs.org/en/download |
| Git | Browser | https://git-scm.com/download/win |
| VS Code | Browser | https://code.visualstudio.com/download |
| MongoDB | Existing local service, or Docker Desktop | Use existing installation first |
| MongoDB for VS Code | VS Code Extensions (Ctrl+Shift+X) | Optional database viewer |
| Postman | Browser or desktop | Optional API testing |

In PowerShell run `node -v`, `npm.cmd -v`, and `git --version`. No Redis or BullMQ is needed.

## 2. Extract and open the project

Extract the ZIP and open the `ProcureFlow` folder in VS Code. Open a PowerShell terminal (Ctrl+backtick). All commands below assume the terminal starts at the project root unless noted.

## 3. Database

### Option A (recommended): existing MongoDB

Keep the MongoDB server you used previously running. Use `mongodb://127.0.0.1:27017/procureflow` if its host port is 27017; otherwise adjust to its actual port. The `procureflow` database is separate from `pulsestack` and will appear after the first write. Do not delete any existing database.

### Option B: optional separate Docker MongoDB

Start Docker Desktop. From the project root run:

```powershell
docker compose up -d
docker compose ps
docker compose exec mongodb mongosh --quiet --eval 'db.runCommand({ping:1})'
```

This compose service maps Windows port 27018 to container port 27017 to avoid conflict with an existing MongoDB. For this option set `MONGODB_URI=mongodb://127.0.0.1:27018/procureflow`. Local database port is bound to loopback; do not expose it publicly.

## 4. Backend (terminal 1)

```powershell
cd backend
if (!(Test-Path .env)) { Copy-Item .env.example .env }
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Open `backend/.env` in VS Code. Replace `REPLACE_WITH_RANDOM_SECRET` with the generated value, and adjust the MongoDB URI if necessary. Keep this secret private. Then:

```powershell
npm.cmd install
npm.cmd test
npm.cmd run dev
```

Visit http://localhost:5000/api/health. Expected: `{"status":"ok","database":"connected"}`. Keep this terminal running.

## 5. Frontend (terminal 2, from project root)

```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

Open http://localhost:5174 (use localhost consistently, not 127.0.0.1, for the configured browser origin). Register a new organization and administrator; check refresh, sign out, and sign in. The Vite proxy forwards `/api` to the backend.

## 6. Verify the database

Use MongoDB for VS Code -> Connect with Connection String -> the same URI as `.env`. Expand `procureflow` -> `organizations` and `users`. Do not insert a plaintext password. The first registration creates an organization and its admin. Administrators create employee, manager and procurement officer accounts in the Employees module.

## 7. Every-day startup

Start existing MongoDB (or optional Docker service), start backend with `npm.cmd run dev`, then frontend with `npm.cmd run dev`, in separate terminals. No reinstall required unless dependencies change.

## 8. Troubleshooting

- ECONNREFUSED on `/api`: check backend is running and port 5000 matches `vite.config.js`.
- MongoDB timeout: check actual MongoDB host port and `.env` URI.
- Origin not allowed: open `http://localhost:5174` or change `APP_ORIGIN` to the exact browser origin.
- Vite port occupied: stop another Vite process first or update both Vite port and APP_ORIGIN.
- npm PowerShell script restriction: use `npm.cmd`, not `npm`.
- Windows native module blocked: `frontend/package.json` configures the `npm:@rollup/wasm-node@4` override so Vite builds without native Rollup binaries; do not bypass application-control policy.
- Never commit `.env`, `node_modules`, test credentials, or actual company data.

## 9. Git workflow

Create an empty GitHub repository named ProcureFlow. From the project root:

```powershell
git init
git add .
git commit -m "Initialize ProcureFlow SaaS foundation"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/ProcureFlow.git
git push -u origin main
```

Replace the example URL. Later use `git status`, `git add .`, `git commit -m "..."`, `git push`; pull remote changes before editing if needed. This ZIP has no remote configured.

## 10. Deployment later

Local MVP uses same-origin browser requests via Vite. For production use HTTPS and a same-origin reverse proxy for `/api`, set `NODE_ENV=production` and `APP_ORIGIN` to the public origin. Backend currently listens on loopback. Do not deploy publicly until module authorization, tenant isolation, validation and integration tests are complete.

## Final update (existing Git checkout)

Commit the final patch to your GitHub repository, then run `git pull origin main` in the existing local project. Restart backend and frontend. Do not overwrite `.env`, `package.json`, `package-lock.json` or delete the database volume. Ensure `APP_ORIGIN=http://localhost:5174`. No new dependencies or migration commands are required; Mongoose creates indexes for the new collections at startup.

Run `npm.cmd test` in each project folder. Run `npm.cmd run build` in frontend to verify the production bundle. Then follow `docs/UAT-test-cases.md`.
