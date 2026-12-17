# Building Admin Operations Views for Checkout and Order Recovery in LiliShop

A customer has paid for two shirts and one cap. Stock processing finished the shirt line, but the cap line is still waiting. Later, processing finishes and an invoice exists, while the email outcome remains uncertain. Which part needs attention?

One label such as “paid” or “complete” cannot answer that question. Payment verification, inventory commitments, invoice issuance and email transport record different facts. An administrator needs to follow those facts without accidentally starting the work again.

LiliShop now brings them together through **Purchase operations** and an improved **Paid order processing** screen. This article explains the visible workflow, the SQL evidence behind it, the ASP.NET Core reads and the Angular implementation. It also explains what these views cannot prove.

For a first read, follow the [admin pages](#what-the-administrator-sees), the [worked investigation](#a-worked-investigation-two-shirts-and-one-cap) and the [practical usage](#practical-use-and-source-snapshot). The API and DTO sections can then serve as a reference.

## A map of the solution

A **read projection** selects stored fields and presents them in a useful shape. A **DTO**, or data transfer object, is the response contract that carries that shape to the browser. These views add projections and pages over existing records. They add **no SQL table or migration**.

```mermaid
flowchart TB
    Admin["SuperAdmin browser"] --> UI["Angular operations views"]
    UI --> Client["Angular HTTP service"]
    Client --> Guard["Server authentication and role check"]
    Guard --> API["API controller"]
    API --> Read["Read service"]
    Read --> SQL[("Existing SQL evidence")]
    SQL --> Read
    Read --> DTO["Explicit response DTOs"]
    DTO --> UI
    classDef browser fill:#eaf2ff,stroke:#365f9d,color:#163557
    classDef server fill:#e7f6f1,stroke:#287a62,color:#174c3d
    classDef data fill:#f1ecfb,stroke:#7759a0,color:#483264
    class Admin,UI,Client browser
    class Guard,API,Read,DTO server
    class SQL data
```

[Open SVG](0072_Diagrams/01-architecture.svg) · [Mermaid source](0072_Diagrams/01-architecture.mmd)

Blue shows browser work, green shows server reads, and purple shows stored evidence. The diagram is a read path. The reader has no payment-provider, stock-worker, invoice-issuance or mail-transport dependency. Existing guarded recovery actions remain a separate path on the reused fulfillment screen.

For wider business context, see [saved order money](0067_Immutable_Order_Totals_and_Shipping_Snapshots_in_LiliShop.md), [durable checkout and verified payments](0068_Durable_Checkout_and_Verified_Payments_in_LiliShop.md), [recoverable inventory, invoices and email](0069_Recoverable_Fulfillment_Inventory_Invoices_and_Email_in_LiliShop.md), and [checkout and recovery hardening](0070_Testing_and_Hardening_Checkout_and_Order_Recovery_in_LiliShop.md). Those articles retain their historical implementation boundaries; the current source snapshot below governs this feature.

## What the administrator sees

The admin sidebar shows **Purchase operations** and the existing **Paid order processing** entry to SuperAdmin users. The operations tabs connect the related investigations.

| Page and route | Main question | Read API under `/api/operations` | New or reused |
| --- | --- | --- | --- |
| Checkouts: `/admin/operations/checkouts`, `/:id` | Was a purchase saved, and was payment verification recorded? | `/checkouts`, `/checkouts/{guid}` | New list/detail |
| Payment inbox: `/admin/operations/inbox`, `/:id` | What happened to a received payment event? | `/inbox`, `/inbox/{long}` | New list/detail |
| Order processing: `/admin/fulfillment`, `/:id` | Which paid orders or saved lines still need work? | `/processing`, `/processing/{guid}` | Enhanced existing route |
| Invoice email: `/admin/operations/mail`, `/:id` | What is the email outcome independently of processing? | `/mail`, `/mail/{guid}` | New integrated tab/list/detail |
| Saved order: `/admin/operations/orders/:id` | Which historical amounts and purchased lines are available? | `/orders/{int}` | New focused admin detail |
| Controls: `/admin/operations/controls` | What do the separate local control flags record? | `/controls` | New read-only status view |
| Activity history: `/admin/operations/audit` | Who changed a control or requested recovery? | `/audit` | New paginated combined history |

Lists also read `/summary`. The processing list separately reads the existing `GET /api/fulfillment/control` for its retained worker action. Existing invoice detail/PDF and product-variant stock history are reused through links. They are not rebuilt as another inventory or invoice system. [Routes][f-routes], [existing route wrapper][f-wrapper], [navigation][f-admin].

### Checkouts and payment verification

A checkout can exist before it has an order or payment attempt. The checkout list preserves those rows. A missing amount or attempt is unavailable; it is not a zero charge or a failed payment.

The detail separates checkout state from the attempt's recorded `VerifiedAt`. `CheckoutPaymentAttempt` has no invented payment-state property. An unverified attempt might be preparing, waiting for the customer, expired or under investigation. Safe provider correlation IDs appear in authorized detail with copy controls; a fresh provider lookup is not performed.

### Payment inbox

The inbox presents the actual states `Pending`, `Processing`, `Retry`, `Review`, `Completed` and `Ignored`. Details show event identity/type, API version, test/live mode, attempts, reason and recorded times. Timing distinguishes due work, a future scheduled retry and an expired claim.

An inbox receipt is local evidence of an event. Its presence, or even its `Completed` state, is not automatically a proof that this particular receipt committed payment verification. A separate detail field answers that narrower question after checking the recorded event/hash association.

### Processing and purchased lines

The processing list shows current execution state/stage, completion-record count versus saved-line count, attempts, timing, reason and email context. Details compare **all saved order lines** with their completion evidence, including remaining lines. Product, variant, saved SKU, purchased quantity, saved price, reservation/deduction references and completion time help the operator investigate.

The immutable handoff can still say `BlockedAwaitingA5`. That is a historical label from the point where work was handed over. Current execution can already be `Complete`. The UI places the historical label in an expandable explanation instead of using it as the current processing badge.

The detail links to the saved order for money provenance. It does not turn an unknown order total into the sum of today's catalog and shipping prices.

### Invoice email

Email has its own tab and its own filter. For example:

```http
GET /api/operations/mail?state=Complete&mailState=UnknownDelivery&page=1&pageSize=25
```

Here `state` filters **processing**, while `mailState` filters **mail**. The same combined filters are available on processing. A completed order with uncertain mail can therefore be found directly.

`Accepted` means the provider accepted the operation. It does not prove inbox arrival. `UnknownDelivery` means the external result is uncertain; the message may already have been accepted. The new mail view offers no resend action. Its links lead to the purchase, existing invoice and processing investigation.

### Controls, history and useful interaction

Controls are separate facts: checkout flow enabled, checkout admission paused, and fulfillment worker enabled. The status page adds no checkout activation button. A locally enabled flag does not prove provider, environment or deployment readiness.

Checkout control exposes stored change actor/time and revision. Fulfillment control stores only enabled/revision, so the UI does not invent a worker change timestamp. The audit view includes global fulfillment entries whose handoff ID is null; these would be missed by a per-order history alone.

Search is debounced, filtering/sorting/pagination happens on the server, and useful state is kept in URL query parameters. Detail links preserve the return context. Refresh is deliberate; there is no polling loop. Counts and timestamps have clear scopes, full safe IDs can be copied, and wide tables scroll locally on narrow screens. Runtime translations and right-to-left layout are preserved. New untranslated labels intentionally use English fallback.

## Stored relationships: what is a real foreign key?

The word **table** has two meanings here. An Angular HTML table is a display. A SQL table stores records. Adding a display table did not add another stored table. The new DTOs read the existing schema.

| View | Existing SQL records used | What becomes visible |
| --- | --- | --- |
| Checkout | `CheckoutSessions`, `CheckoutPaymentAttempts`, related `Orders` | Purchase identity, optional order/attempt, recorded verification and saved money |
| Payment inbox | `PaymentInbox`, with checked session/attempt lookups in detail | Receipt state, timing and an honest association result |
| Processing | `FulfillmentHandoffs`, `FulfillmentExecutions`, `FulfillmentLines`, `Orders`, `OrderItems`, attempt/mail joins | Current work, historical handoff and all saved lines versus markers |
| Email | `InvoiceEmailWork`, execution/handoff/attempt joins | Separate mail outcome, attempts and purchase/invoice links |
| Saved order and reused invoice views | `Orders`, `OrderItems`, `Invoices`; `InvoiceLines` in existing invoice detail | Historical money and provenance, with frozen invoice content available through existing screens |
| Controls and activity | `CheckoutControls`, `CheckoutControlAudits`, `FulfillmentControls`, `FulfillmentAudits` | Singleton flags and recorded scoped/global actions |
| Reused stock history | `InventoryItems`, `InventoryReservations`, `InventoryTransactions` | Existing counters and movement history; the new line display carries their saved reference IDs rather than revalidating their full contents |

The following diagrams show **database foreign keys**, including uniqueness that limits a relationship to one row. They are focused views of the schema, not every business invariant. [Checkout mapping][b-checkout-map], [fulfillment mapping][b-work-map], [context][b-context], [order mapping][b-order-map], [invoice mapping][b-invoice-map].

```mermaid
erDiagram
    CheckoutSessions ||--o| CheckoutPaymentAttempts : "CheckoutId unique"
    Orders o|--o| CheckoutSessions : "OrderId nullable unique"
    CheckoutPaymentAttempts o|--o| Orders : "CheckoutAttemptId nullable unique"
    Orders o|--o{ OrderItems : "OrderId nullable shadow FK"
    Orders ||--o| FulfillmentHandoffs : "OrderId unique"
    CheckoutPaymentAttempts ||--o| FulfillmentHandoffs : "AttemptId unique"
    CheckoutSessions {
        guid Id PK
        int OrderId FK
        string State
    }
    CheckoutPaymentAttempts {
        guid Id PK
        guid CheckoutId FK
        datetimeoffset VerifiedAt
    }
    Orders {
        int Id PK
        guid CheckoutAttemptId FK
        string Currency
    }
    OrderItems {
        int Id PK
        int OrderId FK
        int Quantity
    }
    FulfillmentHandoffs {
        guid Id PK
        guid AttemptId FK
        int OrderId FK
    }
```

[Open SVG](0072_Diagrams/02-checkout-relations.svg) · [Mermaid source](0072_Diagrams/02-checkout-relations.mmd)

`CheckoutPaymentAttempts.CheckoutId` has a unique index: a session can have zero or one attempt in this model. `CheckoutSessions.OrderId` and `Orders.CheckoutAttemptId` are optional unique links. They are actual mapped relations, not associations guessed from a similar number.

`OrderItems.OrderId` is a nullable **shadow foreign key**: EF knows it even though the entity does not declare that CLR property. This is why the reader uses `EF.Property<int?>(item, "OrderId")` when counting saved lines. A handoff has required attempt/order references with unique indexes. The reader does not create a handoff or connect an unattached record during a read.

```mermaid
erDiagram
    FulfillmentHandoffs ||--o| FulfillmentExecutions : "HandoffId primary FK"
    Invoices o|--o| FulfillmentExecutions : "InvoiceId nullable unique"
    FulfillmentExecutions ||--o| InvoiceEmailWork : "HandoffId unique"
    Invoices ||--o| InvoiceEmailWork : "InvoiceId unique"
    Invoices ||--o{ InvoiceLines : "InvoiceId"
    FulfillmentHandoffs {
        guid Id PK
        string State
    }
    FulfillmentExecutions {
        guid HandoffId PK,FK
        string State
        int InvoiceId FK
    }
    InvoiceEmailWork {
        guid Id PK
        guid HandoffId FK
        int InvoiceId FK
    }
    Invoices {
        int Id PK
        int OrderId FK
        string Currency
    }
    InvoiceLines {
        int Id PK
        int InvoiceId FK
        decimal LineTotalGross
    }
```

[Open SVG](0072_Diagrams/03-processing-invoice-relations.svg) · [Mermaid source](0072_Diagrams/03-processing-invoice-relations.mmd)

An execution shares the handoff's key. Its invoice reference is optional until issuance. `InvoiceEmailWork` is the **singular** table name and has required references to an execution and invoice, with unique handoff/invoice indexes. `Invoices.OrderId` also has a unique foreign key to Orders, omitted from this focused diagram. Invoice lines belong to their invoice; their product-variant reference is deliberately nonrelational, keeping frozen invoice content separate from the live catalog.

```mermaid
erDiagram
    OrderItems ||--o| FulfillmentLines : "OrderItemId primary FK"
    FulfillmentExecutions ||--o{ FulfillmentLines : "HandoffId"
    InventoryReservations ||--o| FulfillmentLines : "ReservationId unique"
    InventoryTransactions ||--o| FulfillmentLines : "DeductionId unique"
    OrderItems {
        int Id PK
        int Quantity
    }
    FulfillmentLines {
        int OrderItemId PK,FK
        int ReservationId FK
        int DeductionId FK
    }
    FulfillmentExecutions {
        guid HandoffId PK
    }
    InventoryReservations {
        int Id PK
        int Quantity
    }
    InventoryTransactions {
        int Id PK
        int Delta
    }
```

[Open SVG](0072_Diagrams/04-line-evidence-relations.svg) · [Mermaid source](0072_Diagrams/04-line-evidence-relations.mmd)

Completion evidence is keyed by saved order-item identity. It also has a required ProductVariant foreign key, not drawn here. Unique reservation/deduction indexes prevent reusing the same referenced effect for two markers. The stock counter lives in `InventoryItems`; ledger movement uses `InventoryTransactions.Delta`. These facts explain why the screen links existing stock history instead of providing a new stock-edit grid.

### Logical associations need separate checks

`PaymentInbox` has no checkout/order foreign key. `Orders.MoneySnapshotInvoiceId` is evidence metadata, not a mapped invoice foreign key. A positive integer is not enough to draw a trustworthy link. Control/audit rows also should not be presented as one complete relational event timeline: the audit IDs/revisions belong to their recorded scopes, and global fulfillment entries can have no handoff.

```mermaid
flowchart TB
    Receipt["Stored inbox receipt"] -. "mapped facts" .-> Compare["Compare saved payment identity"]
    Compare -->|All required checks agree| Purchase["Expose purchase links"]
    Compare -->|Missing or conflicting| Unresolved["Unresolved association"]
    Order["Saved order evidence reference"] -. "candidate only" .-> InvoiceCheck["Check real matching invoice"]
    InvoiceCheck -->|Matches saved evidence| Evidence["Expose evidence link"]
    InvoiceCheck -->|Cannot confirm| Missing["Evidence unavailable"]
    classDef evidence fill:#f1ecfb,stroke:#7759a0,color:#483264
    classDef check fill:#e7f6f1,stroke:#287a62,color:#174c3d
    classDef attention fill:#fff3dd,stroke:#a66a20,color:#6c4518
    class Receipt,Order evidence
    class Compare,Purchase,InvoiceCheck,Evidence check
    class Unresolved,Missing attention
```

[Open SVG](0072_Diagrams/05-logical-associations.svg) · [Mermaid source](0072_Diagrams/05-logical-associations.mmd)

Dotted arrows mean application-level evidence inspection, **not SQL foreign keys**. Neither branch performs financial verification, backfill or processing.

## Backend: a small controller and a dedicated reader

`OperationsController` receives `AdminOperationsReader` and `ILogger<OperationsController>`. It derives its prefix from `BaseApiController`'s `[Route("api/[controller]")]`, so its actions live under `/api/operations`. Class attributes require SuperAdmin and disable response caching. [Controller][b-controller], [base route][b-base].

```csharp
[Authorize(Roles = "SuperAdmin")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class OperationsController(AdminOperationsReader reader, ILogger<OperationsController> logger) : BaseApiController
```

The controller delegates through its private generic `Read<T>()` helper. Known `CheckoutProblem` failures return their safe status/code; unexpected failures return 503 with `operations_temporarily_unavailable`. The warning records request correlation, not raw exception or purchase data. Cancellation is not translated into that generic temporary error when the request token is cancelled.

```csharp
        try { return Ok(await read()); }
        catch (CheckoutProblem e) { return StatusCode(e.Status, new { code = e.Code }); }
```

`AdminOperationsReader` depends only on a scoped `ShopDbContext` and injected `TimeProvider`:

```csharp
public sealed class AdminOperationsReader(ShopDbContext db, TimeProvider clock)
```

`AddApplicationServices()` in `ApplicationServiceExtensions` registers the reader as scoped. The existing singleton `TimeProvider.System` supplies production time; tests can supply a fixed clock. A request's context is not shared concurrently with unrelated requests. [Registration][b-di], [reader][b-reader].

```csharp
            services.AddScoped<LiliShop.Infrastructure.Checkout.AdminOperationsReader>();
```

### Shared rules before a query runs

`Validate()` checks page bounds, declared states, mail states, sort keys/direction, provider mode, timing and verification options. It trims search after checking its maximum length. Each list additionally rejects recognized filter dimensions that do not apply to it. An unsupported declared filter is not silently presented as active while being ignored.

The default page is 1, size 25, sort `created`, direction `desc`; size must be 1–100, page 1–100000, and search at most 256 characters. Values are case-sensitive allowlist values at this validation boundary. Integer/model-binding failures such as a nonnumeric page can be rejected earlier with the application's 400 validation response. These checks are different from an arbitrary, unknown query-string name, which MVC may simply not bind.

`SafeCode()` accepts a bounded lowercase reason code with digits/underscores; other non-null values become `unclassified_review`. `SafeText()` bounds audit reasons and redacts known credential-shaped text. It is not a promise to identify every possible confidential sentence. Response objects remain explicit, and templates render operator reasons as text.

`Now` uses `clock.GetUtcNow()`. `Timing()` derives a display classification from stored state and times: active `Processing`/`Preparing`/`Sending` work is in progress or lease-expired; `Pending`/`Retry`/`NotInitialized` work is due or scheduled; other outcomes have `None`. No lease token is returned to achieve this display.

### All public reads and how they work

| Reader operation | Main input and output | Query/projection behavior |
| --- | --- | --- |
| `SummaryAsync(ct)` | No filter → `OperationsSummary` | Groups stored states, left-joins handoffs/executions and counts unverified attempts. Uses one captured clock value for due/future thresholds. |
| `CheckoutsAsync(q, ct)` | Query → `OperationsPage<CheckoutRow>` | Left-joins sessions/attempts so missing attempts remain visible; filters, counts, sorts and pages before DTO materialization. |
| `CheckoutAsync(id, ct)` | Checkout GUID → `CheckoutDetail` | Reads session/optional attempt, finds associated handoff/invoice and obtains saved money through the pure order read when an order exists. |
| `InboxAsync(q, ct)` | Query → `OperationsPage<InboxRow>` | Filters recorded receipt state/mode/time and receipt/event search; projects list fields without loading facts JSON. |
| `ReceiptAsync(id, ct)` | Receipt long ID → `InboxDetail` | Reads one receipt, defensively checks mapped facts and returns either validated saved-identity links or unresolved association. |
| `WorkAsync(q, ct)` | Query → `OperationsPage<WorkRow>` | Joins handoff/attempt, left-joins execution/mail, counts markers and saved lines in SQL, then pages. Missing execution becomes a display value only. |
| `WorkDetailAsync(id, ct)` | Handoff GUID → `WorkDetail` | Reads current optional execution/mail and pure order-line evidence; returns historical handoff context separately. |
| `MailAsync(q, ct)` | Query → `OperationsPage<MailRow>` | Joins mail/execution/handoff/attempt. Processing and email state have independent predicates; timing follows mail. |
| `MailDetailAsync(id, ct)` | Exact mail GUID → `MailRow` | Uses an exact-ID query for the linked work and safe mail fields, not a search page from which it guesses one row. |
| `OrderAsync(id, ct)` | Order int ID → `OrderDetail` | Reads saved items, optional checkout/handoff/invoice, validates the money-evidence reference and compares markers to all saved lines. |
| `ControlsAsync(ct)` | No filter → `ControlsStatus` | Reads the two singleton controls with only their actually recorded fields. |
| `AuditsAsync(q, ct)` | Query → `OperationsPage<AuditRow>` | Combines checkout and fulfillment audit projections in SQL, preserving scope and global null-handoff entries; filters/counts/pages the result. |

All take cancellation tokens and use no-tracking reads. `AsNoTracking()` avoids creating tracked entities for display; the stronger no-mutation guarantee also depends on what the code does. This reader contains no SaveChanges, claim, repair, invoice issuance, send or provider call.

For a list, count and page selection remain SQL work. This checkout excerpt shows the boundary:

```csharp
        var rows = await sorted.ThenBy(x => x.Id).Skip((q.Page - 1) * q.PageSize).Take(q.PageSize)
            .Select(x => new CheckoutRow(x.Id, x.CreatedAt, x.ExpiresAt, x.State, x.ReviewReason, x.OrderId, x.AttemptId, x.Amount, x.Currency, x.VerifiedAt, x.Mode)).ToListAsync(ct);
```

The query does not load every purchase and then paginate in JavaScript. Each page uses an identity tie-breaker, making ordering deterministic when primary sort values agree. Audit ordering adds scope before ID because the two sources have separate ID spaces. Detail reads use a bounded set of related queries; lists do not perform one extra detail fetch per returned row.

Counts and rows can still change while workers progress. `AsOf` is a captured read time, not a promise of one database-wide frozen snapshot or a new event timeline.

### Receipt association without re-verification

`ReceiptAsync()` begins with an unresolved DTO whose purchase IDs, amounts and currency are null. It requires the stored API version to match the SDK contract, no recorded reason, and one of the two supported payment-intent event types. It parses the one stored mapped payload defensively; malformed/null facts or an invalid attempt ID remain unresolved.

It then requires an existing attempt with a bound PaymentIntent ID, its session, matching receipt account/mode and the existing `CheckoutService.Matches()` comparison. That comparison checks saved amount, currency, account, mode, checkout/attempt IDs, flow version and purchase-hash agreement. For a succeeded receipt it also requires succeeded status and full received amount. It compares against saved facts; this read does not retrieve Stripe or recheck the raw webhook signature. Signed intake and financial verification remain the separate workflow explained in the companions. [Comparison][b-checkout-service].

```csharp
        if (a?.PaymentIntentId is null) return unresolved;
```

After a match, `Association` is `MatchedSavedIdentity`. `VerificationRecorded` is true only when the attempt also records verification time and this exact receipt's event ID/facts hash. A matched event can therefore have `verificationRecorded: false` without being mislabelled a failed or verified payment. A reasoned review receipt can remain inspectable but intentionally have no purchase link.

### Money and line evidence without repair

`OrderAsync()` never includes the current delivery tariff. It uses `Order.HasCompleteMoneySnapshot`; incomplete snapshots return null shipping/total even if another column happens to contain a number. The existing domain property distinguishes `Captured` from `RecoveredFromInvoice` and checks the recorded snapshot's internal money requirements. Missing currency remains missing.

The recovery-evidence link is narrower than “an invoice number exists”:

```csharp
        var evidenceValid = evidence.HasValue && o.HasCompleteMoneySnapshot && invoice?.Id == evidence
            && invoice.Currency == o.Currency && invoice.TotalGross == o.Total && invoice.ShippingGross == o.ShippingPrice && invoice.BuyerEmail == o.BuyerEmail;
```

The invoice was queried by the order's ID. Only agreement returns `EvidenceInvoiceId`; an unconfirmed reference has `EvidenceStatus = "Unavailable"`. Buyer identity is used internally, not returned in these DTOs. This read is not a new audit of every invoice line, nor the maintenance operation that recovers money.

For purchased lines, the method orders saved OrderItems and looks for the marker with the same saved line ID in that handoff. Equal purchased quantity and variant make `Completed` true and `EvidenceState = "Recorded"`. No marker means `Missing`; a contradictory marker means `Conflict`. Recorded references/times are retained for investigation even in a conflict.

The list's `CompletedLines` is a marker count; its visible label says **Completion records / purchased lines**. A marker means completion was recorded. The display does not automatically repeat the worker's full ledger, hold, ownership and financial checks.

## Understanding status and counts

Several states can be true at the same time:

```mermaid
flowchart TB
    Paid["Payment verification recorded"] --> Read["Read current processing separately"]
    Read --> Missing["No execution record"]
    Read --> Partial["Processing with remaining lines"]
    Read --> Done["Processing Complete"]
    Done --> Mail["Read mail outcome separately"]
    Mail --> Accepted["Accepted by provider"]
    Mail --> Unknown["Unknown delivery"]
    Unknown --> Investigate["Investigate without automatic resend"]
    classDef good fill:#e7f6f1,stroke:#287a62,color:#174c3d
    classDef neutral fill:#eaf2ff,stroke:#365f9d,color:#163557
    classDef attention fill:#fff3dd,stroke:#a66a20,color:#6c4518
    class Paid,Done,Accepted good
    class Read,Mail neutral
    class Missing,Partial,Unknown,Investigate attention
```

[Open SVG](0072_Diagrams/06-status-reading.svg) · [Mermaid source](0072_Diagrams/06-status-reading.mmd)

This is a reading guide to combinations, not a complete state-transition diagram. No execution produces `NotInitialized`, stage `NotRecorded` and no execution retry timestamp in the list; detail's execution is null. It is not an inserted Pending row. Initial work can be classified due without pretending a persisted schedule exists.

`SummaryAsync()` covers the **whole authorized dataset**, independently of current table filters. The visible cards are processing backlog, receipt backlog, checkout reviews and uncertain email outcomes. The response contains further separate counts:

| Summary fields | Exact meaning |
| --- | --- |
| `Checkouts`, `UnverifiedAttempts`, `CheckoutReviews` | All sessions; attempts with null VerifiedAt; sessions in ReviewRequired. Unverified count is not limited to Ready or failed attempts. |
| `InboxBacklog`, `InboxReviews` | Pending/Processing/Retry receipts; Review receipts separately. |
| `InboxRetryDue`, `InboxRetryScheduled` | Retry receipts with absent/past next time versus a future next time. These do not count every Pending receipt. |
| `ProcessingBacklog`, `ProcessingReviews` | Missing executions plus nonterminal work, excluding Complete/ReviewRequired; ReviewRequired separately. |
| `MailBacklog`, `MailReviews`, `MailUnknown` | Pending/Preparing/Retry/Sending; ReviewRequired; UnknownDelivery. Accepted is not backlog. |
| `MailRetryDue`, `MailRetryScheduled` | Retry mail whose next time has arrived versus a future retry. |

Backlog includes scheduled/in-progress work; it is not an outage count. Timing filters use the appropriate receipt/execution/mail times. `Due` list filters include eligible Pending/Retry rows, plus missing execution on processing. `Scheduled` means a future time in those waiting states. `LeaseExpired` concerns active claims, not all old records. Terminal/review/uncertain outcomes are not represented as newly due sends.

The old checkout audit field named `blockedHandoffs` counted handoffs rather than current unfinished executions. This dashboard does not reuse that name as a backlog metric. It also does not sum unrelated currencies into a financial total, or add review counts from different stages as though each represented a different purchase.

## API reference

Every endpoint in this table is a **GET**, requires SuperAdmin, and returns no-store data. `/summary` and `/controls` take no declared filters; the three GUID/one long/one int detail routes take their exact ID and no list query. The controller method and reader operation names differ in a few places, so both are shown. [DTO contracts][b-dtos], [controller][b-controller], [reader][b-reader].

| Route after `/api/operations` | Controller → reader | Response and relevant inputs |
| --- | --- | --- |
| `/summary` | `Summary` → `SummaryAsync` | OperationsSummary, no query |
| `/checkouts` | `Checkouts` → `CheckoutsAsync` | OperationsPage of CheckoutRow; common list parameters plus state/mode/verification |
| `/checkouts/{id:guid}` | `Checkout` → `CheckoutAsync` | CheckoutDetail; session GUID |
| `/inbox` | `Inbox` → `InboxAsync` | OperationsPage of InboxRow; common parameters plus state/mode/timing |
| `/inbox/{id:long}` | `Receipt` → `ReceiptAsync` | InboxDetail; receipt ID |
| `/processing` | `Processing` → `WorkAsync` | OperationsPage of WorkRow; common parameters plus processing state/mailState/timing |
| `/processing/{id:guid}` | `Work` → `WorkDetailAsync` | WorkDetail; handoff GUID |
| `/mail` | `Mail` → `MailAsync` | OperationsPage of MailRow; common parameters plus processing state/mailState/timing |
| `/mail/{id:guid}` | `MailWork` → `MailDetailAsync` | MailRow; mail-work GUID |
| `/orders/{id:int}` | `Order` → `OrderAsync` | OrderDetail; saved order ID |
| `/controls` | `Controls` → `ControlsAsync` | ControlsStatus, no query |
| `/audit` | `Audit` → `AuditsAsync` | OperationsPage of AuditRow; common parameters plus scope |

### List parameters and exact search rules

All five lists accept `page`, `pageSize`, `search`, `sort`, `direction`. Defaults/bounds were described above. Optional filters default to no filter. `direction` accepts `asc` or `desc`. State/sort spelling is the contract, not the translated screen label.

| List | Allowed state/filter values | Allowed sort keys | Search interpretation |
| --- | --- | --- | --- |
| checkouts | `state`: Preparing, Ready, PaymentVerified, ReviewRequired, Expired, Cancelled; `mode`: test/live; `verification`: verified/unverified/missing | created, expires, state | GUID: session or attempt; int: order; otherwise PaymentIntent ID substring |
| inbox | `state`: Pending, Processing, Retry, Review, Completed, Ignored; `mode`: test/live; `timing`: Due/Scheduled/LeaseExpired | created, state, attempts | Long: receipt ID; otherwise event ID substring |
| processing | `state`: NotInitialized, Pending, Processing, Retry, ReviewRequired, Complete; `mailState`: mail states below; `timing`: Due/Scheduled/LeaseExpired | created, state, updated | GUID: handoff, attempt, checkout or mail-work ID; int: order or invoice; other text has no matches |
| mail | `state`: the processing-state allowlist above; `mailState`: Pending, Preparing, Retry, Sending, Accepted, ReviewRequired, UnknownDelivery; `timing`: Due/Scheduled/LeaseExpired | created, updated, state | GUID: mail-work, handoff or checkout; int: order or invoice; other text has no matches |
| audit | `scope`: checkout/fulfillment or both when absent; no state filter | created, revision | GUID: handoff or email-work ID; otherwise exact actor or action substring |

`mailState` on processing uses the same mail-state allowlist. On mail, `sort=state` sorts **mail state** even though the query's `state` filters processing. `created` means ReceivedAt for inbox and recorded audit time for audit. `attempts` means DeliveryAttempts for inbox. Processing `updated` uses optional execution UpdatedAt; mail uses its own UpdatedAt. All add stable identity ordering; audit adds scope then ID.

The filter `mode=live` only browses recorded rows. It does not activate payments or change a provider setting. Numeric lookup can match an order or invoice on processing/mail; a full GUID is useful when a lookup needs a more specific identity.

### Responses and errors

| Status | Meaning in this surface |
| --- | --- |
| 200 | Safe DTO or paginated list; an empty list is a valid result |
| 401 | Authentication missing/invalid; distinct from a role denial |
| 403 | Authenticated caller lacks SuperAdmin |
| 404 | Detail not found; malformed constrained route IDs can fail route matching before a reader runs |
| 400 | Earlier model-binding/validation failure, such as a nonnumeric page |
| 422 | Reader bounds/allowlist failure: invalid_operations_page, invalid_operations_filter, unsupported_operations_filter or invalid_audit_scope |
| 503 | Unexpected non-cancellation failure, safe code operations_temporarily_unavailable |

Reader not-found codes identify the missing contract: `checkout_not_found`, `receipt_not_found`, `work_not_found`, `mail_work_not_found`, `order_not_found`. The new GETs do not use 409 to initiate recovery. That status belongs to preserved guarded writes, described later.

### A DTO field guide

DTOs intentionally omit credentials, client secrets, idempotency keys, lease tokens, hashes, raw purchase/facts JSON and buyer address/email. A field used in an internal comparison is not automatically a response field.

| DTO group | Fields and interpretation |
| --- | --- |
| `OperationsQuery`, `OperationsPage<T>` | Query carries the declared dimensions; page response has Page, PageSize, Count, AsOf, Data. Count is filtered total, not current-page length. JSON property casing is camelCase. |
| `CheckoutRow`, `CheckoutDetail` | Row: Id, creation/expiry, State, Reason, optional OrderId/AttemptId/AmountMinor/Currency/VerifiedAt/LiveMode. Detail wraps Checkout and adds PaymentIntentId, ProviderAccount, VerifiedEventId, optional HandoffId/InvoiceId/Money. |
| `InboxRow`, `InboxDetail` | Row: Id, ReceivedAt, EventId/EventType, State/Reason, DeliveryAttempts, optional NextAttemptAt/CompletedAt, ApiVersion, LiveMode, Timing. Detail wraps Receipt and adds Association, nullable checkout/attempt/order/payment IDs and provider amounts/currency, plus VerificationRecorded. |
| `WorkRow`, `ExecutionDetail`, `WorkDetail` | Row: handoff/order/attempt/checkout identities, creation, current State/Stage, lifetime/cycle attempts, optional update/completion/next times and reason, CompletedLines/TotalLines, optional invoice/mail IDs/state, Timing. Execution detail adds its Revision. Work detail keeps historical label separate, optional Execution/Email, all Lines and saved Currency. |
| `SavedLine` | OrderItemId, ProductId, optional ProductVariantId, saved Name/Sku, Quantity, decimal UnitPrice, Completed, EvidenceState, optional ReservationId/DeductionId/CompletedAt. It is a saved-line projection, not a current catalog price. |
| `MailRow` | Id/HandoffId/OrderId/CheckoutId/InvoiceId; mail State and Revision; lifetime/cycle Attempts; creation/update/next times; optional SendStartedAt/AcceptedAt/Reason; independent ProcessingState and Timing. Detail uses this same safe contract. |
| `OrderDetail`, `OrderMoney` | Detail: Id, OrderDate, stored Status, FlowVersion, optional checkout/attempt/handoff/invoice IDs, Money and Lines. Money: Subtotal, nullable Shipping/Total/Currency, SnapshotState, Complete, optional RecordedAt/EvidenceInvoiceId, EvidenceStatus. |
| `CheckoutControlStatus`, `WorkerControlStatus`, `ControlsStatus` | Checkout flags/revision/ChangedBy/ChangedAt; worker Enabled/Revision only. The wrapper has AsOf and nullable Checkout/Worker records. |
| `AuditRow`, `OperationsSummary` | Audit: scoped ID, nullable handoff/email ID, Actor/Action/Reason, optional PreviousRevision, Revision, RecordedAt and nullable checkout flags. Summary fields are defined in the count table above. |

## A worked investigation: two shirts and one cap

All IDs, amounts, times and responses in this example are synthetic illustrations, not data captured from a customer or a claim that this exact order ran in a test.

| Saved line | Quantity | Saved unit price | Amount |
| --- | ---: | ---: | ---: |
| Shirt, blue, M; SKU DEMO-SHIRT-M | 2 | EUR 25.00 | EUR 50.00 |
| Cap, navy; SKU DEMO-CAP-NAVY | 1 | EUR 15.00 | EUR 15.00 |

Saved subtotal is EUR 65.00, shipping EUR 5.00 and total EUR 70.00. Its provider amount is 7,000 minor units. There are **two saved lines**, despite three purchased units. Completing the shirt row produces one marker for quantity two; the progress is 1 / 2 lines, not 2 / 3 units.

Suppose order 501 has a checkout whose State is PaymentVerified and whose attempt has VerifiedAt. The operator opens the checkout detail and follows its processing link. The following request finds partial current work:

```http
GET /api/operations/processing?state=Processing&page=1&pageSize=25&sort=updated&direction=desc
```

Synthetic response, snapshot A at 10:00:10 UTC:

```json
{
  "page": 1,
  "pageSize": 25,
  "count": 1,
  "asOf": "2026-10-27T10:00:10Z",
  "data": [
    {
      "id": "33333333-3333-4333-8333-333333333333",
      "orderId": 501,
      "attemptId": "22222222-2222-4222-8222-222222222222",
      "checkoutId": "11111111-1111-4111-8111-111111111111",
      "createdAt": "2026-10-27T10:00:00Z",
      "state": "Processing",
      "stage": "Inventory",
      "attempts": 1,
      "cycleAttempts": 1,
      "updatedAt": "2026-10-27T10:00:05Z",
      "completedAt": null,
      "nextAttemptAt": "2026-10-27T10:00:00Z",
      "reason": null,
      "completedLines": 1,
      "totalLines": 2,
      "invoiceId": null,
      "emailWorkId": null,
      "emailState": null,
      "timing": "InProgress"
    }
  ]
}
```

The reader has not advanced inventory. It returned one marker and two saved lines. Opening the handoff's linked detail reads the same evidence more deeply:

```http
GET /api/operations/processing/33333333-3333-4333-8333-333333333333
```

```json
{
  "id": "33333333-3333-4333-8333-333333333333",
  "orderId": 501,
  "attemptId": "22222222-2222-4222-8222-222222222222",
  "checkoutId": "11111111-1111-4111-8111-111111111111",
  "createdAt": "2026-10-27T10:00:00Z",
  "historicalHandoffState": "BlockedAwaitingA5",
  "execution": {
    "state": "Processing",
    "stage": "Inventory",
    "revision": 4,
    "attempts": 1,
    "cycleAttempts": 1,
    "nextAttemptAt": "2026-10-27T10:00:00Z",
    "reason": null,
    "updatedAt": "2026-10-27T10:00:05Z",
    "completedAt": null,
    "invoiceId": null
  },
  "email": null,
  "lines": [
    {
      "orderItemId": 701,
      "productId": 91,
      "productVariantId": 191,
      "name": "Shirt",
      "sku": "DEMO-SHIRT-M",
      "quantity": 2,
      "unitPrice": 25.00,
      "completed": true,
      "evidenceState": "Recorded",
      "reservationId": 811,
      "deductionId": 901,
      "completedAt": "2026-10-27T10:00:05Z"
    },
    {
      "orderItemId": 702,
      "productId": 92,
      "productVariantId": 192,
      "name": "Cap",
      "sku": "DEMO-CAP-NAVY",
      "quantity": 1,
      "unitPrice": 15.00,
      "completed": false,
      "evidenceState": "Missing",
      "reservationId": null,
      "deductionId": null,
      "completedAt": null
    }
  ],
  "currency": "eur"
}
```

The UI labels the shirt **Completion recorded** and the cap **No completion record**. The operator can inspect the saved stock references and product's existing variant history. They open the linked saved order to see the Captured snapshot and EUR 65 + 5 = 70. If this were historical unresolved money instead, shipping/total would remain unavailable; no free-shipping conclusion would follow.

### Snapshot B: complete processing, uncertain mail

Now consider a separate later snapshot of the same illustrative purchase, after normal workers—not page navigation—have finished the cap, issued invoice 81 and recorded mail work:

| Fact at 10:01:00 UTC | Recorded value |
| --- | --- |
| Payment | PaymentVerified, attempt VerifiedAt recorded |
| Current execution | Complete, both saved lines have completion records, InvoiceId 81 |
| Historical handoff | Still BlockedAwaitingA5 |
| Mail ID | `44444444-4444-4444-8444-444444444444` |
| Mail state | UnknownDelivery, AcceptedAt null, ProcessingState Complete, Timing None |

The operator uses the combined mail query shown earlier, opens `/admin/operations/mail/44444444-4444-4444-8444-444444444444`, and follows its order, checkout, invoice or processing links. The invoice remains useful even when the external email result is uncertain. A null AcceptedAt does not prove definite rejection. The new page cannot confirm inbox arrival or authorize automatic resend.

### One request through the complete stack

```mermaid
sequenceDiagram
    participant View as List view
    participant Client as Angular service
    participant API as API controller
    participant Reader as Read service
    participant SQL as SQL tables
    View->>View: Debounce and update URL
    View->>Client: list with kind and query
    Client->>API: GET processing filters
    Note over API: SuperAdmin read
    API->>Reader: WorkAsync with token
    Reader->>SQL: Count matching rows
    SQL-->>Reader: Count
    Reader->>SQL: Sort and page projection
    SQL-->>Reader: Selected stored fields
    Reader-->>API: Paged WorkRow DTOs
    API-->>Client: JSON response
    Client-->>View: Observable result
    View->>View: Update row signals
```

[Open SVG](0072_Diagrams/07-list-request.svg) · [Mermaid source](0072_Diagrams/07-list-request.mmd)

The client sends a typed GET; this is the exact `list()` return statement:

```typescript
    return this.http.get<OperationsPage<OperationsRow>>(`${this.base}/${kind}`, {...this.options,params});
```

The corresponding controller action delegates with the request cancellation token:

```csharp
    [HttpGet("processing")] public Task<ActionResult<OperationsPage<WorkRow>>> Processing([FromQuery] OperationsQuery q, CancellationToken ct) => Read(() => reader.WorkAsync(q, ct), ct);
```

Inside `WorkAsync()`, a supplied processing state becomes a SQL predicate before count and paging:

```csharp
        if (!string.IsNullOrEmpty(q.State)) query = query.Where(x => x.State == q.State);
```

The list template consumes the projected display state through this exact fragment:

```html
<app-ops-badge [value]="row.state" />
```

There are five participants. No stock worker, Stripe request, invoice issuer or mail sender participates. The view's `kind` is `processing`, so `OperationsService.list()` addresses `/api/operations/processing`. The controller's `Processing()` delegates to `WorkAsync()`, which joins stored evidence and returns `OperationsPage<WorkRow>`. `display()` maps it to a focused display row, and the template renders the result.

## Angular: routes, streams and presentation

### Route and service cooperation

`OPERATIONS_ROUTES` redirects its empty path to checkouts. It maps controls to `OperationsControlsComponent`, audit/list paths to `OperationsListComponent`, and checkout/inbox/mail/order details to `OperationsDetailComponent`. Route data supplies the list/detail kind. The existing `FulfillmentComponent` is a small standalone wrapper: it renders the shared list or detail with `kind="processing"` on the existing fulfillment routes.

The parent admin route requires the existing admin-panel policy. The operations and fulfillment children add `RequireSuperAdminRole`. Navigation also checks the current user's SuperAdmin role before displaying these entries. These client checks improve navigation; server authorization remains necessary. [Admin route policies][f-admin-routes], [authGuard][f-guard], [sidebar template][f-admin-html].

`OperationsService` is a root-provided Angular service with HttpClient and the configured environment API base. Its methods are `summary`, `list`, `checkout`, `receipt`, `work`, `mail`, `order`, `controls`. `list()` supports audit through its `kind`; detail helpers encode IDs. It contains GETs only. TypeScript interfaces and the OperationsKind/OperationsRow unions mirror the explicit contracts. [Service][f-service], [models][f-models].

### Lists: filter changes and cancellation

`OperationsListComponent` uses OnPush and signals for rows, count, loading/error, as-of time, summary, worker control and action state. It imports standalone UI helpers plus Material form fields, selects, input, buttons, icons, paginator and progress spinner.

`ngOnInit()` reads kind from route data, sets up context reads, debounces search by 350ms, and combines route query parameters with an explicit reload stream. `search()` emits text. `change()` navigates with merged query values; `filter()` also resets page to 1. `paginate()` converts Material's zero-based page index to the API's one-based page. `clear()` removes query filters. `detailQuery()` includes the return-to kind.

```typescript
  filter(values: Partial<OperationsQuery>) { this.change({...values,page:1}); }
  paginate(e: PageEvent) { this.change({page:e.pageIndex+1,pageSize:e.pageSize}); }
```

The query stream uses `switchMap` to replace the previous HTTP subscription when query/refresh changes. Errors become explicit view states; a failed response is not a successful empty dataset. `takeUntilDestroyed()` closes streams with the component. `display()` maps checkout/inbox/processing/mail/audit contracts into a small internal DisplayRow, with scoped audit keys to avoid duplicate row identities.

`loadContext()` independently uses the reload stream with `switchMap` and `forkJoin`: summary on all lists, plus existing worker control on processing. Failure shows a context-unavailable notice instead of invented zero counts or a fabricated control. `refresh()` triggers both list and context reads, so an operator can obtain a fresh worker revision after a conflict. It is not a timer.

### Details and controls

`OperationsDetailComponent.ngOnInit()` captures back-query context and combines route ID changes with refresh. Before the new read it clears all prior detail signals and links. `read()` dispatches to the appropriate typed service method; `buildLinks()` creates only associations supplied by the DTO. `moneyRecord` is computed from order or checkout detail. `loadedAt` is the browser retrieval time; list/control AsOf comes from the server. These are not newly stored business timestamps.

`backPath`, `backQuery` and `linkQuery` keep useful investigation context. `refresh()` reloads the selected detail. On the processing kind only, `canRetry()` and `retry()` support the retained guarded action described below. Mail detail itself has no new resend control. [Detail][f-detail], [template][f-detail-html].

`OperationsControlsComponent` is another standalone OnPush component. Its `ngOnInit()` subscribes to a reload stream, uses `switchMap` for `service.controls()`, and sets data/loading/error signals. `refresh()` emits again. Its template renders compact singleton facts, explains missing worker timestamp and links to existing worker controls/history. It has no write method. [Controls][f-controls].

### Shared UI helpers and styles

| Actual helper | Responsibility |
| --- | --- |
| `OperationsDisplay` | `t()` resolves text; `money()` uses saved currency; `minor()` labels raw provider units; `time()` formats UTC; `failure()` maps status to view-state keys. |
| `OperationsTextPipe.transform()` | Delegates to runtime-aware `operationsText()`; the pipe is impure so current labels can be reevaluated. |
| `OperationsBadgeComponent` | Renders state text with restrained success/attention styles; color is not the only message. |
| `OperationsIdComponent` | Preserves the full ID, isolates text direction, exposes its `text` getter for CDK copying, and labels the copy button. |
| `OperationsNavComponent` | Provides the coherent set of tab links, including the reused fulfillment route. |
| `OperationsLinesComponent` | Renders all saved lines, prioritizing Conflict over Completed/Missing labels, and reuses saved-money/time helpers and product links. |

The new lists use **semantic native HTML tables**, not MatTable data sources or client-side MatSort. Material provides controls and pagination; sort choices are selects sent to the server. Templates use `@if` for distinct loading/error/empty/no-match states and `@for` with stable record keys. They interpolate reasons as text, without an innerHTML path. [UI helpers][f-ui], [list template][f-list-html].

`operations.scss` reuses the existing `--ls-*` theme tokens. Grid/flex layouts adapt at narrow widths, `overflow-x:auto` confines wide tables locally, focus styles remain visible, and logical spacing such as margin-inline and border-inline-start respects RTL. The line table gives product/SKU context enough width while retaining horizontal scrolling for deeper evidence. Long IDs can wrap and remain copyable.

Money formatting calls the existing `formatMoney()` with the saved currency and active locale. That helper validates currency against supported codes; unavailable money/currency produces an unavailable label. Locale changes decimal/date presentation, not the charge's currency. `minor()` displays a localized number followed by “minor units” and its saved currency—it does not divide every currency by 100. UTC is explicit for dates. [Styles][f-styles], [money helper][f-money].

### Local error handling is an explicit opt-in

Originally, a global 404 handler could navigate away before the new missing-record detail was useful. A request-context flag lets these views own their error state:

```typescript
export const HANDLE_ERROR_LOCALLY = new HttpContextToken<boolean>(() => false);
```

`OperationsService` sets it on all its reads. `errorInterceptor` honours it by passing the error on without its normal global UI handling:

```typescript
       if (error.status === 401 || request.context.get(HANDLE_ERROR_LOCALLY)) {
        return throwError(() => error);
      }
```

The error is **not swallowed**. Components map 401/403 to a forbidden view, 404 to missing record, 400/422 to invalid filters and other failures to temporary unavailability. The default flag is false, so existing handling elsewhere stays intact. JWT refresh/authentication behavior remains in its existing interceptor; this flag grants no access or refresh bypass. [Context token][f-context], [error interceptor][f-error], [JWT interceptor][f-jwt].

### Runtime localization and fallback

`operationsText()` first asks the existing TranslationService for `Operations.<key>`. When the service returns the unresolved full key, it uses the new English fallback dictionary, then the key if no fallback exists. It does not fill other languages with invented translations. New labels can later enter the normal runtime catalog. [Operations text][f-text], [runtime translations][f-translation].

```typescript
  const full = `Operations.${key}`; const value = service.translate(full);
```

RTL support therefore does not mean every new sentence is already translated. Text direction, logical spacing and isolated IDs/money work with an RTL language while untranslated labels can remain English.

## Preserved actions have a different responsibility

The enhanced fulfillment route retains existing `FulfillmentService` client calls to:

- `POST /api/fulfillment/{id:guid}/retry`, with revision, reason and email selection.
- `PUT /api/fulfillment/control`, with revision, enabled flag and reason.

The UI blocks repeated submissions while busy and requires a nonblank trimmed reason. Processing/email retry eligibility is Retry or ReviewRequired; UnknownDelivery and Accepted are not new retry targets. The server still checks its own evidence, idle/state/revision and environment rules, and appends audit history. A stale revision or ineligible record can return 409; the operator gets a conflict message and must refresh current state. The new GETs and automatic view initialization do not trigger either action. [Existing controller][b-fulfillment], [client actions][f-fulfillment-service].

`OperationsListComponent.toggle()` handles the retained worker control. `OperationsDetailComponent.retry()` selects the execution or email revision and calls the retained retry endpoint. Neither is a checkout activation control, financial override, force-complete action or automatic uncertain-email resend. Existing customer processing status still uses authenticated ownership through its separate `/api/fulfillment/orders/{orderId:int}` endpoint.

## Security and tests that check the important boundaries

The protections work together: navigation hides unavailable entries, route guards require the policy, and every new server action requires SuperAdmin. Customer ownership checks remain separate and unchanged. Explicit DTOs restrict the response even if a developer later expands a template. No-store discourages caching of privileged evidence. No-tracking, a read-only dependency design and regression assertions protect against accidental effects; none replaces the others.

The [admin SQL tests][b-tests] use real isolated SQL and synthetic providers. Representative cases cover:

- `OperationsHttpReadsEnforceSuperAdminNoStoreAndLeaveCustomerOwnershipUnchanged`: anonymous/non-SuperAdmin denial, authorized reads, no-store and preserved owner boundary.
- `OperationsReadContractsExcludePrivateEvidenceAndDoNotWriteOrCallProvider`: excluded fields, no tracked entities, before/after business-record equality, and unchanged provider call counts.
- `OperationsKeepCheckoutsWithoutAttemptsOrOrdersVisibleAndPageInSql` and `OperationsNeverGuessInboxAssociationsFromMalformedOrConflictingFacts`: missing/invalid evidence without invented links.
- `OperationsFilterMailIndependentlyAndDoNotCountCompleteHistoricalHandoffsAsBacklog` and `OperationsSeparateDueFromFutureRetriesAndReadGlobalAuditEntries`: accurate independent states/counts/timing/history.
- `OperationsShowMissingExecutionAndBothCompletedAndRemainingSavedLines`, `OperationsShowConflictingMarkersAndRejectUnsupportedFilters`, and `OperationsKeepUnresolvedSavedMoneyAndValidateInvoiceRecoveryEvidence`: missing/contradictory line evidence, unknown money and verified invoice-evidence links.
- The invalid paging/sort/state theory and representative synthetic views test supply further contract and fixture coverage.

Angular route/component tests cover loading/forbidden/empty/no-match/missing states, combined filters, URL/back context, cancellation, saved currency, unresolved totals, local error handling and the preserved reason/revision/409/no-resend rules. These are useful contracts, but a component test alone cannot prove its real router/interceptor/server integration.

### The focused validation follow-up

The original complete frontend run had passing test cases but uncaught errors. Investigation reproduced two navbar policy requests and one initial product-type load escaping isolated tests to an unavailable local API.

The navbar fixture ran `ngOnInit()` through `detectChanges()` and then called it manually again, creating duplicate policy subscriptions. Its fix uses a fresh user stream and one lifecycle, explicit HttpClient testing, an expected/flushed policy response, awaited observable checks and teardown verification. Product-types now explicitly handles its initial read and checks real-shaped data/paging plus subscription cleanup. Production URLs/auth/error handling were not changed for these fixture fixes. [Navbar spec][f-navbar-test], [product-types spec][f-types-test].

The previously skipped restore case needed an actual restored partial purchase and handoff. The follow-up created a synthetic source, made a checksum-verified SQL backup, restored it into new targets without replacement, checked database integrity/equality, then executed the named case and full suite. The strengthened test requires initially incomplete work with one completion record, preserves the original deduction, completes only missing work, and actually attempts the uncertain mail claim with enabled controls. No preparation or transport call occurs for that uncertain operation. The normal prerequisite guard remains for environments without such a fixture. [Restore test][b-restore-test].

### Historical results and their limits

These figures are attributed to the implementation/validation phases recorded before this writing task. They are **test-case totals, not individual assertion totals**.

| Evidence phase | Recorded result | What it establishes and what it does not |
| --- | --- | --- |
| Initial admin implementation | Backend 565 passed / 1 restored-case skip; frontend 329 cases passed but 3 uncaught errors; builds passed | Useful implementation evidence, not a fully green complete validation |
| Focused validation follow-up | Frontend 331 passed with zero uncaught errors and exit 0; backend 566 passed with zero skips; builds passed | Corrected fixtures and executed restored-state coverage in declared isolated environments |
| Earlier six Cypress cases | Passed with actual built UI and synthetic API responses | Browser/UI behavior with a synthetic host; not authenticated integration against actual SQL endpoints |
| Later authenticated browser smoke | SuperAdmin real SQL list/detail, missing-record view, Standard 403, anonymous/tampered 401, unchanged business snapshot | Real operations controller/SQL plus application Identity/JWT validation, using a fixture login/bootstrap adapter; not the complete production AccountController/MFA/refresh workflow |

No application suite, SQL restore, payment or email integration was rerun for this article. Documentation work checks source/excerpts, contracts/examples, links and every diagram. The [verification note](0072_Documentation_Verification.md) records these checks and the provenance of the historical evidence. No new production readiness or delivery claim follows from writing documentation.

## Practical use and source snapshot

Use the existing local application setup and schema, then sign in as SuperAdmin. Open Admin → Purchase operations, or `/admin/operations/checkouts`. Search a known order/checkout/attempt and follow its linked detail. Use Payment inbox for receipt processing, Order processing for remaining saved lines, and Invoice email with combined filters for completed processing plus a review/uncertain message.

Open the saved order for historical money and snapshot provenance. Follow existing invoice and variant-stock-history links when needed. Read Controls and Activity history to understand recorded flags/actions; **do not enable checkout or workers merely to view evidence**. Refresh current state before considering an already-authorized recovery action. Unresolved money, missing records and uncertain email remain visible facts, not invitations to invent evidence.

This feature requires the normal existing schema; it adds no migration to apply. Ordinary application startup behavior and deployment gates still belong to the existing setup, not these GETs.

### Inspected commits and local differences

Source inspection date: **27 October 2026**.

| Repository | Exact inspected commit | Relevant local differences |
| --- | --- | --- |
| Backend | [a0fda215359d1200a3895e255e2860b83a3b0548](https://github.com/jahanalem/LiliShop-backend-dotnet/tree/a0fda215359d1200a3895e255e2860b83a3b0548) | Clean; inspected files match their committed contents |
| Frontend | [017892e5977651c602c79115dc56cee3609175d7](https://github.com/jahanalem/LiliShop-frontend-angular/tree/017892e5977651c602c79115dc56cee3609175d7) | Clean; inspected files match their committed contents |

The documentation repository started at [0cf26504ef947ae871681e074aa29f7829e79667](https://github.com/jahanalem/LinkedIn2GitHub/tree/0cf26504ef947ae871681e074aa29f7829e79667), with three existing untracked PDF exports preserved. The application commits were available through GitHub when checked. Source links below are pinned to them, including the committed validation follow-up specs. No tag/commit was created to manufacture a clean reference. Documentation remains uncommitted; pre-existing unrelated documentation files were preserved. The [source manifest](0072_Source_Manifest.json) records inspected source hashes without publishing machine-specific configuration.

### Compact implementation reference

Backend paths are relative to the backend repository; frontend paths to the Angular project root.

| Source | Central members to follow |
| --- | --- |
| [DTOs: `Main/LiliShop.Application/DTOs/Operations/OperationsDtos.cs`][b-dtos] | OperationsQuery/Page/Summary and the explicit row/detail/control/audit records |
| [Reader: `Main/LiliShop.Infrastructure/Checkout/AdminOperationsReader.cs`][b-reader] | All 12 async reads; Validate, SafeCode, SafeText, Timing and Now |
| [Controller: `Main/LiliShop.API/Controllers/OperationsController.cs`][b-controller] | Summary, Checkouts, Checkout, Inbox, Receipt, Processing, Work, Mail, MailWork, Order, Controls, Audit; Read helper |
| [DI: `Main/LiliShop.API/Extensions/ApplicationServiceExtensions.cs`][b-di] | AddApplicationServices registration and existing clock/model-validation setup |
| [EF context: `Main/LiliShop.Infrastructure/Data/ShopDbContext.cs`][b-context] | DbSets and optional order-attempt relation; paired checkout/fulfillment/order/invoice configurations define physical schema |
| [Routes: `src/app/features/admin-area/admin/operations/operations.routes.ts`][f-routes] | OPERATIONS_ROUTES, with parent guards in admin.routes.ts |
| [Client: `src/app/core/services/operations.service.ts`][f-service] | summary/list/checkout/receipt/work/mail/order/controls |
| [List: `src/app/features/admin-area/admin/operations/operations-list.component.ts`][f-list] | ngOnInit, search/change/filter/paginate/clear/refresh, loadContext, detailQuery, display, retained toggle |
| [Detail: `src/app/features/admin-area/admin/operations/operations-detail.component.ts`][f-detail] | ngOnInit, read/buildLinks, moneyRecord/linkQuery, refresh and retained canRetry/retry |
| [Controls and UI helpers][f-controls] | OperationsControlsComponent; [operations-ui.ts][f-ui] contains display, text, badge, ID, nav and line helpers |
| [Styles and templates][f-styles] | operations.scss plus [list][f-list-html]/[detail][f-detail-html] templates; controls uses its inline template |
| [Runtime labels][f-text] and [local error context][f-context] | operationsText/OperationsTextPipe and HANDLE_ERROR_LOCALLY with errorInterceptor |
| [SQL tests][b-tests], [restore test][b-restore-test], [Angular routes][f-route-tests] | Read correctness, ownership, safe states and recovery-action protection |

[b-reader]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Checkout/AdminOperationsReader.cs
[b-controller]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.API/Controllers/OperationsController.cs
[b-base]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.API/Controllers/BaseApiController.cs
[b-dtos]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Application/DTOs/Operations/OperationsDtos.cs
[b-di]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.API/Extensions/ApplicationServiceExtensions.cs
[b-context]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Data/ShopDbContext.cs
[b-checkout-map]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Data/Config/CheckoutConfiguration.cs
[b-work-map]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Data/Config/FulfillmentConfiguration.cs
[b-order-map]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Data/Config/OrderConfiguration.cs
[b-invoice-map]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Data/Config/InvoiceConfiguration.cs
[b-checkout-service]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs
[b-fulfillment]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/LiliShop.API/Controllers/FulfillmentController.cs
[b-tests]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/Applications/Lili.Shop.Tests/Services/AdminOperationsSqlTests.cs
[b-restore-test]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/a0fda215359d1200a3895e255e2860b83a3b0548/Main/Applications/Lili.Shop.Tests/Services/RecoverySqlA6Restore.cs
[f-routes]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations.routes.ts
[f-admin]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/admin.component.ts
[f-wrapper]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/fulfillment/fulfillment.component.ts
[f-service]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/services/operations.service.ts
[f-models]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/shared/models/operations.ts
[f-list]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-list.component.ts
[f-list-html]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-list.component.html
[f-detail]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-detail.component.ts
[f-detail-html]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-detail.component.html
[f-controls]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-controls.component.ts
[f-ui]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations-ui.ts
[f-styles]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations.scss
[f-money]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/shared/currency.ts
[f-context]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/interceptors/local-error-handling.ts
[f-error]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/interceptors/error.interceptor.ts
[f-jwt]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/interceptors/jwt.interceptor.ts
[f-text]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/i18n/operations-text.ts
[f-translation]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/i18n/translation.service.ts
[f-fulfillment-service]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/services/fulfillment.service.ts
[f-route-tests]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/operations/operations.routes.spec.ts
[f-navbar-test]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/shared/components/nav-bar/nav-bar.component.spec.ts
[f-types-test]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/product-types/product-types.component.spec.ts

[f-admin-routes]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/admin.routes.ts
[f-admin-html]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/features/admin-area/admin/admin.component.html
[f-guard]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/017892e5977651c602c79115dc56cee3609175d7/src/app/core/guards/auth.guard.ts

## Follow-up on 17 December 2026

SuperAdmins can call `GET /api/operations/checkouts/{id}/payment-inspection` through the backend API or Swagger. This read-only, sandbox-only lookup checks the payment linked to an eligible expired checkout and reports Stripe's status, amount received and currency. The Angular admin views still show saved records only. Payment verification, refunds, inventory changes and fulfillment require separate workflows. [Backend inspection guide](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/10f98ab0f5c158dcb8653e6a7c4b943b339fc868/Main/LiliShop.API/README.DevelopmentCheckout.md#L39-L47) · [Angular operations client](https://github.com/jahanalem/LiliShop-frontend-angular/blob/32140a5992cd38c028d8ac3e5e9354f162832e4a/src/app/core/services/operations.service.ts)

Stripe captured the payment for sandbox order 60. LiliShop rejected the webhook because the signing secret did not match. The checkout later expired and released its reservations. The case remains unresolved. A separate sandbox purchase completed after the configuration was corrected, exercising the normal checkout path.

In a separate regression run on 17 December, all 588 backend tests passed, including a case that used a simulated Stripe provider to check the inspection after a rejected webhook. Production payment reconciliation still needs a process to review provider and order records and approve any corrective action. [Regression case](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/10f98ab0f5c158dcb8653e6a7c4b943b339fc868/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs#L376-L504)
