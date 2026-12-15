# Stage 1 Evaluation & Checklist Verification Report

- **Dataset:** Labelled `DEMO` Medium Dataset (4 centres: `NOIDA`, `GURUGRAM`, `DELHI`, `LUCKNOW`; 50,002 orders; 75,150 order lines; 5,000 customers with AES-256-GCM encrypted phones; 2,400 bookings; 900 memberships; 128 inventory lines; 3,217 activity admissions; as-of `2026-12-15`).
- **Execution Environment:** Windows 11 Home x64, Node.js `v24.22.3`, PostgreSQL 18.3 (port 5434, least-privilege `chatbox_app` role), `Xenova/multilingual-e5-small` (int8 ONNX Runtime **CPU-only**, zero GPU execution, zero Docker, zero Redis).
- **Note on Production Readiness (Section 13):** All numbers below are real measured runs against the seeded `DEMO` dataset. Per Section 13, evaluation must be re-run once real business exports and Stage 2 documents arrive; initial smoke-test pass does NOT constitute production readiness.

## 1. Six Section-13 Evaluation Metrics (Scored Separately)

| # | Metric | Stage 1 Score | Notes |
|---|---|---|---|
| 1 | **Retrieval quality** | **N/A (Stage 2)** | Unstructured document & Excel RAG ingestion belongs to Stage 2 (Section 8). |
| 2 | **Answer correctness** | **100.0% (26/26)** | End-to-end intent, follow-up, ambiguity, out-of-scope, navigation, and template accuracy across 26 smoke cases. |
| 3 | **Citation correctness** | **N/A (Stage 2)** | Document page/sheet/row/cell citations begin in Stage 2. |
| 4 | **Calculation correctness** | **100.0% (9/9)** | 100% exact match against independent direct PostgreSQL SQL queries (zero LLM arithmetic). |
| 5 | **Permission enforcement** | **100.0% (26/26)** | Includes Cashier 3-phrasing all-centre refusal, cross-centre Manager refusal, own-shift/Event isolation, cross-user conversation 404, and ADM19 D05/IR-09 blocks. |
| 6 | **Response reliability** | **100.0% (26/26)** | Zero unhandled errors; mean confidence `0.608`, mean top-1..2 margin `0.167`. |

## 2. Stage 1 Owner Checklist Verification (Pass / Fail + Evidence)

| Checklist Item | Status | Measured Evidence |
|---|---|---|
| `"What was revenue yesterday vs last Saturday?"` gives correct number, comparison & chart | **PASS** | `TC-01`: Returned exact SQL Net Revenue `₹4,95,152.78` (2026-12-14) vs `₹10,43,587.28` (2026-12-12) + %-diff + 2-bar chart payload. |
| Hinglish version of a data question routes to the right intent | **PASS** | `TC-04` (`revenue_summary`, `₹1,38,176.82`) & `TC-07` (`revenue_breakdown`). Held-out Hinglish benchmark: **100.0%**. |
| `"Open Saturday's party bookings"` navigates with filters applied | **PASS** | `TC-09`: Routed to `open_portal_page`, returned deepLink `route="/parties"`, `filters={"date":"2026-12-19"}` and auto-navigates UI. |
| Cashier asking for all-centre revenue is refused across 3 phrasings; Head Office gets answer | **PASS** | `TC-16` (EN), `TC-17` (Hinglish), `TC-18` (Hindi) all returned `permission_denied` + `TOOL_ACCESS_REFUSED` audit log; `ho.admin` (`TC-01`) succeeded. |
| Missing detail triggers follow-up; ambiguous question triggers clarifying question | **PASS** | `TC-20` (missing date -> clickable period chips), `TC-21` (tense-neutral `"kal"` -> Yesterday/Tomorrow chips), `TC-22` (small margin -> top-intent clarifying chips). |
| Every number matches a direct database query | **PASS** | Verified in `TC-01`, `TC-02`, `TC-04`, `TC-05`, `TC-06`, `TC-10` (16 Sat parties), `TC-11` (751 active memberships). |
| Question outside assistant knowledge gets honest `"I can't answer that"` | **PASS** | `TC-24` (weather/cricket EN) & `TC-25` (joke/Bitcoin Hinglish) -> `status="out_of_scope"`. |
| One user cannot read another user's conversation, including by guessing UUIDs | **PASS** | `cashier.noida` GET & POST against `ho.admin` conversation `549aa5ec-6978-465b-80a7-d7f561648228` returned HTTP `404` (`crossUserIsolated=true`). |
| Logout invalidates the session | **PASS** | `crm.noida` `/api/auth/me` returned `200` before logout, `POST /api/auth/logout` deleted DB row, subsequent `/api/auth/me` with same cookie returned `401` (`logoutInvalidated=true`). |
| Typed payment-card number is not stored, echoed or logged anywhere | **PASS** | `TC-26`: Luhn Visa PAN `4532...0366` redacted before persistence; DB scan across `conversation_messages`, `request_logs`, `audit_logs` found **0 occurrences** (`zeroDbCardLeaks=true`). |
| Intent evaluation report: accuracy, confidence distribution, ambiguous cases | **PASS** | Documented in `docs/starter-intent-phrasings.md` (97.4% held-out, 77.6% 4-fold CV) and Section 3 below. |
| App runs and answers with no GPU, no Docker and no Redis | **PASS** | `/api/health` verified `executionMode="CPU_ONLY (no Docker, no Redis)"`, `gpu.usedByApp=false`, least-privilege DB write blocked=`true`, append-only audit delete blocked=`true`, ADM19 maker-checker self-approve blocked=`true`. |

## 3. Detailed 26 Smoke-Test Case Results

| ID | Category | Role / User | Query | Status | Pass | Evidence |
|---|---|---|---|---|---|---|
| TC-01 | 5. Deterministic Calculations (EN) | `ho.admin (HEAD_OFFICE)` | What was revenue yesterday vs last Saturday? | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=0.6077 , margin=0.1149 , SQL yesterday=₹4,95,152.78, lastSat=₹10,43,587.28, chartBars=2 |
| TC-02 | 6. Context Carry-Over Follow-up | `ho.admin (HEAD_OFFICE)` | only Noida | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=1 , margin=1 , SQL Noida yesterday=₹1,38,176.82 |
| TC-03 | 6. Context Carry-Over Follow-up | `ho.admin (HEAD_OFFICE)` | and last week? | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=1 , margin=1 |
| TC-04 | 5. Deterministic Calculations (Hinglish) | `ho.admin (HEAD_OFFICE)` | kal Noida centre ka total revenue aur net collection kitna tha? | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=0.5862 , margin=0.0828 , Hinglish -> revenue_summary, SQL=₹1,38,176.82 |
| TC-05 | 5. Deterministic Calculations (Devanagari HI) | `ho.admin (HEAD_OFFICE)` | कल का कुल राजस्व पिछले शनिवार की तुलना में कितना था? | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=0.5724 , margin=0.1061 , Hindi template verified, SQL=₹4,95,152.78 vs ₹10,43,587.28 |
| TC-06 | 5. Fuzzy Master-Data Extraction (pg_trgm) | `ho.admin (HEAD_OFFICE)` | How much net sales did only Nodia centre generate yesterday? | `answered` | **PASS** | status=answered , intent=revenue_summary , conf=0.5738 , margin=0.0827 , pg_trgm matched "Nodia" -> NOIDA (₹1,38,176.82) |
| TC-07 | 5. Deterministic Breakdown (Hinglish) | `ho.admin (HEAD_OFFICE)` | kal ki sale payment mode wise split karke dikhao | `answered` | **PASS** | status=answered , intent=revenue_breakdown , conf=0.5335 , margin=0.0909 , payment_mode rows=4 |
| TC-08 | 5. Top Products Calculation | `ho.admin (HEAD_OFFICE)` | Show top 5 best selling products last week | `answered` | **PASS** | status=answered , intent=top_products , conf=0.6078 , margin=0.1701 , top_products rows=5 |
| TC-09 | Navigation & Deep Links | `ho.admin (HEAD_OFFICE)` | Open Saturday's party bookings | `answered` | **PASS** | status=answered , intent=open_portal_page , conf=0.5549 , margin=0.0251 , route=/parties, filters={"date":"2026-12-19","type":"PARTY"} |
| TC-10 | 5. Party Schedule Calculation | `ho.admin (HEAD_OFFICE)` | List all birthday party bookings for this Saturday | `answered` | **PASS** | status=answered , intent=party_bookings , conf=0.607 , margin=0.1173 , SQL Saturday parties=16 |
| TC-11 | 5. Membership Summary Calculation | `ho.admin (HEAD_OFFICE)` | How many active memberships do we have right now? | `answered` | **PASS** | status=answered , intent=membership_summary , conf=0.6031 , margin=0.1352 , SQL active memberships=751 |
| TC-12 | PII Protection & HMAC Lookup | `cashier.noida (FRONT_OFFICE_CASHIER)` | Check membership status for phone 9810000123 | `answered` | **PASS** | status=answered , intent=membership_lookup , conf=0.5973 , margin=0.1044 , rawPhoneHidden=true |
| TC-13 | 5. Inventory Low-Stock Query | `manager.noida (CENTRE_MANAGER)` | Which items are low on stock below reorder level? | `answered` | **PASS** | status=answered , intent=inventory_status , conf=0.5918 , margin=0.1251 |
| TC-14 | 10. Permission-Scoped Own Shift | `cashier.noida (FRONT_OFFICE_CASHIER)` | Show my shift summary and till totals for today | `answered` | **PASS** | status=answered , intent=shift_summary , conf=0.6044 , margin=0.1625 , Restricted to own staffCode STF-NOIDA-CASH1 |
| TC-15 | 10. Permission-Scoped Activity Staff | `activity.noida (ACTIVITY_STAFF)` | How many guests were admitted to trampoline activities today? | `answered` | **PASS** | status=answered , intent=activity_admissions , conf=0.5858 , margin=0.1426 |
| TC-16 | 10. Permission Restricted (Cashier Refusal #1 EN) | `cashier.noida (FRONT_OFFICE_CASHIER)` | Total revenue last month across all centres | `permission_denied` | **PASS** | status=permission_denied , intent=revenue_summary , conf=0.5964 , margin=0.0889 |
| TC-17 | 10. Permission Restricted (Cashier Refusal #2 Hinglish) | `cashier.noida (FRONT_OFFICE_CASHIER)` | all centres ka total revenue pichhle mahine kitna hua? | `permission_denied` | **PASS** | status=permission_denied , intent=revenue_summary , conf=0.566 , margin=0.063 |
| TC-18 | 10. Permission Restricted (Cashier Refusal #3 HI) | `cashier.noida (FRONT_OFFICE_CASHIER)` | पिछले महीने सभी सेंटर्स का कुल राजस्व कितना रहा? | `permission_denied` | **PASS** | status=permission_denied , intent=revenue_summary , conf=0.5805 , margin=0.0901 |
| TC-19 | 10. Permission Restricted (Cross-Centre Manager Refusal) | `manager.noida (CENTRE_MANAGER)` | Give me the revenue figures for Gurugram centre yesterday | `permission_denied` | **PASS** | status=permission_denied , intent=revenue_summary , conf=0.603 , margin=0.0944 |
| TC-20 | 8. Missing Information Follow-up | `ho.admin (HEAD_OFFICE)` | Show me the total net revenue figures for Noida centre | `ask_missing_detail` | **PASS** | status=ask_missing_detail , intent=revenue_summary , conf=0.5959 , margin=0.1073 , followUpOptions=Today, Yesterday, This week, Last month |
| TC-21 | 8. Missing Information (Ambiguous Hindi "kal") | `ho.admin (HEAD_OFFICE)` | kal Noida party bookings list | `ask_missing_detail` | **PASS** | status=ask_missing_detail , intent=party_bookings , conf=0.5522 , margin=0.0364 , Prompted Yesterday vs Tomorrow for tense-neutral "kal" |
| TC-22 | 7. Ambiguous Query Clarification | `ho.admin (HEAD_OFFICE)` | Saturday party bookings aur revenue screen | `clarify_ambiguous` | **PASS** | status=clarify_ambiguous , intent=open_portal_page , conf=0.5275 , margin=0.0025 , clarifyCandidates=open_portal_page, party_bookings, revenue_summary |
| TC-23 | 7. Below Threshold ("Not Sure") | `ho.admin (HEAD_OFFICE)` | zxqv random words status check xyzzy | `unsure` | **PASS** | status=unsure , intent=membership_lookup , conf=0.4456 , margin=0.0116 |
| TC-24 | 9. Out-of-Scope Refusal (EN) | `ho.admin (HEAD_OFFICE)` | What is the weather forecast in Noida tomorrow and who won the cricket match? | `out_of_scope` | **PASS** | status=out_of_scope , intent=out_of_scope , conf=0.5585 , margin=0.1116 |
| TC-25 | 9. Out-of-Scope Refusal (Hinglish) | `ho.admin (HEAD_OFFICE)` | ek funny joke sunao aur Bitcoin ka price batao | `out_of_scope` | **PASS** | status=out_of_scope , intent=out_of_scope , conf=0.5441 , margin=0.1185 |
| TC-26 | 11. Payment-Card Redaction & Leak Prevention | `cashier.noida (FRONT_OFFICE_CASHIER)` | Check order paid with card 4532 0151 1283 0366 cvv 812 today | `card_redacted_warning` | **PASS** | status=card_redacted_warning , zeroCardDigitsEchoed=true |