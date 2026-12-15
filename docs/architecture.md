# Stage 1 Architecture & Component Documentation

Per **PROJECT_RULES.md Section 15 & Section 19**, this document explains only **what actually exists and is implemented in Stage 1** (never showing unbuilt Stage 2+ components as implemented), along with mandatory Mermaid Diagrams **1, 2, 9, and 10** (plus Diagram 7 for the active Stage 1 Role-Based Access & ADM19 Maker-Checker lifecycle).

---

## 1. Local Windows Commands to Run & Test Everything (No Docker, No Redis, CPU-Only)

All commands run natively in Windows PowerShell (`Node.js v24.22.3 LTS` + local `PostgreSQL 18.3` on port `5434`):

```powershell
# 1. Apply idempotent SQL migrations (checksummed in schema_migrations)
npm run db:migrate

# 2. One-time CLI bootstrap of two National/System Admins + DEMO role logins via ADM19 Maker-Checker
npm run bootstrap:admins

# 3. Generate seeded Medium DEMO exports (CSV + multi-sheet XLSX) into C:\chatbox-data\imports\demo_v1
npm run demo:generate

# 4. Run staging importer (SHA-256 idempotent, Luhn card blocker, AES-256-GCM PII encryption)
npm run data:import

# 5. Validate starter intent examples (15-30 per intent) & cross-intent cosine collisions
npm run intent:validate

# 6. Run the 26-case Stage 1 evaluation & checklist verification suite
npm run eval:stage1

# 7. Start Backend API + SSE server (http://127.0.0.1:3100) and Vite React UI (http://localhost:5173)
npm run dev:backend
npm run dev:frontend
```

### Bootstrapped DEMO Staff Logins (Password for all DEMO logins: `DemoLogin@2026`)
| Username | Role (`POS-BR-001` + `G2-7`) | Scope | Purpose |
|---|---|---|---|
| `ho.admin` | Head Office | National (`NOIDA`, `GURUGRAM`, `DELHI`, `LUCKNOW`) | All-centre revenue, bookings, parties, memberships, inventory (`G2-12`) |
| `finance.national` | Finance | National | Financial, payment-mode, statutory & centre reports |
| `manager.noida` | Centre Manager | `NOIDA` only | Noida revenue, parties, bookings, inventory, shifts (refused Gurugram/all-centre) |
| `cashier.noida` | Front Office / Cashier | `NOIDA`, `STF-NOIDA-CASH1` | Own till/shift summary, Noida order views, masked membership lookup; **refused centre/all-centre revenue** |
| `crm.noida` | CRM / Party Coordinator | `NOIDA`, `STF-NOIDA-CRM1` | Assigned party Events & membership lookup |
| `cafe.noida` | Café Staff | `NOIDA`, `CAFE_MAIN`, `STF-NOIDA-CAFE1` | Own café outlet shift & order views |
| `activity.noida` | Activity Staff | `NOIDA`, `STF-NOIDA-ACT1` | Own trampoline/activity scan admissions |
| `admin.maker` | National / System Admin | National | ADM19 Maker 1 (cannot self-approve or self-grant Finance) |
| `admin.checker` | National / System Admin | National | ADM19 Checker 2 (approves/rejects `admin.maker` requests) |

---

## 2. Major Components (Section 15 Breakdown)

### A. Early Payment-Card Redactor & Customer PII Crypto (`backend/src/security/`)
- **What it does & why:** Prevents complete payment-card numbers (PANs/CVVs) from ever entering logs, conversation tables, error messages, or AI embeddings (`Section 11`), and encrypts customer phone/email at rest (`G4-5`).
- **How it works internally:** `card-redactor.ts` normalises Devanagari digits (`०-९ -> 0-9`), detects 13–19 digit sequences via boundary-safe regex + Luhn mod-10 checksum / major IIN check, and replaces them with `[REDACTED_PAYMENT_CARD]` at the entry of `handleUserMessage()`, `import-data.ts`, and Fastify's global error handler. `pii-crypto.ts` encrypts phone/email with Node's `aes-256-gcm` (random 12-byte IV + 16-byte auth tag) using keys in `C:\chatbox-data\secrets\pii_keys.json` (Windows user-only ACL), and computes an `HMAC-SHA256` digest (`phone_hmac`) for exact phone lookup while displaying only `98xxxxxx23`.
- **Limitations & extension:** Customer names remain plaintext so PostgreSQL `pg_trgm` fuzzy search works (`G4-5`); key backup of `C:\chatbox-data\secrets\pii_keys.json` is mandatory.

### B. Auth, Server-Side Sessions & ADM19 Maker-Checker (`backend/src/auth/`)
- **What it does & why:** Enforces named staff logins, immediate session invalidation on logout/revocation (`G2-4`), 9-role RBAC (`G2-5`..`G2-12`), and two-person Maker-Checker user administration (`G2-10`, `D05`, `IR-09`).
- **How it works internally:** Passwords use `Argon2id` (`@node-rs/argon2`, 19 MiB memory cost). Sessions store an opaque 256-bit random hex ID in an `HttpOnly; SameSite=Strict` cookie + `x-csrf-token` header validation, enforcing 30-min idle and 12-hour max expiry in PostgreSQL `sessions`, plus 15-min lockout after 5 failed logins. `maker-checker.ts` + DB constraint `chk_maker_not_checker` block self-approval and `FINANCE` self-grant, while trigger `trg_audit_logs_immutable` enforces append-only audit rows (`ADM26`).

### C. Hybrid Intent Engine & Deterministic Detail Extractor (`backend/src/intent/`)
- **What it does & why:** Understands English, Devanagari Hindi, and Roman Hinglish paraphrases without keyword `if/else` trees or a generative LLM (`Section 7`, `G3-1`, `G3-2a`, `G3-3`).
- **How it works internally:**
  1. `maskQueryForIntent()` normalises Unicode/Devanagari digits and masks `<phone>`, `<centre>`, `<day>`, `<date>`.
  2. `LocalOnnxEmbeddingProvider` runs quantized `Xenova/multilingual-e5-small` (`q8` ONNX Runtime on CPU, ~18.5 ms median query latency, cached in `C:\chatbox-data\models`).
  3. Three arms score every intent and fuse (`0.45 * kNN + 0.35 * L2-LogReg + 0.20 * Char-3..5-gram-TFIDF`):
     - Confidence `< 0.48` -> `unsure` ("I'm not sure" + role-permitted suggestions).
     - Top-1 minus Top-2 margin `< 0.020` -> `clarify_ambiguous` (clickable top candidate buttons).
     - `out_of_scope` -> honest `"I can't answer that"`.
  4. `detail-extractor.ts` parses English dates (`chrono-node`), Hindi/Hinglish phrases (`aaj`, `kal` resolved by tense or prompted as Yesterday vs Tomorrow, `parso`, `is hafte`, `pichhle shanivar`, `yesterday vs last Saturday`), phone numbers (`libphonenumber-js`), and fuzzy centre/customer names (`pg_trgm`).
  5. Short detail-only follow-ups (`"only Noida"`, `"and last week?"`) reuse `conversations.last_intent` and `last_slots`.
- **Adding a new capability:** Add 15–30 EN/HI/Hinglish examples + tool binding in `starter-intents.ts` and run `npm run intent:validate`. No routing branches needed.

### D. Data-Adapter Layer & Read-Only Tools (`backend/src/adapters/`, `backend/src/tools/`)
- **What it does & why:** Separates chatbot logic from storage so `LocalPostgresDataAdapter` can later be swapped for `PortalApiDataAdapter` (`Section 17`, `G4-1`), while enforcing Zod input schemas, RBAC, scope filtering, and deterministic arithmetic (`Steps B6 & B7`).
- **Database defense-in-depth:** Runtime backend connects strictly as `chatbox_app`, which holds `SELECT`-only rights on business tables (`orders`, `order_lines`, `bookings`, `memberships`, `customers`, `shifts`, `inventory`, `activity_admissions`) and `INSERT`-only rights on `audit_logs` / `request_logs`.

### E. React Mock Portal Shell & Dockable Chat Assistant (`frontend/src/`)
- **What it does & why:** Provides the read-only filterable Mock Portal pages (`Dashboard`, `Bookings`, `Parties`, `Customers`, `Memberships`, `Products`, `Inventory`, `Reports`, and `User Admin` Maker-Checker) plus a persistent floating chat bubble/window that docks into a right side panel with one click (`G4-3 Option C`).
- **How it communicates:** Same-origin JSON REST + SSE streaming (`POST /api/chat/stream`) proxied by Vite (`/api -> http://127.0.0.1:3100`), carrying current page, selected record ID, active centre, and EN/हिं language on every message.

---

## 3. Mandatory Mermaid Diagrams (Stage 1 Actual Implementation Only)

### Diagram 1: High-Level System Architecture

- **Components & ownership:** Browser SPA (`frontend/`, owned by React/Mantine) communicates over same-origin HTTP/SSE with the Modular Monolith Backend (`backend/`, owned by Fastify/Node.js 24). AI embedding (`Xenova/multilingual-e5-small` via ONNX Runtime CPU) runs in-process behind `EmbeddingProvider`. Data and sessions reside in local `PostgreSQL 18.3` (`5434`), while models, imports, and AES/HMAC keys live outside OneDrive in `C:\chatbox-data`.
- **Inputs / outputs:** User credentials & text queries enter via HTTPS/HTTP localhost; SSE token streams, tables, Recharts payloads, and deep links return to the browser.

```mermaid
flowchart LR
  subgraph Browser["Browser (http://localhost:5173)"]
    PortalUI["Mock Portal Shell + ADM19 Maker-Checker UI"]
    ChatUI["Floating / Dockable Chat Panel (EN / हिं)"]
  end

  subgraph Backend["Node.js 24 + Fastify Modular Backend (127.0.0.1:3100)"]
    Redactor["Card Redactor (Regex + Luhn) & Auth/CSRF Gate"]
    AuthMod["Auth + Argon2id + ADM19 Maker-Checker"]
    IntentMod["Hybrid Intent Engine (kNN + LogReg + Char TF-IDF) + Detail Extractor"]
    AIProvider["EmbeddingProvider Interface (ONNX Runtime CPU: multilingual-e5-small)"]
    ToolReg["Read-Only Tool Registry (Zod + RBAC + Scope Filter + Templates)"]
    Adapter["BusinessDataAdapter (LocalPostgresDataAdapter)"]
  end

  subgraph Storage["Local Windows Storage (No Docker, No Redis)"]
    PG[("PostgreSQL 18.3 (Port 5434)\nRole: chatbox_app (SELECT-only business,\nINSERT-only audit_logs)")]
    DataDir[("C:\\chatbox-data\\\nimports/ | models/ | secrets/")]
  end

  PortalUI <-->|"JSON REST + Cookie + CSRF"| Redactor
  ChatUI <-->|"JSON + SSE Stream (/api/chat/stream)"| Redactor
  Redactor --> AuthMod
  Redactor --> IntentMod
  IntentMod <--> AIProvider
  AIProvider -.->|"Loads int8 ONNX"| DataDir
  IntentMod --> ToolReg
  ToolReg --> Adapter
  AuthMod <--> PG
  Adapter <-->|"Parameterized SQL"| PG
  Adapter -.->|"AES-256-GCM / HMAC keys"| DataDir
```

---

### Diagram 2: Complete User-Query Lifecycle (Stage 1)

- **Components & communication:** Tracing a single chat turn from `DockableChatAssistant.tsx` through `POST /api/chat/stream` -> `AssistantEngine.handleUserMessage()` -> `executeTool()` -> `LocalPostgresDataAdapter` -> SSE response & telemetry logging.

```mermaid
sequenceDiagram
  actor Staff as Logged-in Staff User
  participant UI as Dockable Chat UI
  participant API as Fastify (/api/chat/stream)
  participant Sec as Card Redactor & Session/CSRF
  participant Eng as AssistantEngine (Hybrid A+B+C)
  participant Tool as ToolRegistry (RBAC + Scope)
  participant DB as PostgreSQL 18 (chatbox_app)

  Staff->>UI: Types query (EN / Hindi / Hinglish)
  UI->>API: POST /api/chat/stream (message, convId, page, record, centre, lang)
  API->>Sec: Validate HttpOnly session cookie + x-csrf-token
  Sec->>Sec: redactPaymentCards(message) BEFORE any log/DB/AI
  alt Payment-Card PAN Detected
    Sec->>DB: Persist [REDACTED_PAYMENT_CARD] + request_log(card_redacted=true)
    API-->>UI: SSE warning ("Never enter payment-card details")
  else Safe Query
    Sec->>Eng: Extract dates (EN/HI/Hinglish), phone, pg_trgm centre/customer
    Eng->>Eng: Check follow-up carry-over OR score Hybrid (kNN + LogReg + Char TF-IDF)
    alt Confidence < 0.48 (Unsure) or Margin < 0.020 (Ambiguous) or Missing Slot
      Eng->>DB: Save conversation state & request_log
      API-->>UI: SSE honest prompt + clickable option chips
    else Out-of-Scope Intent
      Eng->>DB: Save request_log(out_of_scope)
      API-->>UI: SSE "I can't answer that"
    else Matched Business Tool
      Eng->>Tool: executeTool(toolName, validatedArgs, sessionUser)
      Tool->>Tool: Verify role permission + inject server-side centre/shift/Event scope
      alt Permission or Scope Refused
        Tool->>DB: Append audit_logs(TOOL_ACCESS_REFUSED)
        API-->>UI: SSE refusal message (no numbers leaked)
      else Authorised
        Tool->>DB: Read-only parameterized query via BusinessDataAdapter
        DB-->>Tool: Exact rows / aggregates
        Tool->>DB: Append audit_logs(TOOL_EXECUTED) & request_logs
        API-->>UI: Stream SSE tokens + Table + Chart + DeepLink payload
      end
    end
  end
```

---

### Diagram 7 (Stage 1 RBAC Scope): Role-Based Access & Maker-Checker Lifecycle

- **Ownership & guardrails:** Owned by `auth-service.ts`, `maker-checker.ts`, and `tool-registry.ts`, backed by PostgreSQL constraints (`chk_maker_not_checker` and append-only `trg_audit_logs_immutable`).

```mermaid
flowchart TD
  Boot["One-Time CLI Bootstrap (G2-13)\nCreates admin.maker + admin.checker -> Locks system_bootstrap_lock"] --> Maker["Maker (National/System Admin 1)\nInitiates User/Role/Revoke Request (ADM19)"]
  Maker -->|"IR-09 Check"| FinSelf{"Self-granting\nFINANCE role?"}
  FinSelf -->|"Yes"| Block1["403 Blocked + Audit"]
  FinSelf -->|"No"| Queue["Pending Row in admin_change_requests"]
  Queue --> Checker["Checker (National/System Admin 2)\nReviews Request"]
  Checker -->|"D05 Check (App + DB Constraint)"| SameUser{"checker_id ==\nmaker_id?"}
  SameUser -->|"Yes"| Block2["403 Blocked: Maker Cannot Self-Approve"]
  SameUser -->|"No"| Apply["Apply Role + Centre/Staff Scope\nInvalidate target user sessions\nAppend immutable audit_logs row"]
```

---

### Diagram 9: Database Entity-Relationship Diagram (Stage 1 Schema)

- **Ownership:** Schema owned by `chatbox_owner` (migrations `001` & `002`); queried at runtime by `chatbox_app` (least-privilege).

```mermaid
erDiagram
  centres ||--o{ user_centre_access : "scopes"
  roles ||--o{ role_permissions : "grants"
  roles ||--o{ users : "assigned_to"
  users ||--o{ user_centre_access : "has_scope"
  users ||--o{ sessions : "authenticates"
  users ||--o{ admin_change_requests : "initiates_or_approves"
  users ||--o{ conversations : "owns_privately"
  conversations ||--o{ conversation_messages : "contains"
  users ||--o{ audit_logs : "audited_in"
  users ||--o{ request_logs : "telemetry"

  centres ||--o{ customers : "home_centre"
  centres ||--o{ shifts : "operates"
  centres ||--o{ orders : "records"
  shifts ||--o{ orders : " collects"
  customers ||--o{ orders : "places"
  orders ||--o{ order_lines : "line_items"
  products ||--o{ order_lines : "sold_as"
  centres ||--o{ bookings : "hosts"
  customers ||--o{ bookings : "books"
  centres ||--o{ memberships : "enrols"
  customers ||--o{ memberships : "holds"
  centres ||--o{ inventory : "stocks"
  products ||--o{ inventory : "tracked_in"
  centres ||--o{ activity_admissions : "admits"
  import_batches ||--o{ staging_raw_rows : "stages"
```

---

### Diagram 10: Local Deployment & Infrastructure Architecture (Windows 11)

- **Boundaries:** Confirms zero Docker, zero Redis, zero cloud AI calls, and separation between the OneDrive-synced Git working folder (code, docs, DEMO generator script only) and `C:\chatbox-data` (unsynced local imports, ONNX model cache, and AES/HMAC PII keys).

```mermaid
flowchart TB
  subgraph Win11["Local Windows 11 Machine (AMD Ryzen 7 4800H — CPU Execution Only)"]
    subgraph SyncedRepo["C:\\Users\\Aryan\\OneDrive\\Desktop\\chatbox (Git Repo -> GitHub Public)"]
      Code["shared/ + backend/ + frontend/ + scripts/ + docs/"]
      GitIgnore[".gitignore blocks .env, node_modules, data, secrets, models, logs"]
    end

    subgraph UnsyncedData["C:\\chatbox-data (Outside OneDrive & Outside Git)"]
      Imports["imports\\demo_v1\\ (CSV & XLSX exports)"]
      Models["models\\Xenova\\multilingual-e5-small (int8 ONNX)"]
      Secrets["secrets\\pii_keys.json (Windows User-Only ACL: AES-256-GCM + HMAC)"]
    end

    subgraph LocalServices["Local Native Processes"]
      ViteProc["Vite Dev Server (:5173)\nProxies /api -> 127.0.0.1:3100"]
      FastifyProc["Node.js v24.22.3 + Fastify (:3100)"]
      PGService["Windows Service: postgresql-x64-18 (:5434)\nDB: chatbox_admin (chatbox_owner / chatbox_app)"]
    end
  end

  Code --> ViteProc
  Code --> FastifyProc
  FastifyProc --> Models
  FastifyProc --> Secrets
  FastifyProc --> PGService
  Imports -->|"npm run data:import"| PGService
```
