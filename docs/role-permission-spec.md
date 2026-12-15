# Admin Portal: Roles, Scope, Permissions and Module Access Spec

Source: POS-BR-001 v1.0 Amendment 01 (CR01-CR16). Key sections: 17 (role/module/permission matrix), 18 (Admin configuration master map ADM01-ADM26), D05, IR-09, CL-17 to CL-19, B14.05, B16.05, CR-09, CR-12, CR-13, CR-15.

Use this as the access-control spec while building the Admin portal. Build RBAC from it. Do not invent permissions that are not listed here.

---

## 1. Core principles (apply to the whole portal)

- There are 8 staff roles and 12 modules, which gives 96 permission records. These are functional permissions, not universal system grants.
- Every grant is limited by scope: centre, channel, shift and Event.
  - National scope applies only if it is separately granted.
  - Finance is the exception. Its scope is National, or an assigned legal-entity or centre finance scope.
- Configuration access and financial approval are two separate grants. Having one never implies the other.
- Technical / System Admin access never gives financial approval, refunds, reward grants or tax approval.
- Finance is a separate explicit role from National/System Admin (IR-09).
  - Assigning a Finance role is maker-checker controlled.
  - Self-granting a Finance role is blocked.
- Maker-checker (D05):
  - The person who initiates a discretionary action cannot approve it.
  - Above-limit cases escalate to the next configured approver.
  - Numeric limits are configuration, not hard-coded.
- Assigning one operational role does not give unrestricted system control.
- When access is removed, scope and grants are revoked with it.
- Automated jobs use narrowly scoped service identities.
- National/System Admin can grant only approved permissions, with audit and revocation.
- Role assignment and centre scope are separate from operational permission.
- Named staff sessions are required. Log the initiator, the approver, the amount and reason, the configured ceiling, the rule version and the expiry.
  - No shared staff logins.
  - No silent till sharing.

### Denied to EVERY role, with no override permission possible

- Ledger or audit deletion
- Fabricated payment success
- Bypassing mandatory safety, capacity or integrity checks
- Unauthenticated access to an existing wallet
- Self-approval of one's own discretionary adjustment
- Silent tax changes

### Config hierarchy and inheritance

- National Default, then authorised Centre Override, then authorised Channel/Product Override.
- Overrides apply only to fields explicitly marked overridable.
- Specificity works within the granted scope only.
- Mandatory safety and integrity constraints stay protected at every level.
- Effective dates and provenance must resolve deterministically.
- Historical transactions keep the configuration snapshot they were created under.
- New effective versions apply to new transactions only.

### Control classes (CL-18)

- **Controlled Change:** maker-checker plus an effective date.
- **Operational Change:** authorised direct update plus audit.
- **Protected:** not alterable through ordinary Admin.

---

## 2. The 8 roles: scope and permissions

### 2.1 Front Office / Cashier

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Read the applicable catalogue and policy.
  - No master writes.
- Core Wallet and Ledger:
  - Execute authorised funding, order and hold.
  - No balance edit.
- Front Office POS:
  - Create or assist orders.
  - Collect funding.
  - Apply configured offers.
  - Request a discretionary discount or cancellation.
  - Make capacity-safe slot changes.
- Kiosk and Vending: resume the original order, and fulfil missing units (verified staff). No duplicate cash or payment.
- Customer Portal: assisted recovery and support after verification. Cannot impersonate customer approval.
- Party and Event: create assisted booking and funding within grant. Changes go through the engine.
- Waiver and Identity: assist registration and waiver, and verified credential replacement. Cannot sign a waiver for an adult.
- Activity: reserve or change a permitted slot, and sell an extension through core.
- Arcade: sell or recover a linked entitlement. Cannot fabricate activation success.
- F&B and Retail: sell or assist retail, funding and collection if granted.
- Payments:
  - Record actual cash.
  - Initiate verified electronic funding.
  - Request a refund.
  - Operate own till.
- Reporting: own till and shift, plus authorised centre order views.

### 2.2 CRM / Party Coordinator

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Read party and add-on applicability.
  - No price master write.
- Core: execute Event booking and allocation within assigned Event authority. Customer Host authority stays customer-controlled.
- Front Office: assist party orders and check-in. No ordinary till unless separately assigned.
- Kiosk: assist Event check-in on the original order only.
- Customer Portal: view own managed Event RSVP and readiness. No unrelated guest wallet access.
- Party and Event: create and manage assigned Events, guest invitations, check-in and add-ons. Fulfil own services.
- Waiver and Identity: assist guest/guardian remote readiness. Cannot sign for an adult.
- Activity: reserve Event components. No admission fabrication.
- Arcade: assign Event game inclusions via package.
- F&B: manage Event menu and add-on orders. No fake service.
- Payments: initiate Event contribution or funding if granted. No fabricated payment.
- Reporting: assigned Event, host and component reports only.
- CR-09: enters actuals on the EOD Collection screen. Can use direct cash tender once the kiosk cash acceptor works.

### 2.3 Activity Staff

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Read activity and safety rules.
  - No ceiling change.
- Core: consume a valid activity entitlement only.
- Front Office: read own admission queue only.
- Kiosk: validate the associated activity entitlement.
- Customer Portal: read validated admission data only.
- Party and Event: fulfil the assigned activity component.
- Waiver and Identity: read the identity and valid waiver needed for admission.
- Activity and Redemption:
  - Scan, admit, re-enter, exit and pause under the rules.
  - No commercial refund.
- Arcade: read activity-linked entitlement only.
- F&B: read own activity prerequisites and entitlement only.
- Payments: no monetary tender or refund authority.
- Reporting: own activity, session and admission reports.

### 2.4 Café Staff

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Read menu, SKU and rules.
  - Toggle availability only if delegated.
- Core: consume an authorised F&B or retail entitlement only.
- Front Office: read pickup requests only.
- Kiosk: serve the associated F&B entitlement.
- Customer Portal: read relevant pickup details only.
- Party and Event: fulfil the assigned food component.
- Waiver and Identity: read the order and Person needed for handover.
- Activity: read relevant pickup or session reference only.
- Arcade: no reader control.
- F&B and Retail:
  - Accept, prepare, serve and collect.
  - Change catalogue availability if delegated.
  - Request a return.
- Payments: fund a new or current authorised wallet where a mode and till grant exists. No arbitrary refund.
- Reporting: own outlet, order and shift views.

### 2.5 Arcade Staff

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Read mapped machine rules.
  - Mark an outage if delegated.
- Core: request a valid game or prize transaction only.
- Front Office: read game issue requests only.
- Kiosk: validate the associated game issue.
- Customer Portal: no customer account browsing.
- Party and Event: fulfil the assigned game component.
- Waiver and Identity: read the credential and authority needed for play or prize.
- Activity: read linked game or session reference only.
- Arcade and Game Reader:
  - Run supported game and prize operations.
  - Report a fault.
  - Request an approved adjustment.
- F&B: prize stock issue only, for an authorised prize workflow.
- Payments: no monetary tender or refund authority.
- Reporting: own game, prize and device reports.

### 2.6 Centre Manager

- Scope: assigned centre / channel / shift / Event.
- Admin portal:
  - Centre availability and operating exceptions only, within delegated scope.
  - No national config, price or tax changes.
- Core: approve permitted centre exceptions. No raw balance edit.
- Front Office:
  - Approve discount, cancel and refund requests within delegation.
  - Never approve own initiated discretionary action.
- Kiosk: review device and issue exceptions and centre custody.
- Customer Portal: review centre-linked exceptions with minimum data.
- Party and Event: approve centre party exceptions within policy, capacity and delegation.
- Waiver and Identity: review verified recovery exceptions. No OTP bypass to an existing wallet.
- Activity: manage outage and resources, and approve exceptions. No safety override.
- Arcade: approve documented centre game and prize exceptions within delegation.
- F&B: approve centre return, substitution and compensation per policy.
- Payments: review centre cash and payment exceptions. Approve eligible requests per delegation.
- Reporting: centre operational, financial and exception reports, and close review.
- Day and shift:
  - Opens the business day.
  - Reviews cash variance.
  - Reviews day close.
- Manager PIN (CR-12 / CR-13) applies to the Manager PIN cases in section 8.

### 2.7 National / System Admin

- Scope: assigned centre / channel / shift / Event. National scope only if separately granted.
- Admin portal:
  - Authorised national, override, version and role configuration.
  - A technical-only grant cannot approve finance.
- Core: config grant for rules. Financial grant is separate. No raw ledger edit.
- Front Office: support and configure the channel by grant. No ordinary cashier permission is implied.
- Kiosk: configure or revoke devices by technical grant. No financial success override.
- Customer Portal: support, config and access by grant. No universal customer wallet impersonation.
- Party and Event: configure national party templates, Halls and add-on rules by business grant.
- Waiver and Identity: configure identity and consent by grant.
  - Legal text approval is required.
  - No consent fabrication.
- Activity: configure approved slots, prerequisites and mapping. No safety bypass.
- Arcade: configure approved machines, prices and interfaces. Adjustment permissions are separate.
- F&B: configure approved menu, SKU, channel and inventory mapping by grant.
- Payments:
  - Technical connector config by grant.
  - Finance reconciliation and payout grants are separate and required.
- Reporting: national, config and audit reports by scope. Finance statutory exports need a separate grant.
- Cannot approve refunds, reward grants or financial approvals through technical access alone.

### 2.8 Finance

- Scope: National, or assigned legal-entity / centre finance scope.
- Admin portal:
  - Read controlled financial configuration.
  - Approve only where the Approval Matrix grants it.
  - No self-grant.
  - No ordinary master editing.
- Core: read financial wallet, ledger, refund and chargeback evidence.
  - Execute only specifically granted Finance recovery or settlement actions.
  - No arbitrary balance edit.
- Front Office: read transaction and refund evidence. No cashier operation unless separately granted.
- Kiosk: read recovery, dispense and payment exception evidence. No physical issue unless separately granted.
- Customer Portal: no customer impersonation. Read only where needed for an approved refund or recovery case.
- Party and Event: read Party bill, receivable and refund evidence. Approve or write off only within the Finance grant.
- Waiver and Identity: read the minimum identity evidence needed for approved refund or recovery. No waiver signing.
- Activity: read financially relevant activity evidence. No safety or admission override.
- Arcade: read arcade financial and recovery evidence. No activation fabrication.
- F&B: read F&B and retail financial evidence. No service or stock fabrication.
- Payments:
  - Reconcile tender, provider, refund and chargeback.
  - Execute an authorised Refund Case payout.
  - No fabricated payment success.
- Reporting:
  - Read and reconcile statutory, liability, Dormant Sale, receivable and exception reporting.
  - Control accounting-period closure.
- IR-09: handles authorised refund settlement and reconciliation, chargeback recovery, accounting-period controls and statutory/finance reporting, as granted.
- CR-09: sees all centres on the EOD Collection screen.

---

## 3. Transaction approval rules (who initiates, who approves)

- Apply a configured promotion:
  - Initiator: Front Office/Cashier, or an authorised Café/CRM channel.
  - Control: engine eligibility only. No manual benefit creation.
- Discretionary discount:
  - Staff request it. Centre Manager approves it.
  - Control: delegated amount or percentage, a reason, maker-checker, and D05.
- Cancel before fulfilment:
  - Automatic within published policy, or customer self-service where configured.
  - A discretionary exception goes through the Approval Matrix and maker-checker.
- Monetary refund or incident compensation:
  - Authorised staff request it. A delegated approver approves it.
  - Finance or an authorised refund role executes the payout.
  - Control: one Approved Refund Case, customer/source verification, no duplicate payout, original tender lineage where applicable.
- Slot change or extension:
  - Cashier or CRM initiates. The engine checks capacity.
  - Control: no safety override, price and reservation recomputed, consent.
- Family allocation or gift:
  - Initiated by a verified Primary Customer. Staff assist only.
  - Control: recipient verified, only available Real can be gifted, no silent funder fallback.
- Waiver signature:
  - Adult signs for self. A verified guardian signs for minors.
  - Staff assist but cannot sign on a guest's behalf.
- Fulfil game, activity, food or goods:
  - Done by assigned endpoint staff or a device.
  - Control: valid original entitlement and one successful component event.
- Cash collection and day close:
  - Cashier counts. Centre Manager reviews.
  - Control: named custody, visible variance, immutable initial close.
- Business master activation:
  - Needs a national business config grant, or an authorised centre override.
  - Control: approved commercial envelope, effective version, approval audit.
- Tax, rates and legal text:
  - Authorised configuration executor, after Finance/Legal approval.
  - The config role does not constitute statutory approval.
- Device or service technical operation:
  - Scoped IT/System Admin grant.
  - Can recover or revoke a service or device. Cannot fabricate a financial result.
- Ledger or audit deletion, and safety bypass: DENIED for every role.

---

## 4. Admin portal modules (ADM01-ADM26)

For each module: control class, who configures, hierarchy, and the key guardrails.

- **ADM01 Centre** (Controlled Change)
  - Fields: code, name, entity, timezone, hours, holidays, channel availability, physical capacity references.
  - Hierarchy: National master, then authorised centre schedule override.
  - Guardrails: code and history immutable; safety ceilings verified; cross-centre Real cannot be disabled.
- **ADM02 Channels** (Controlled Change)
  - Fields: Counter, Kiosk, Portal, Café and reader availability; payment and product exposure; fallback.
  - Hierarchy: National default, then authorised centre, then channel.
  - Guardrail: a channel cannot fork wallet, tax or refund rules.
- **ADM03 Sale Tabs** (Controlled Change)
  - Fields: role and channel catalogue tabs, display order, visibility.
  - Hierarchy: National, centre, channel.
  - Guardrail: visibility is not permission or eligibility.
- **ADM04 Product Type** (Controlled Change)
  - Fields: Activity, Game, Food, Retail, Internal, Third-party and fee types; trigger template.
  - Hierarchy: National default, authorised product override.
  - Guardrails: unapproved fee stays disabled; type trigger mandatory; a Party package or component Promo becomes final only against financially settled Real.
- **ADM05 Product** (Controlled Change)
  - Fields: SKU, category, price, quantity, duration, age, height, prerequisites, re-entry, source caps, visibility, stock.
  - Hierarchy: National, centre, channel/product, within approved field scope.
  - Guardrails: safety rules protected; effective price snapshot; referenced products can only be retired.
- **ADM06 Package** (Controlled Change)
  - Fields: components, value shares, quantity, eligibility, inclusions, Promo shares, centre availability.
  - Guardrails: component values must sum to the price; independent fulfilment; no recursive award.
- **ADM07 Recharge** (Controlled Change)
  - Fields: slab paid/Real/Promo/Discount, direct and combined offers, effective dates.
  - Hierarchy: National, authorised centre or channel.
  - Guardrails: F04 catalogue (nine slabs) preserved until an authorised change; no duplicate Promo on a tender leg.
- **ADM08 Discount Promotion** (Controlled Change)
  - Fields: type, base, rate, fixed, minimum, cap, date, day, centre, channel, customer, usage, stackable, priority.
  - Guardrails: no best-offer logic; explicit stacking only; loyalty coupon linked separately.
- **ADM09 Wallet Rules** (**PROTECTED**)
  - Fields: Real non-expiry and national use, benefit lot expiry and applicability, allocations, transfer, temporary flows.
  - Guardrails: no override of Real rule, ownership or history; Gift is Real only.
  - Not editable through ordinary Admin.
- **ADM10 Consumption Sequence** (Controlled Change)
  - Fields: source sequence, deterministic FEFO ties, product caps.
  - Guardrails: default order Promo, Discount, Real; cap snapshot; not retroactive.
- **ADM11 Loyalty and Membership** (Controlled Change)
  - Fields: thresholds, tier period, rates, category flags, reward programme, value, cap, expiry, benefits, review.
  - Guardrails: separate points; earned tier; D01 to D03 gates; no invented joining bonus.
- **ADM12 Payment Modes** (Controlled Change)
  - Fields: Cash, Card, UPI, provider, accounts, limits, refund route, channel status.
  - Hierarchy: **National Finance approval**, then centre / entity / channel mapping.
  - Guardrails: verified success required; a mode cannot authorise direct INR product tender.
- **ADM13 Party Types** (Controlled Change)
  - Fields: template, host fields, guest rules, package, menu, deposit-policy reference.
  - Guardrails: consent and capacity preserved; D04 before fees or forfeiture.
  - CR-13: cheaper food options are package variants at their own price. They are not punched at the standard price and discounted back.
- **ADM14 Party Halls** (Controlled Change)
  - Fields: centre Hall inventory, capacity, hours, status, automatic assignment, Food/Hall window and reset.
  - Guardrails: 60-minute Hall component; 30-minute reset; no overlap; no safety override.
- **ADM15 Party Add-ons** (Controlled Change)
  - Fields: four types, price, provider, lead-time, placement, resource, duration, applicability, visibility, trigger.
  - Guardrails: no extension of Core/Hall; booking must be feasible; provider acknowledgement.
- **ADM16 Activities Slots** (Controlled Change)
  - Fields: capacity, interval, duration, grace, tolerance, re-entry, extensions, alerts, lane settings.
  - Hierarchy: National template, then verified centre resource, then product/channel.
  - Guardrails: hard physical safety ceiling; published entitlement version retained.
- **ADM17 Waivers** (**PROTECTED**)
  - Fields: legal version, activity applicability, signer fields, one-year validity, evidence, remote flow.
  - Hierarchy: National **Legal-approved text**, then centre/product applicability.
  - Guardrails: valid cross-centre/minor rule protected; V03 for re-consent exceptions.
- **ADM18 Fulfilment** (Controlled Change)
  - Fields: type trigger, state, partial quantity, claim, ack, timeout, reversal, resource, stock events.
  - Guardrails: no purchase-screen consumption; an unknown outcome cannot auto-retry.
- **ADM19 Roles Permissions** (Controlled Change)
  - Fields: role, action, centre/channel/Event scope, session, revocation, service identity.
  - Hierarchy: National security and business grants; delegated centre assignment.
  - Guardrails: operational is not system authority; no universal payment or ledger override.
- **ADM20 Approval Matrix** (Controlled Change)
  - Fields: case, amount, percentage, role, centre, escalation, delegation, effective expiry.
  - Hierarchy: National Management/Finance envelope, then approved centre delegation.
  - Guardrails: D05; no maker self-approval; technical admin is not a Finance approver.
  - Matrix covers (CL-19):
    - Discretionary discounts
    - Cancellations and refunds
    - Incident compensation
    - Wallet refund settlement
    - Party additional charges and refunds
    - Complimentary adjustments
    - Cash variance
    - Other exceptions
- **ADM21 Readers Devices** (Operational Change)
  - Fields: device ID, centre, machine, output, firmware, capability, auth, price-version, health, debounce.
  - Hierarchy: National technical templates, then approved centre/device mapping.
  - Guardrails: unique event/request ID; no secret in a customer QR.
- **ADM22 Reason Masters** (Controlled Change)
  - Fields: cancel, reversal, refund, compensation, stock, device, variance, close, account recovery reasons.
  - Hierarchy: National controlled list; centre addition if granted.
  - Guardrails: a reason never authorises an action by itself; retired reasons are retained.
- **ADM23 Reporting Mapping** (Controlled Change)
  - Fields: entity, centre, cost category, product, tax, revenue, liability, settlement, exports.
  - Hierarchy: **National Finance approval**, then entity/centre/product mapping.
  - Guardrails: funding and consumption mapped separately; original mapping version immutable.
- **ADM24 Effective Dating** (Controlled Change)
  - Fields: valid-from/to, timezone, version, approval, override scope, tie precedence.
  - Guardrails: no past history mutation; deterministic override provenance.
- **ADM25 Activation Deactivation** (Operational Change)
  - States: draft, approved, active, inactive, retired, with dependency check.
  - Guardrails:
    - Referenced records are deactivated or retired, never deleted.
    - Physical delete is allowed only for unused drafts with no history or dependency, and it must be audited.
    - Existing entitlements and history are preserved.
- **ADM26 Audit Versioning** (**PROTECTED**)
  - Fields: actor, approver, time, area, record, old value, new value, reason, version, activation.
  - Guardrails: append-only, no edit or delete; snapshots on transactions.

### General Admin rules

- Price, tax, reward, delegation and policy changes need their configured approval route before activation.
- Tax defaults stay disabled/pending where V02 (the GST base) is incomplete.
- A system technical administrator cannot invent Finance approval by changing a configuration flag.

---

## 5. Day, shift and cash controls (affect Centre Manager / Cashier screens)

- Centre Manager opens the business day against operating hours and the declared date and timezone.
- The cashier opens a named shift and till with a counted opening float and custody acknowledgement.
- Every cash movement belongs to a centre, business date, till/device and named cashier or collector.
- Handover needs an outgoing and incoming count, time and a signed record.
- Drawer and kiosk custody are separate streams.
- Expected cash = opening float + accepted cash funding - authorised cash payouts - recorded transfers and drops.
- Count actual cash by denomination. Report the variance. Never edit the expected balance.
- Electronic collections reconcile separately.
- Shift close locks the shift after count and review.
- Day close can complete with explicitly approved carry-forward exceptions. Exceptions never vanish, and unresolved money never becomes an automatic balancing adjustment.
- Reopening a closed operational day needs explicit permission and a reason. No retroactive deletion.
- Finance controls accounting-period closure.
  - Closed accounting periods are immutable.
  - A day inside a closed period cannot be reopened.
- Visibility:
  - Staff see their own shift.
  - Centre Manager sees centre reports and approvals.
  - Authorised National users see national configuration and reporting.

---

## 6. Amendment-driven role rules (CR-09, CR-12, CR-13, CR-15, others)

### Head Office

- Head Office is referenced as an approver, but it is NOT listed as one of the 8 roles in Section 17.
- Implement it as a National Management / Finance-level approver inside the Approval Matrix (ADM20).
- Confirm with the document owner before building it as a separate role.
- Head Office duties:
  - Approves manual party discounts above the Head Office limit (CR-13).
  - Approves party cancellation refunds (default approver, an Admin setting).
  - Reviews the weekly Party Change report (CR-12).
  - Reviews the weekly list of voids at or above the Approval Matrix limit.
  - Enables family/shared subscription plans in Admin, only after UAT (D10).

### Manager PIN (CR-12 / CR-13)

- Manager PIN is required for:
  - A party downgrade within 7 days of the party.
  - A lower-value swap on the event day.
  - A manual discount, up to the Head Office limit, with a reason.
  - An event-type change at billing, with a reason.
  - A manual override of the food/socks guest-count check, with a reason.
- Above the Head Office limit, the discount is blocked at the centre and needs Head Office approval via ADM20. The maker cannot approve their own request.
- The document notes a PIN is weaker than maker-checker, so Head Office reviews weekly.
- Staff cannot type or edit a price. Prices come from the price master only.

### Payments and collection (CR-08, CR-09, CR-15)

- Direct cash for products goes only through an Employee App cash tender until the kiosk cash acceptor works. After that, only Manager and CRM logins can use it.
- Aggregator tenders:
  - Admin creates one payment type per aggregator.
  - It is visible on the Employee App only.
  - The roles that can use each one are an Admin setting.
- Direct-INR sales must be punched by named staff, inside an open shift, before Day Close.
- EOD Collection screen:
  - Manager and CRM enter actual figures.
  - HO and Finance see all centres.
  - Every gap is highlighted in red with a mandatory reason.
  - There is no sign-off step and no variance limit.
  - Each line drills down to its payments.
  - Excel export is available.
- Voucher or booking ID is mandatory and unique. A reused ID is blocked.
- Voids after a sale need manager approval.

---

## 7. Admin-configurable settings from the amendments

All of these are Admin settings. Values are starting values, pending owner confirmation.

- Head Office manual discount limit: 20% of package price.
- Party cancellation cut-off: 7 days before the party.
- Party cancellation refund approver role: Head Office.
- Party credit validity: 6 months.
- Void review threshold for the weekly Head Office list: Rs 2,000 (Approval Matrix limit).
- Party Change report flag threshold for manual discounts: 10% of package price.
- Party downgrade PIN window: 7 days (days is an Admin setting).
- Roles allowed to use each aggregator tender.
- Payment mode per vending machine.
- Locker pricing model (per visit by size, or per hour).
- Family/shared subscription plans enablement (Head Office only).
- Single approver for party cancellation and forfeit: CR-04 says Head Office, CR-09 says Admin only. This conflict is unresolved.

---

## 8. Build instructions: what to enable and disable

### Enable

- Business master data screens (ADM01 to ADM08, ADM10, ADM11, ADM13 to ADM16, ADM18, ADM22, ADM24):
  - Editable for National/System Admin with a business config grant.
  - Maker-checker plus an effective date.
  - Read-only for all other roles.
- ADM12 Payment Modes and ADM23 Reporting Mapping:
  - Editable only after National Finance approval.
- ADM19 Roles Permissions:
  - National/System Admin only.
  - Maker-checker.
  - Revocation supported.
  - Delegated centre assignment.
- ADM20 Approval Matrix:
  - National Management/Finance sets the envelope.
  - Centre Manager works only within delegated limits.
  - Escalation chains are configurable.
- ADM21 Readers Devices:
  - Scoped IT/System Admin, with direct update plus audit.
- ADM25 Activation/Deactivation:
  - Dependency check before any deactivation.
- Centre Manager:
  - Centre availability and operating exceptions within delegated scope.
- Café and Arcade Staff:
  - Availability and outage toggles only if explicitly delegated.
- Read-only views for all staff, filtered by scope.

### Disable or hide

- Any edit or delete on ledger or audit data, for every role.
- Editing ADM09 Wallet Rules, ADM17 Waivers and ADM26 Audit Versioning through ordinary Admin.
- A "self-approve" action anywhere. The maker is always blocked from approving their own request.
- Any technical-admin path to financial approval, refund, reward grant or tax approval.
- Any price editing by staff.
- Tax defaults, kept disabled/pending while V02 is open.
- Physical delete on records that have history or dependencies.
- Any Finance role self-grant.
- Any raw balance edit, for every role.
- Any shared staff login or shared till without a handover record.

### Audit everywhere

- Log actor, approver, time, area, record, old value, new value, reason, version and activation for every configuration change.
- Audit rows are append-only.

---

## 9. Open points to settle before or during the build

- The document has no named role for IT or Vendor, only a "scoped IT/System Admin grant". Decide whether this needs its own login type.
- "Head Office" needs a formal role definition (see section 6).
- Several items are still PROPOSED and not approved: CR-09, CR-10, CR-11, CR-14, CR-16, and the single party-cancellation approver.
- The numeric limits in section 7 are starting values awaiting owner confirmation.
- Validation gates V01 to V06 are still open (for example V02 for the GST base, V03 for Legal/Security wording on identity and consent, V04 for vending controllers). Do not infer a live PASS for anything that depends on them.
