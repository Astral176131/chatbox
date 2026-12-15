# DECISION_LOG.md

Single source of truth for project decisions (see PROJECT_RULES.md section 14).
States: **Proposed** -> **Awaiting approval** -> **Approved** -> **Implemented**. Nothing is marked Approved without the owner's explicit confirmation.

Environment observed (read-only checks, 2026-12-14): Windows 11 Home Single Language (build 26300, 64-bit); AMD Ryzen 7 4800H (8 cores / 16 threads); 15.4 GB RAM (about 1.1 GB free at time of check); NVIDIA RTX 3050 Laptop 4 GB + AMD Radeon integrated (GPU must NOT be assumed; CPU-only baseline); NVMe SSD, 72 GB free; PostgreSQL 18.3 installed and running as service `postgresql-x64-18` (psql not on PATH, no pgvector); Python 3.10.6 (end-of-life); Node.js 22.14; Git 2.45; .NET runtime only (no SDK); Java present; Tesseract not installed; shell not elevated (installs need UAC).

---

## 1. Proposed
_(none)_

## 2. Awaiting approval
| ID | Description | Status |
|---|---|---|
| S2-G2-1 .. S2-G2-5 | Stage 2 Group 2: Document permission & lifecycle model, uploaded Excel structured-query engine, RAG answer synthesis without LLM + prompt-injection defense, Stage 2 npm dependencies, and sample SOP/Excel evaluation documents | Presented 2026-12-15 |

## 3. Approved

### G1-1: Overall application shape
- **Date:** 2026-12-14
- **Description:** Top-level structure of the application.
- **Options:** A) browser frontend + one modular backend server (modular monolith); B) single server-rendered app; C) microservices.
- **Advantages / disadvantages:** A keeps frontend / backend / AI concerns separate (section 18) and is portal-embeddable, at the cost of two dev processes. B is simpler but weaker for a rich chat UI. C is prohibited by section 5.
- **Recommendation:** A.
- **Approved choice:** A, browser frontend + one modular backend server.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** The backend is the only component that touches data and enforces permissions. Internal modules: auth, data adapters, intent, tools, conversations, audit, jobs (later), AI interface.
- **Implementation status:** Not implemented.

### G1-2: Backend language and framework
- **Date:** 2026-12-14
- **Description:** Backend language / framework.
- **Options:** A) Python + FastAPI; B) Python + Django; C) Node.js + TypeScript; D) .NET ASP.NET Core.
- **Advantages / disadvantages:** Python options have the strongest local document / OCR / speech ecosystem. Node.js reuses the installed toolchain and runs embeddings via ONNX Runtime, but its PDF-table / OCR / Hindi-speech tooling is weaker and may require a Python AI process by Stage 2. .NET needs an SDK install and has the weakest AI tooling.
- **Recommendation:** A (Python + FastAPI).
- **Approved choice:** C, **Node.js + TypeScript**, framework **Fastify** (chosen over NestJS and Express).
- **Reason for approval:** Owner's choice.
- **Architectural impact:** Single TypeScript language across frontend and backend. Tool input schemas defined as JSON Schema / TypeScript types, validated by Fastify. **Known risk:** Stage 2 ingestion (PDF tables, OCR) and later voice may need Python; if Node.js options fail evaluation, this will be raised as a conflict with evidence (see G1-5), never changed silently.
- **Implementation status:** Not implemented.

### G1-2a: Runtime version
- **Date:** 2026-12-14
- **Description:** Which runtime version to use ("best available version").
- **Options:** install Node.js 24 LTS; keep Node.js 22.14 LTS; also install Python 3.12.
- **Recommendation:** Node.js 24 LTS.
- **Approved choice:** **Install Node.js 24 LTS** (replaces 22.x via the standard installer; needs one UAC prompt). No Python install for now.
- **Reason for approval:** Owner's choice ("use the best available version").
- **Architectural impact:** None beyond runtime. Installation happens only at the start of Step B.
- **Implementation status:** Not implemented.

### G1-3: Frontend framework
- **Date:** 2026-12-14
- **Options:** A) React + TypeScript + Vite; B) Vue + TypeScript + Vite; C) Svelte; D) server-rendered + htmx.
- **Recommendation:** A.
- **Approved choice:** A, **React + TypeScript + Vite**.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** SPA served by the Vite dev server locally. UI libraries (charts, components) still require separate approval.
- **Implementation status:** Not implemented.

### G1-4: Frontend-backend communication
- **Date:** 2026-12-14
- **Options:** A) JSON over HTTP + Server-Sent Events (SSE) for streaming; B) WebSockets; C) polling.
- **Recommendation:** A.
- **Approved choice:** A, **JSON API + SSE**. The Vite dev proxy gives same-origin requests (no CORS).
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** Streaming chat replies via SSE; the same mechanism is reusable for ingestion progress in Stage 2.
- **Implementation status:** Not implemented.

### G1-5: Separate AI process
- **Date:** 2026-12-14
- **Options:** A) no separate process (AI in-process behind an internal interface); B) separate local AI process from the start.
- **Recommendation:** A.
- **Approved choice:** A, **no separate AI process** for now.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** AI functions sit behind an internal interface in the Node.js backend so they can be split out later. **To be re-evaluated with evidence in Stage 2** because of G1-2 (Node.js backend).
- **Implementation status:** Not implemented.

### G1-6: Project location and source hosting
- **Date:** 2026-12-14
- **Options:** A) move to an unsynced folder; B) keep code in OneDrive, data outside; C) keep everything in OneDrive.
- **Recommendation:** A (unsynced folder such as C:\dev\chatbox).
- **Approved choice:** Local working folder **`C:\Users\Aryan\OneDrive\Desktop\chatbox`** (OneDrive-synced). Source hosted on GitHub **`https://github.com/Astral176131/chatbox.git`** (public; empty as of 2026-12-14).
- **Reason for approval:** Owner's choice.
- **Architectural impact / risks (explained to owner):** OneDrive syncs folder contents to Microsoft cloud, so confidential data placed in this folder would leave the machine, and large dependency folders can slow sync. Mitigation is proposed in G2-3 (data storage outside the synced folder). The repo is public, so all committed docs (including this log and the security design) are publicly visible.
- **Implementation status:** Not implemented (repo not yet initialised locally).

### G1-6a: What may be committed to GitHub
- **Date:** 2026-12-14
- **Approved choice:** Code, docs and **clearly labelled DEMO / sample data only**. Never real data, uploads, logs, models, `.env` files or secrets (enforced via `.gitignore`).
- **Reason for approval:** Owner's choice.
- **Implementation status:** Not implemented.

### G2-1: Local PostgreSQL setup
- **Date:** 2026-12-15
- **Options:** A) existing PostgreSQL 18.3 with a dedicated database and least-privilege roles; B) fresh separate install; C) SQLite.
- **Recommendation:** A.
- **Approved choice:** A. Dedicated database; an owner/migration role and a least-privilege app role; tools have read-only access to business tables. The owner types the `postgres` superuser password themselves. Add `C:\Program Files\PostgreSQL\18\bin` to the user PATH.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** No new service; versioned migrations for schema changes.
- **Implementation status:** Not implemented.

### G2-2: Vector extension
- **Date:** 2026-12-15
- **Options:** A) defer pgvector to Stage 2; B) build pgvector now with Visual Studio C++ tools; C) arrays in PostgreSQL compared in Node; D) separate vector database.
- **Recommendation:** A.
- **Approved choice:** A, **defer to Stage 2**. Stage 1 keeps intent-example vectors in backend memory, rebuilt at startup.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** Before Stage 2, check whether a prebuilt Windows package exists, then re-decide with real document volumes.
- **Implementation status:** Not implemented.

### G2-3: Document and data-file storage
- **Date:** 2026-12-15
- **Options:** A) outside OneDrive; B) inside the project folder (synced); C) inside PostgreSQL.
- **Recommendation:** A at `C:\chatbox-data`.
- **Approved choice:** A, **`C:\chatbox-data`** (subfolders for imports, uploads, logs, models), path set in config. File metadata and SHA-256 hash stored in PostgreSQL.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** Mitigates the OneDrive risk from G1-6. Back up this folder separately.
- **Implementation status:** Not implemented.

### G2-4: Authentication and sessions
- **Date:** 2026-12-15
- **Options:** A) username and password with Argon2id hashing and server-side sessions in PostgreSQL; B) JWT; C) external identity provider / Windows accounts.
- **Recommendation:** A.
- **Approved choice:** A. Opaque random session ID in an HttpOnly cookie (SameSite=Strict, plus Secure once HTTPS is used); CSRF tokens on state-changing requests; login rate limiting and temporary lockout; logout deletes the server-side session; **30 min idle timeout, 12 h maximum session length**. Exact npm packages are listed for approval before install.
- **Reason for approval:** Owner accepted the recommendation.
- **Architectural impact:** Immediate revocation on logout or permission change. Named sessions only (matches the role spec: no shared logins).
- **Implementation status:** Not implemented.

### G2-5: Permission model
- **Date:** 2026-12-15
- **Options:** A) roles + named permissions + per-user scope; B) roles only; C) attribute-based policy engine.
- **Recommendation:** A.
- **Approved choice:** A. Roles come from the **owner's role spec (POS-BR-001 v1.0 Amendment 01, section 17)**, not from my earlier proposed list: Front Office / Cashier; CRM / Party Coordinator; Activity Staff; Cafe Staff; Arcade Staff; Centre Manager; National / System Admin; Finance. **No permissions may be invented beyond the spec.**
- **Reason for approval:** Owner's choice; real roles supplied by the owner.
- **Architectural impact:** Every tool declares its required permission; scope filters are added server-side. Details of scope dimensions and the per-role mapping are in G2-6 .. G2-10 (awaiting approval).
- **Implementation status:** Not implemented.

### G2-6: Terminology, "centre" instead of "park"
- **Date:** 2026-12-15
- **Options:** A) "park" everywhere; B) "centre" everywhere; C) "park" in code, spec role names in the UI.
- **Recommendation:** C.
- **Approved choice:** **B, "centre" everywhere** (code, database, API, UI, docs).
- **Reason for approval:** Owner's choice; matches the role spec and the future portal.
- **Architectural impact / conflict:** **Overrides PROJECT_RULES.md section 17** ("Use park, not location"). Earlier entries in this log that say "park" are to be read as "centre". "Location" is still not used.
- **Implementation status:** Not implemented.

### G2-7: Head Office as a 9th role
- **Date:** 2026-12-15
- **Options:** A) all-centre access via a National scope grant; B) add Head Office as a 9th role; C) only Finance (National).
- **Recommendation:** A.
- **Approved choice:** **B, add Head Office as a 9th role.** The owner confirms this as document owner (the spec, section 6, required owner confirmation).
- **Reason for approval:** Owner's choice; matches the Stage 1 checklist ("Head Office Admin gets the answer").
- **Architectural impact:** Spec duties of Head Office (approvals above limits, weekly Party Change / void reviews, family-plan enablement) are action / approval features for later stages. Stage 1 read permissions and default scope: see G2-12 (awaiting approval).
- **Implementation status:** Not implemented.

### G2-8: Scope enforced in Stage 1
- **Date:** 2026-12-15
- **Options:** A) centre + National grant + own shift / Event / outlet where the data has it; B) centre + National only; C) all four dimensions from day one.
- **Recommendation:** A.
- **Approved choice:** A. **If the data lacks a field needed for a role's scope, that role is refused rather than given wider data.**
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G2-9: Assistant read permissions per role (Stage 1)
- **Date:** 2026-12-15
- **Approved choice:** Mapping derived only from each role's "Reporting" line in the spec:

| Role | May answer (Stage 1) | Refused |
|---|---|---|
| Front Office / Cashier | Own till / shift totals; order views for their centre | Centre-wide or all-centre revenue, other centres |
| CRM / Party Coordinator | Assigned Event, host and component reports | Revenue outside their Events |
| Activity Staff | Own activity, session and admission reports | Revenue, payments |
| Cafe Staff | Own outlet, order and shift views | Other outlets, centre revenue |
| Arcade Staff | Own game, prize and device reports | Revenue, customers |
| Centre Manager | Centre operational, financial and exception reports for assigned centres | Other centres, national data |
| National / System Admin | National and audit reports by scope (national only with the grant) | Finance statutory exports without a separate grant |
| Finance | Revenue, liability, receivable and exception reports; national or assigned entity / centre scope | Beyond scope |
| Head Office | See G2-12 (awaiting approval) | |

All roles: minimum customer data needed for the question.
- **Reason for approval:** Owner accepted the recommendation; to be refined once the data fields are known.
- **Implementation status:** Not implemented.

### G2-10: User provisioning, in-app user admin with maker-checker in Stage 1
- **Date:** 2026-12-15
- **Options:** A) owner-run command-line script; B) in-app user admin with maker-checker now; C) fixed test users.
- **Recommendation:** A.
- **Approved choice:** **B, in-app user and role administration with maker-checker in Stage 1** (spec ADM19: National / System Admin only; maker cannot approve own request; revocation supported; Finance self-grant blocked; every change audit-logged, append-only).
- **Reason for approval:** Owner's choice.
- **Architectural impact:** Adds user, role and grant change requests with an approve / reject workflow, plus admin screens, to Stage 1 scope. Bootstrap of the first admins: see G2-13 (awaiting approval).
- **Implementation status:** Not implemented.

### G2-11: Storage of the role spec
- **Date:** 2026-12-15
- **Options:** A) private, in C:\chatbox-data\specs; B) docs/ (public on GitHub); C) not saved.
- **Recommendation:** A.
- **Approved choice:** **B, saved as `docs/role-permission-spec.md`** (will be public once pushed).
- **Reason for approval:** Owner's choice.
- **Implementation status:** **Implemented** 2026-12-15 (file created verbatim from the owner's message).

### G2-12: Head Office read access (Stage 1)
- **Date:** 2026-12-15
- **Options:** A) all-centre reporting by default; B) all-centre only via a separate National grant; C) same as Finance.
- **Recommendation:** B.
- **Approved choice:** **A, Head Office gets all-centre reporting by default**: revenue, bookings / parties, memberships, products, inventory, plus Party Change and void-review reports. Finance statutory exports excluded.
- **Reason for approval:** Owner's choice.
- **Architectural impact / conflict:** Deliberate exception to the spec principle "National scope only if separately granted" (role-permission-spec section 1), for the Head Office role only.
- **Implementation status:** Not implemented.

### G2-13: Bootstrap of the first admins
- **Date:** 2026-12-15
- **Options:** A) one-time CLI bootstrap of two National / System Admins, then locked; B) a single self-approving bootstrap admin; C) manual SQL.
- **Recommendation:** A.
- **Approved choice:** A. Runs only while there are no users; audit-logged; locks itself afterwards. All later changes go through in-app maker-checker. In production the two accounts must belong to different people.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G2-14: PROJECT_RULES.md section 17 wording
- **Date:** 2026-12-15
- **Approved choice:** A, update section 17 to "centre" with a note referencing G2-6.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** **Implemented** 2026-12-15.

### G3-1: Intent recognition, hybrid of embeddings kNN + classifier + character n-grams
- **Date:** 2026-12-15
- **Options:** A) example-based embedding matching (kNN); B) embeddings + small trained classifier (logistic regression); C) character n-gram TF-IDF classifier; D) hybrid A + C; E) language model (not approved).
- **Recommendation:** A (B / D later only with evidence).
- **Approved choice:** **Hybrid of A, B and C.** (1) kNN similarity over embedded example phrasings; (2) logistic regression trained on the example embeddings; (3) character n-gram TF-IDF classifier. Scores are combined into one fused score per intent. **Confidence = fused top score; margin = fused top-1 minus top-2.** Fusion weights and thresholds are calibrated on held-out evaluation data and reported, never assumed.
- **Shared design (applies to all parts):** normalisation (Unicode, Devanagari digits) and placeholder masking of detected details before scoring; explicit out-of-scope intent; ambiguous (small margin) -> clarifying question with top 2-3 intents as buttons; below threshold -> honest "not sure" plus suggestions; per-intent required / optional details with permission-filtered follow-up buttons; context carry-over for detail-only follow-ups; new intent = intent file (examples + approved tool) + validation script (collision check + evaluation) + automatic retrain of B and C in seconds; no routing branches.
- **Reason for approval:** Owner's choice.
- **Architectural impact / risks:** With 15-30 examples per intent, the trained parts (B, C) can overfit; cross-validation is used for calibration, and more examples may be requested if evaluation shows it. Exact libraries for B and C to be listed for approval (G3-1a).
- **Implementation status:** Not implemented.

### G3-2: Embedding model
- **Date:** 2026-12-15
- **Options:** A) paraphrase-multilingual-MiniLM-L12-v2; B) multilingual-e5-small; C) bge-m3; D) EmbeddingGemma-300M; E) download A and B, compare, keep the winner.
- **Recommendation:** E.
- **Approved choice:** **E.** One-time download of both (int8 ONNX, about 250 MB total) via Transformers.js into `C:\chatbox-data\models`; compare on the starter examples; **the winner is kept only after owner approval** of the measured results. huggingface.co is reachable (no proxy), per owner.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G3-3: Detail extraction without a language model
- **Date:** 2026-12-15
- **Approved choice:** A. `chrono-node` (English dates); in-house lexicon-driven Hindi / Hinglish date parser (kal resolved by tense, else ask); PostgreSQL `pg_trgm` for fuzzy matching against master data, filtered by the user's scope; `libphonenumber-js`; card-number detection (pattern + Luhn) and masking before any logging or persistence, with a warning to the user; business dates in the centre's timezone (default Asia/Kolkata).
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-1: Data import approach
- **Date:** 2026-12-15
- **Options:** A) CSV / XLSX import into staging + owner-approved mapping + data-adapter layer; B) direct portal DB connection; C) manual entry.
- **Recommendation:** A.
- **Approved choice:** A. Owner-run import command (CLI in Stage 1); staging tables; owner-approved column mapping into canonical tables; import report (row counts, rejects with reasons, detected types); idempotent by file SHA-256; tools read only through the data-adapter layer (local DB now, portal API later). Libraries: `exceljs`, `csv-parse` (npm `xlsx` deliberately avoided). Files in `C:\chatbox-data\imports`.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-2: Tool list (candidate)
- **Date:** 2026-12-15
- **Approved choice:** A. Candidate read-only tools, each built only if the data supports it: `revenue_summary`, `revenue_breakdown`, `top_products`, `shift_summary`, `bookings_summary`, `party_bookings`, `open_portal_page`, `membership_summary`, `membership_lookup` (masked), `inventory_status`, `activity_admissions`, `help_capabilities`. Permissions per G2-9 / G2-12.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-3: Screens, navigation and dockable chat form
- **Date:** 2026-12-15
- **Options:** A) floating bubble/window persistent across pages; B) docked right side panel only; C) floating bubble that can dock into a right side panel with one click.
- **Recommendation:** C.
- **Approved choice:** **C, floating chat bubble that opens a persistent chat window and can dock/undock into a right side panel with one click**, sitting on top of the mock portal shell (left menu: Dashboard, Bookings, Parties, Customers, Memberships, Products, Inventory, Reports, User Admin; filterable read-only lists labelled "Mock portal"; User Admin maker-checker screens). Resolves the Stage 1 brief wording ("persistent chat side panel") while honouring the owner's floating bubble preference.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-4: Frontend libraries
- **Date:** 2026-12-15
- **Approved choice:** A. Mantine + @mantine/charts (Recharts-based) + react-router + TanStack Query + locally bundled Noto Sans Devanagari (no CDN).
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-5: Customer personal data at rest
- **Date:** 2026-12-15
- **Approved choice:** A. Phone and email encrypted with AES-256-GCM (Node built-in crypto); HMAC-SHA256 index for exact phone lookup; masked display only; names stored unencrypted so fuzzy matching (G3-3) works; key in `C:\chatbox-data\secrets`, readable only by the owner's Windows user; the key must be backed up (key loss = data loss).
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G4-6: DEMO dataset
- **Date:** 2026-12-15
- **Options:** A) seeded reproducible DEMO generator routed through the real staging importer; B) small hand-built dataset; C) wait for real data.
- **Recommendation:** A.
- **Approved choice:** **A, seeded Medium DEMO dataset** across **4 centres (Noida, Gurugram, Delhi, Lucknow)**: 6 months up to configurable as-of date, ~120 products, ~5,000 synthetic customers (fake phone block), ~50,000 orders, plus shifts/tills, party/bookings, memberships, inventory, admissions, voids and refunds. Generated CSV/XLSX go to `C:\chatbox-data\imports` and load via the real staging importer. Tagged `dataset = DEMO` with a permanent "DEMO DATA" banner in UI. Only the generator script + seed are committed to GitHub, never generated data files.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G5-1 (was G3-1a): Hybrid classifier parts B & C implementation
- **Date:** 2026-12-15
- **Options:** A) zero-dependency in-house TypeScript multinomial logistic regression (L2-regularised, cross-validated) + character 3-5-gram sublinear TF-IDF; B) third-party npm packages (`ml-logistic-regression` + `natural`).
- **Recommendation:** A.
- **Approved choice:** **A, in-house TypeScript implementation** persisted as JSON weights in `C:\chatbox-data\models`. Embeddings remain via `@huggingface/transformers` (ONNX Runtime CPU).
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G5-2: PostgreSQL client driver and migration approach
- **Date:** 2026-12-15
- **Options:** A) `pg` (`node-postgres`) + versioned `.sql` migration files with SHA-256 checksums and separate owner/migration vs. least-privilege app DB roles; B) Prisma ORM; C) Drizzle ORM.
- **Recommendation:** A.
- **Approved choice:** **A, `pg` + versioned `.sql` migrations** (`schema_migrations` table, SHA-256 checksums).
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G5-3: Exact npm dependency list and workspace layout
- **Date:** 2026-12-15
- **Approved choice:** A, single npm workspace monorepo (`backend/`, `frontend/`, `shared/`) with exact approved packages:
  - Backend: `fastify`, `@fastify/cookie`, `@fastify/csrf-protection`, `@fastify/rate-limit`, `@fastify/helmet`, `@node-rs/argon2`, `pg`, `@huggingface/transformers`, `chrono-node`, `libphonenumber-js`, `exceljs`, `csv-parse`, `zod`, `dotenv`.
  - Frontend: `react`, `react-dom`, `react-router-dom`, `@mantine/core`, `@mantine/hooks`, `@mantine/charts`, `@mantine/notifications`, `recharts`, `@tabler/icons-react`, `@tanstack/react-query`, `@fontsource/noto-sans-devanagari`, `dayjs`.
  - Dev/test: `typescript`, `tsx`, `vitest`, `@types/node`, `@types/pg`, `@types/react`, `@types/react-dom`, `vite`, `@vitejs/plugin-react`, `postcss`, `postcss-preset-mantine`.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** Not implemented.

### G5-4: Starter example phrasings & Step B kickoff
- **Date:** 2026-12-15
- **Approved choice:** A. Begin Step B environment/foundation setup and build, draft starter example phrasings (13 intents x ~24 English/Hindi/Hinglish examples, including `out_of_scope`) in a reviewable file, run the `MiniLM-L12-v2` vs `multilingual-e5-small` benchmark on CPU, and present both the starter phrasings and benchmark results for owner approval.
- **Reason for approval:** Owner accepted the recommendation.
- **Implementation status:** In progress.

### G3-2a: Embedding model benchmark winner
- **Date:** 2026-12-15
- **Measured results (AMD Ryzen 7 4800H CPU, int8 ONNX, no GPU):**
  - `Xenova/multilingual-e5-small`: **97.4% (38/39)** held-out unseen probes (100% EN, 92.3% HI, 100% Hinglish), **77.6% (242/312)** 4-fold stratified CV (+15.1% over kNN-only), 18.53 ms median single-query CPU latency.
  - `Xenova/paraphrase-multilingual-MiniLM-L12-v2`: 94.9% (37/39) held-out unseen probes, 75.6% (236/312) 4-fold CV, 14.51 ms median CPU latency.
- **Approved choice:** **`Xenova/multilingual-e5-small`** kept as the sole Stage 1 embedding model; MiniLM cache removed.
- **Reason for approval:** Owner accepted the recommendation after reviewing measured CPU benchmark numbers.
- **Implementation status:** **Implemented** 2026-12-15.

### G5-4a: Starter example phrasings approval
- **Date:** 2026-12-15
- **Approved choice:** Approved the 312 starter example phrasings (`13 intents x 24 examples`: 8 English + 8 Devanagari Hindi + 8 Roman Hinglish per intent, documented in `docs/starter-intent-phrasings.md`).
- **Reason for approval:** Owner approved as-is.
- **Implementation status:** **Implemented** 2026-12-15.

## 3. Approved (Stage 2 — Pending Implementation)

### S2-G1-1: Stage 1 formal sign-off & GitHub push
- **Date:** 2026-12-15
- **Approved choice:** **A.** Stage 1 formally signed off (`26/26 PASS`); initialise local Git repo, verify `.gitignore` blocks `.env`/secrets/models/data/`node_modules`, commit Stage 1 code + docs + DEMO generator scripts, and push `main` to `https://github.com/Astral176131/chatbox.git`.
- **Reason for approval:** Owner accepted recommendation.
- **Implementation status:** In progress.

### S2-G1-2: Multi-stage roadmap & stage boundaries
- **Date:** 2026-12-15
- **Approved choice:** **A, 5-stage roadmap:**
  - **Stage 1 (Signed off):** Foundations, RBAC + ADM19 Maker-Checker, hybrid intent engine, detail extraction, read-only business data tools, dockable chat UI, 26 smoke tests.
  - **Stage 2 (Active):** Dynamic Document & Excel Report Intelligence (Section 8), PostgreSQL-backed background ingestion queue + SSE progress (Section 10 part 1), hybrid keyword + vector retrieval with exact page/sheet/row/cell citations, deterministic structured queries over uploaded spreadsheets, prompt-injection defense, and document/centre permissions.
  - **Stage 3:** Permission-aware caching (Section 9, if approved), proactive operational alerts (Section 10 part 2), multi-report comparison, and optional local SLM (Section 3.7 & 18.6).
  - **Stage 4:** Administrative write actions (`Draft -> Confirmation Card -> User Tap -> Validation -> Execution -> Audit Log`), form-filling, and document/report generation.
  - **Stage 5:** Multilingual Voice STT & TTS (EN / HI / Hinglish on CPU, Section 12) + Live Portal API adapter swap readiness.
- **Reason for approval:** Owner accepted recommendation.
- **Implementation status:** Active roadmap.

### S2-G1-3: Stage 2 hybrid keyword + vector storage (resolves deferred G2-2)
- **Date:** 2026-12-15
- **Options:** A) PostgreSQL `tsvector` + `pg_trgm` keyword search + `BYTEA` Float32 chunk embeddings stored in PostgreSQL and cosine-scored in-process in Node.js after server-side permission filtering, fused via Reciprocal Rank Fusion (RRF); B) compile/install `pgvector` C++ extension on Windows; C) separate vector store file.
- **Recommendation:** A.
- **Approved choice:** **A.** Keeps 100% transactional consistency in PostgreSQL (`document_chunks`), requires zero 6–8 GB C++ build tools, scores 20k chunks in <6 ms on Ryzen 7 CPU (~29 MB RAM), and allows a 1-migration switch to `pgvector` HNSW if chunk volume ever exceeds ~100k.
- **Reason for approval:** Owner accepted recommendation.
- **Implementation status:** Not implemented.

### S2-G1-4: Document parsers & local English + Hindi OCR engine (confirms G1-5 single-runtime Node.js)
- **Date:** 2026-12-15
- **Options:** A) Pure Node.js (`pdfjs-dist` + `@napi-rs/canvas` + `tesseract.js` offline WASM `eng+hin` cached in `C:\chatbox-data\models\tessdata` + `mammoth` DOCX + `jszip`/`fast-xml-parser` best-effort PPTX + existing `exceljs`/`csv-parse`); B) native Windows Tesseract CLI via winget; C) separate Python 3.12 service.
- **Recommendation:** A.
- **Approved choice:** **A, pure Node.js single-runtime stack** (retains `G1-5`: no separate Python process, zero Windows UAC system installs).
- **Reason for approval:** Owner accepted recommendation.
- **Implementation status:** Not implemented.

### S2-G1-5: Background ingestion queue & progress notifications (no Redis / no Docker)
- **Date:** 2026-12-15
- **Options:** A) PostgreSQL persistent `ingestion_jobs` queue (`SELECT ... FOR UPDATE SKIP LOCKED`, `heartbeat_at` crash recovery reaper on startup & 60s interval, exponential backoff retries up to 3 attempts, SHA-256 duplicate/idempotency guard) + Node `worker_threads` CPU worker + SSE live progress stream; B) separate OS worker process; C) synchronous blocking upload.
- **Recommendation:** A.
- **Approved choice:** **A.**
- **Reason for approval:** Owner accepted recommendation.
- **Implementation status:** Not implemented.

---

## 4. Implemented (Stage 1 — Verified 2026-12-15)

All Stage 1 approved decisions below have been implemented, migrated, tested (`npm test` + `npm run eval:stage1` = **26/26 PASS**), and documented in `docs/architecture.md` and `docs/stage1-evaluation-report.md`:

- **G1-1, G1-2, G1-2a, G1-3, G1-4, G1-5:** Browser React + TypeScript + Vite SPA (`frontend/`) + Node.js `v24.22.3` LTS + Fastify modular backend (`backend/`) + shared types (`shared/`), communicating via JSON REST + SSE streaming (`POST /api/chat/stream`), with in-process ONNX Runtime CPU embeddings behind `EmbeddingProvider` (no Docker, no Redis, no separate AI service).
- **G2-1, G2-3, G2-4:** Local PostgreSQL 18.3 (`port 5434`, database `chatbox_admin`), versioned SHA-256 checksummed SQL migrations (`001` & `002`), migration role `chatbox_owner`, least-privilege runtime role `chatbox_app` (`SELECT`-only on business tables, `INSERT`-only on append-only `audit_logs` & `request_logs`), `C:\chatbox-data` unsynced local storage, Argon2id password hashing + PostgreSQL server-side sessions (HttpOnly, SameSite=Strict, CSRF header, 30m idle / 12h max, 5-attempt lockout, immediate logout deletion).
- **G2-5, G2-6, G2-7, G2-8, G2-9, G2-10, G2-11, G2-12, G2-13, G2-14:** "Centre" terminology everywhere (`PROJECT_RULES.md` updated); 9 roles from `docs/role-permission-spec.md` (`POS-BR-001`) + `HEAD_OFFICE` (all-centre read by default); strict server-side centre/national/shift/outlet/Event scope checks; one-time locked two-admin CLI bootstrap (`admin.maker` + `admin.checker`); and full in-app ADM19 User & Role Administration with D05 Maker-Checker self-approval block and IR-09 Finance self-grant block.
- **G3-1, G3-2, G3-2a, G3-3, G5-1, G5-4, G5-4a:** 312 starter phrasings (`13 intents x 24 EN/HI/Hinglish`); CPU benchmark completed and `Xenova/multilingual-e5-small` selected (97.4% held-out, 77.6% 4-fold CV, 18.5 ms CPU); hybrid classifier fusing kNN + L2 multinomial logistic regression + character 3–5-gram sublinear TF-IDF with confidence (`0.48`) and margin (`0.020`) checks; deterministic detail extractor (`chrono-node`, Hindi/Hinglish date lexicon with tense-aware `"kal"`, `pg_trgm`, `libphonenumber-js`, and early Luhn payment-card redactor with 0 DB/log/echo leaks).
- **G4-1, G4-2, G4-3, G4-4, G4-5, G4-6, G5-2, G5-3:** Seeded Medium DEMO generator (`4 centres: NOIDA, GURUGRAM, DELHI, LUCKNOW`, `50,002 orders`, `75,150 order_lines`, `5,000 customers` with AES-256-GCM encrypted phones + HMAC lookup, `2,400 bookings`, `900 memberships`, `128 inventory lines`, `3,217 admissions`); SHA-256 idempotent CSV/XLSX staging importer; `LocalPostgresDataAdapter` + 12 Zod-validated read-only tools + bilingual EN/HI answer templates; Mantine + Recharts + local Noto Sans Devanagari Mock Portal shell + persistent floating chat bubble that docks into a right side panel.
