# Building a Reliable Checkout: Durable Payments, Webhooks and Recovery in LiliShop

Later companion: [Testing and Hardening Checkout and Order Recovery](0070_Testing_and_Hardening_Checkout_and_Order_Recovery_in_LiliShop.md) explains subsequent inbox and inventory hardening, browser/provider integration, current mail-path scope and release evidence. This article keeps its original implementation and validation boundary.

# LiliShop checkout · Following one 65 EUR purchase

## If you only read one page

A customer buys two units at 30 EUR each and pays 5 EUR for shipping. They click to pay 65 EUR, then lose the connection. SQL Server knows what the shop saved. Stripe knows what happened to the card payment. Neither system can undo the other’s work. LiliShop needs enough evidence to resume the same purchase and find out whether the customer paid.

First, the shop saves the purchase and its price. Second, it asks Stripe to prepare the payment after the SQL transaction ends, using the same key if it has to retry. Third, it checks Stripe’s signature and saves the receipt before acknowledging delivery. Fourth, a worker checks the amount requested and received, currency, account, mode, purchase details and stock reservations before recording the payment. Fifth, the same commit saves a separate, blocked instruction for fulfillment.

**CheckoutSessions** stores the buyer, request identity, agreed purchase, expiry, state and eventual order link. **CheckoutPaymentAttempts** stores the expected money, Stripe account and mode, create key, temporary work claim, Stripe payment ID and verification evidence. **PaymentInbox** stores signed-event identifiers, selected payment facts and the worker’s progress. **FulfillmentHandoffs** links a verified attempt to its order so fulfillment has one instruction to pick up. **CheckoutControls** holds the shared settings for enabling and pausing starts. **CheckoutControlAudits** records who changed those settings, when and why.

**Orders.PaymentFlowVersion** distinguishes older orders from orders created by this flow. **Orders.CheckoutAttemptId** connects a new order to its payment attempt. **InventoryReservations.CheckoutAttemptId** identifies the stock held for that attempt. Older orders keep version zero and older rows keep their empty attempt links.

In the version documented here, a signed-in buyer with a confirmed email can use the isolated test flow. The shop can resume the purchase, reserve both units, verify the 65 EUR and record the handoff. Ordinary checkout stays closed because no worker consumes that handoff to deduct stock, invoice, email or dispatch the order. The release also needs real Stripe sandbox evidence, a transition plan for older clients and payments, and a capacity test of the shared SQL lock.

If you are a developer, start with sections 3–5. If you are an operator, start with sections 7 and 9. If you are tracing a bug, start with sections 6 and 10.

<a id="a-customer-should-pay-for-one-saved-purchase"></a>

## 1. The problem in one page

A customer buys two units at 30 EUR each and chooses 5 EUR shipping. They agree to pay **65 EUR**. They click the payment button. A few seconds later, the page stops responding.

Should they click again?

The browser cannot tell what happened. Stripe may already have accepted the request. LiliShop may already have saved the order. The only thing the customer knows is that they never saw a reply.

SQL Server can save an order and its stock reservations in one **transaction**. If reserving the second item fails, SQL can undo the first reservation too. Stripe runs a separate system. Rolling back SQL cannot undo something Stripe has already accepted. Keeping the SQL transaction open while calling Stripe would leave the same problem if the connection broke.

Six situations explain why “charge the card and save the order” is insufficient.

| What happens | What can go wrong with the 65 EUR purchase |
|---|---|
| The customer confirms payment before LiliShop finishes the order. | Stripe can receive the money while the shop still lacks an order or a reservation for both units. |
| Stripe accepts a request, but its reply gets lost. | If LiliShop retries with a new identity, it can create a second payment object for the same purchase. |
| Two start requests arrive together. | Two application instances can each try to create the first order. Disabling the browser button cannot settle that race in SQL. |
| Stripe delivers a message twice or out of order. | A second success can repeat completed work. An older failure can undo a newer success if the shop simply trusts the last message it receives. |
| LiliShop stops between saving a receipt, recording the money and marking the work complete. | After restart, it can forget a message it already accepted or apply a payment it already recorded. |
| A genuine payment belongs to a different agreement. | A payment for 6.50 EUR, for 65 USD, or for another order cannot settle this customer’s 65 EUR purchase. |

See [section 6.3](#section-6-3) for what survives a lost webhook response and [section 8.1](#section-8-1) for what the shop can tell the buyer.

Here a **webhook** is a server-to-server message. A SQL **commit** makes the local changes durable. A **rollback** undoes an unfinished transaction. These six scenarios describe design risks.

<a id="the-solution-from-the-top-down"></a>

## 2. The big idea

Before LiliShop asks Stripe to do anything, it saves what the customer agreed to buy. For our customer, that means **two units at 30 EUR each, plus 5 EUR shipping, for a total of 65 EUR**. If the connection breaks later, both the browser and the server have a way to return to that same purchase.

### 2.1 Save the purchase first

The server calculates the price and saves a **snapshot**. A snapshot is a fixed copy of the purchase at that moment. It includes the items, quantities, prices, shipping address, delivery cost and currency.

LiliShop saves two records in one SQL transaction. `CheckoutSessions` holds the purchase agreement. `CheckoutPaymentAttempts` holds the payment the shop expects for that agreement. The attempt records `AmountMinor = 6500` and `Currency = "eur"`. **Minor units** are cents in this example.

Suppose the catalog price changes from 30 EUR to 40 EUR while the customer is refreshing the page. When the browser repeats the same start request, LiliShop finds the saved checkout. It still expects **65 EUR**.

### 2.2 Ask Stripe to prepare one payment

After the SQL transaction commits, LiliShop asks Stripe to create a **PaymentIntent**. This is Stripe’s record for a payment as it moves from preparation through confirmation. Creating it does not, by itself, charge the card.

Imagine Stripe creates `pi_example65`, but its reply never reaches LiliShop. The shop now has a payment attempt with an empty `PaymentIntentId`. It also has something it saved **before** the call: the `ProviderKey` for this particular create request.

Within its allowed retry window, LiliShop can repeat the request with the same amount, currency and key. Stripe receives the key as `IdempotencyKey` and can recognize the original operation. That is **idempotency** in practice. A lost reply can lead to a second request without creating a second payment for the customer. Once LiliShop knows the real Stripe ID, it retrieves that object directly.

### 2.3 Reserve the goods before the customer can confirm

LiliShop first saves the real Stripe ID. In a separate SQL transaction, it reserves both units, creates the pending order and changes the checkout state to `Ready`. Those three changes commit together. If the stock reservation fails, the customer does not get a ready order with missing stock.

`Ready` answers a specific question: **“Do we have an order, a known Stripe payment and all the stock this purchase needs?”** The customer still has to pay.

When the browser asks to confirm, LiliShop checks the owner, order, expiry and reservations. It retrieves the PaymentIntent from Stripe outside SQL, then checks again. An administrator could have paused checkout during that network call. Only if the checks still pass and Stripe allows confirmation does LiliShop release the **client secret**. See [section 5.8](#section-5-8) for the authority that comes with the secret.

### 2.4 Save Stripe’s message before answering it

Stripe sends a signed webhook to LiliShop. For the receipt transaction and the meaning of its HTTP response, see [section 6.3](#section-6-3).

### 2.5 Verify the money, then record the handoff

A background worker reads the saved receipt. For this purchase, it checks that Stripe was asked for **6500 cents** and that Stripe actually received **6500 cents**. It checks EUR, the Stripe account, test or live mode, the payment and purchase identities, the order and the two reserved units. A genuine Stripe message about a different payment cannot settle this order.

For the instruction saved with the verified payment and why it stays blocked, see [section 6.6](#section-6-6).

```mermaid
flowchart TD
    Browser["Authenticated browser request"] --> Save["Commit checkout, purchase and attempt"]
    Save --> Provider["Create or retrieve Stripe payment outside SQL transaction"]
    Provider --> Link["Commit real provider association"]
    Link --> Ready["Commit order, all reservations and Ready together"]
    Ready --> Gate["Owner and readiness checks around provider retrieval"]
    Gate --> Confirm["Browser confirms using an authorized client secret"]
    Confirm --> Event["Stripe sends signed receipt"]
    Event --> Inbox["Commit sanitized inbox receipt before HTTP 200"]
    Inbox --> Worker["Worker claims and verifies saved financial agreement"]
    Worker --> Decision{"Does all evidence match?"}
    Decision -->|"Yes"| Verified["Commit PaymentVerified, paid order and blocked handoff"]
    Decision -->|"No"| Review["Preserve review evidence and pause where required"]
    Verified --> Blocked["BlockedAwaitingA5: fulfillment consumer absent"]
```

The examples use invented identifiers. Order `123`, Stripe payment `pi_example65` and event `evt_example65` all refer to the same fictional purchase. None identifies a customer or a recorded test run.

### Which version are we reading?

This is a rewrite of article 0068. Its backend and frontend baselines are fixed. It also documents a local correction to the frontend status route and eight Router tests inspected on 23 October 2026. At that time those two files had no new commit link. The route note gives their paths and hashes. Backend paths start at `Main/`. Frontend paths start at `src/`, with no extra `LiliShop/` directory. Unrelated untracked configuration falls outside the article. [Original article](https://github.com/jahanalem/LinkedIn2GitHub/blob/main/0068_Durable_Checkout_and_Verified_Payments_in_LiliShop.md) · [Backend commit `5d463095031b0164710e8e0167a238d070993fca`](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/5d463095031b0164710e8e0167a238d070993fca) · [Frontend commit `2f1d07ccda915567a59f0657f9d15741d2cb18e4`](https://github.com/jahanalem/LiliShop-frontend-angular/commit/2f1d07ccda915567a59f0657f9d15741d2cb18e4) · [Local routing correction](#routing-correction-source-note)

Throughout this document, “implemented,” “blocked” and “tested” refer to **that version**. In particular, its original test run did not exercise a real Stripe bank challenge. Article 0070 covers later inbox and inventory changes, browser/provider integration, the mail path and later release evidence. [Testing and Hardening Checkout and Order Recovery](https://github.com/jahanalem/LinkedIn2GitHub/blob/main/0070_Testing_and_Hardening_Checkout_and_Order_Recovery_in_LiliShop.md)

### Where to look next

- **Follow the customer.** Start with [the lost reply](#a-customer-should-pay-for-one-saved-purchase), [the five decisions](#the-solution-from-the-top-down) and [the different identities](#identity-and-immutable-evidence). Then follow the [tables](#database-relationships-and-checkout-states), [checkout steps](#preparation-before-confirmation), [verification](#the-worker-verifies-money-before-recording-it) and [crash recovery](#recovery-replays-work-without-inventing-a-new-purchase).
- **Read the code.** Look up a [term](#appendix-a-glossary), [field lifecycle](#field-lifecycle), [class or method](#appendix-f-types-and-members), [API route](#api-reference), [Angular behavior](#angular-follows-the-saved-checkout) or [changed file](#appendix-d-implementation-coverage-matrix).
- **Check a release claim.** See the [test evidence](#failure-scenarios-and-test-evidence), [operations reference](#local-use-and-the-current-operational-boundary) and [source index](#appendix-e-source-and-test-index).

<a id="database-relationships-and-checkout-states"></a>

## 3. The six new tables

The migration adds six tables to LiliShop’s existing SQL Server database. **Only two new rows are needed for the first commit of our 65 EUR checkout:** one session and one payment attempt. At that point there is no order, Stripe receipt or fulfillment handoff for this purchase.

| Table | When it gets a row | What that row lets LiliShop do | What breaks if the table is missing? |
|---|---|---| --- |
| `CheckoutSessions` | When the customer starts a new checkout. | Find the same purchase after a retry and recover the original quote, including the 5 EUR shipping. | A retry cannot recover the original agreement or detect changed input under the same request key. |
| `CheckoutPaymentAttempts` | In the same commit as the session, before contacting Stripe. | Recover the expected `6500` cents, currency and create key after a timeout. Later, the row links the real Stripe payment to the verified result. | After an uncertain Stripe reply, the worker lacks the saved create key and expected money to recover and verify that attempt. |
| `PaymentInbox` | When LiliShop accepts a new signed Stripe event. | Keep the event through a restart. The worker can pick it up even if the API stopped just after returning HTTP 200. | Accepted messages can be lost on restart, and duplicate deliveries have no durable receipt to match. |
| `FulfillmentHandoffs` | On the first successful verification, in the same commit that marks the order paid. | Record that this particular order still needs fulfillment. Unique attempt and order links prevent a second instruction. | A paid order has no durable instruction for fulfillment or unique handoff to check on replay. |
| `CheckoutControls` | The migration creates one shared row, `Id=1`. | Give every app instance the same rollout and pause settings and the same row to lock during a checkout state change. | Application instances lose the shared pause settings and the row that serializes checkout changes. |
| `CheckoutControlAudits` | When an administrator changes the controls or the verifier pauses starts. | Preserve who changed the settings, when, why, and which flags resulted. The initial control seed has no audit row. | An operator can see the current flags but cannot reconstruct who changed them or why. |

### Reading the rows after a lost reply

Suppose Stripe created `pi_example65`, but LiliShop never received the reply. `CheckoutSessions.PurchaseJson` still contains the agreed **60 EUR in goods plus 5 EUR shipping**. `CheckoutPaymentAttempts.ProviderKey` still contains the key for the original create operation. `CheckoutPaymentAttempts.PaymentIntentId` can still be `NULL`. Together, these fields tell the next worker what the buyer agreed to pay and how to retry the same operation. The empty field tells it only that LiliShop has yet to save Stripe’s ID.

Later, Stripe sends the success event `evt_example65`. For a moment you can see `PaymentInbox.State = Pending` while `CheckoutPaymentAttempts.VerifiedAt` is still null and the order is still pending. For how to interpret those rows, see [section 8.1](#section-8-1).

### The fields behind those decisions

**CheckoutSessions.** `StartAsync` writes `OwnerId`, `BuyerEmail`, `RequestKey` and `RequestHash` when it accepts a new start. A **hash** is a short, fixed-length fingerprint of some data. The request hash detects a changed request. The server prices the purchase and saves `PurchaseJson` and its separate `PurchaseHash`. The row starts at `Preparing` with a fixed creation time, expiry and flow version. At this point `OrderId` is null. When all holds and the order commit, it gains the order ID and becomes `Ready`. Review, verification, cancellation and expiry can change its state. Its saved agreement stays fixed.

**CheckoutPaymentAttempts.** In that same first commit, the service saves the attempt ID, checkout ID, expected amount, currency, account, mode and `ProviderKey`. Money uses **minor units**, the smallest currency units supported here: 65 EUR is `6500` cents. Before the first provider call, preparation adds a safe retry deadline and a **lease**, a temporary claim allowing one worker to proceed. It later saves the real `PaymentIntentId`. Only successful financial verification fills `VerifiedAt`, `VerifiedEventId` and `VerifiedFactsHash`. The [field lifecycle](#field-lifecycle) shows exactly which fields can be cleared or replaced. There is no separate attempt-status column.

**PaymentInbox.** `ReceiveAsync` records the account, event ID/type, API version, test/live mode, local receive time, raw-text hash and selected payment facts. The raw body stays out of SQL. A new accepted receipt normally starts `Pending`. A worker claims it, writes a token and expiry, increments its claim count and sets `Processing`. A later acknowledgement records a completion time and normally clears the claim. Some signed messages go directly to `Review` at intake and never have a worker completion time.

**FulfillmentHandoffs.** When money passes verification, the same commit saves the handoff's ID, attempt ID, order ID, creation time, kind `FulfillVerifiedPaymentV1` and state `BlockedAwaitingA5`. The attempt link and order link are each unique. An existing row is the worker's evidence that it already handed off this purchase. This type has no lease or completion fields, and the version documented here has no consumer for it.

**CheckoutControls.** The migration creates row `Id=1`. Its starting values are `NewFlowEnabled=false`, `StartsPaused=true`, `Revision=0`, `ChangedBy="migration"` and `ChangedAt=2026-10-23T00:00:00+00:00`. An administrator can update the flags. A verifier can pause starts. Each service change records the new revision, actor and time under the same SQL lock.

**CheckoutControlAudits.** A service change to the control row also inserts an audit row before that transaction commits. SQL supplies the audit ID. The service supplies the revision, resulting flags, actor, reason and time. A later control change inserts another row. It does not edit history. The seed at revision zero has no matching audit entry.

<a id="identity-and-immutable-evidence"></a>

### Five identities you will see in the code

Use the prefix to follow the example. `pi_` identifies a payment at Stripe. `evt_` identifies a message about a payment. Several messages can describe one payment.

| Identity | Owner and purpose | Example |
| --- | --- | --- |
| Request identity | A browser-generated `CheckoutStart.RequestKey`, scoped to numeric `OwnerId`, identifies one logical start operation. | `11111111-1111-4111-8111-111111111111` |
| Checkout identity | `CheckoutSession.Id` identifies the saved purchase and lifecycle. | `22222222-2222-4222-8222-222222222222` |
| Attempt identity | `CheckoutPaymentAttempt.Id` identifies the one financial attempt allowed for this checkout in version 1. | `33333333-3333-4333-8333-333333333333` |
| Provider identity | A real Stripe `PaymentIntentId`, qualified by account and mode, identifies the provider object. | `pi_example65`, direct account `acct_example`, test mode |
| Event identity | `PaymentInbox.EventId`, scoped to provider account, identifies one accepted signed event. | `evt_example65` |

For the create key, its SQL column and its names in the provider request, see [section 5.6](#section-5-6) and [section 6.1](#section-6-1).

### How SQL connects these rows

A **foreign key** makes a child row refer to an existing parent. A **unique index** prevents two qualifying rows from having the same key. The diagrams show what SQL permits. The service creates a session and attempt together, but a foreign key alone cannot require every parent to have a child.

```mermaid
erDiagram
    direction TB
    CheckoutSessions ||--o| CheckoutPaymentAttempts : "CheckoutId unique"
    Orders o|--o| CheckoutSessions : "OrderId nullable and unique"
    CheckoutPaymentAttempts o|--o| Orders : "CheckoutAttemptId nullable and unique"
    CheckoutPaymentAttempts o|--o{ InventoryReservations : "CheckoutAttemptId nullable"
    ProductVariants ||--o{ InventoryReservations : "ProductVariantId"
    CheckoutSessions {
        uniqueidentifier Id PK
        int OwnerId
        uniqueidentifier RequestKey
        int OrderId FK "nullable"
    }
    CheckoutPaymentAttempts {
        uniqueidentifier Id PK
        uniqueidentifier CheckoutId FK,UK
        string PaymentIntentId "nullable"
    }
    Orders {
        int Id PK
        uniqueidentifier CheckoutAttemptId FK,UK "nullable"
        int PaymentFlowVersion
    }
    InventoryReservations {
        int Id PK
        uniqueidentifier CheckoutAttemptId FK "nullable"
        int ProductVariantId FK
    }
    ProductVariants {
        int Id PK
    }
```

Every attempt belongs to one session. A session can have at most one attempt in version 1. Each optional order link becomes unique when filled in. SQL checks each link separately. The service must still check that the order, attempt and session all point to the same purchase. A single attempt can reserve several variants, once per variant. The existing variant-to-reservation foreign key cascades deletes. The new checkout foreign keys restrict deletion.

```mermaid
erDiagram
    direction TB
    CheckoutPaymentAttempts ||--o| FulfillmentHandoffs : "AttemptId unique"
    Orders ||--o| FulfillmentHandoffs : "OrderId unique"
    CheckoutPaymentAttempts {
        uniqueidentifier Id PK
        string VerifiedEventId "correlation only"
    }
    Orders {
        int Id PK
    }
    FulfillmentHandoffs {
        uniqueidentifier Id PK
        uniqueidentifier AttemptId FK,UK
        int OrderId FK,UK
        string State
    }
```

A handoff must reference an existing order and attempt. Both links are unique. The attempt's `VerifiedEventId` records which message verified the money. SQL does not join that field to the inbox through a foreign key.

```mermaid
erDiagram
    PaymentInbox {
        bigint Id PK
        string ProviderAccount "part of composite unique key"
        string EventId "part of composite unique key"
        string FactsJson "stored correlation facts"
        string State
    }
    CheckoutControls {
        int Id PK "must equal 1"
        bigint Revision
    }
    CheckoutControlAudits {
        bigint Id PK
        bigint Revision UK
        string Reason
    }
```

A signed event may refer to a legacy or unknown payment, so the inbox keeps its local identifiers as facts inside JSON. It can preserve the message even if no matching order exists. A control revision connects the history and current row by value, with no control-to-audit foreign key. Likewise the migration adds no foreign key from the saved `OwnerId` or `BuyerEmail` to the user table. For SQL types, initializers, all keys and checks, see the [database reference](#appendix-c-complete-database-reference).

<a id="what-the-persisted-checkout-state-actually-means"></a>

### What a saved checkout state tells you

```mermaid
stateDiagram-v2
    [*] --> Preparing
    Preparing --> Ready: "Real provider identity and local readiness commit"
    Preparing --> Expired: "Preparation finds lifetime elapsed"
    Ready --> Expired: "Expiry releases unverified holds"
    Preparing --> ReviewRequired: "Preparation conflict or create window elapsed"
    Ready --> ReviewRequired: "Binding or signed evidence mismatch"
    Ready --> PaymentVerified: "Signed success passes every financial and hold check"
    Preparing --> Cancelled: "Owner cancels unverified checkout"
    Ready --> Cancelled: "Owner cancels unverified checkout"
    Expired --> Cancelled: "Owner closes unverified checkout"
    ReviewRequired --> Cancelled: "Owner closes unverified checkout"
    Expired --> ReviewRequired: "Associated signed success cannot bind safely"
    Cancelled --> ReviewRequired: "Associated signed success cannot bind safely"
```

`Preparing` means LiliShop has the agreement and attempt. `Ready` means the real Stripe ID, order and every hold have committed. `PaymentVerified` means financial verification and the blocked handoff committed. `ReviewRequired`, `Expired` and `Cancelled` all prevent confirmation. These values are strings. Version 1 introduces no new state enum.

The arrows leave out same-state retries. A timeout can leave the purchase `Preparing` with `provider_outcome_uncertain`. Cancellation can close a checkout in review. Expiry can release unverified holds while leaving an existing review or cancellation state alone. An inconsistency found after payment can set a review reason and pause new starts while preserving `PaymentVerified`. There is no automatic transition from review back to ready and no operator replay endpoint.

One state appears only in an HTTP response. `ConfirmationAsync` may return `Verifying` when Stripe reports `processing` or `succeeded` while the SQL session still says `Ready`. A status GET reads saved state without calling Stripe. You will not find a `Verifying` transition in the session table.

<a id="existing-table-additions-and-preserved-context"></a>

## 4. What changed on existing orders and reservations?

LiliShop already had tables for orders and stock reservations. The new checkout needed a way to answer one question: **Which payment attempt do this order and these reserved units belong to?** The migration adds three columns to answer it.

### 4.1 Follow order 123

Our customer buys **two units of the same variant at 30 EUR each, plus 5 EUR shipping**. When checkout starts, LiliShop saves the session and payment attempt. Order `123` does not exist yet. Later, after the real Stripe payment ID has been saved, one SQL transaction creates the pending order, reserves the two units and marks the checkout `Ready`.

Here is what that transaction writes. In the example, `A` stands for the local attempt’s GUID.

| Column | Existing rows after migration | New rows when order 123 becomes ready |
|---|---|---|
| `Orders.PaymentFlowVersion` | `0`. SQL also supplies this default for an old-style insert that omits the column. | `1`. The checkout service explicitly marks the order as using the new payment flow. |
| `Orders.CheckoutAttemptId` | `NULL`. The migration does not guess which attempt belongs to an old order. | `A`. This links order 123 to the attempt expecting 6500 cents in EUR. |
| `InventoryReservations.CheckoutAttemptId` | `NULL`. The reservation belongs to the legacy stock flow. | `A`. The reservation for the two units belongs to the same attempt as order 123. |

**Two units of one variant produce one reservation row with `Quantity = 2`.** The unique index covers the pair `(CheckoutAttemptId, ProductVariantId)`. If a purchase contains two different variants, each can have its own reservation under attempt `A`. The order follows a different rule: a nonnull `Orders.CheckoutAttemptId` is unique, so a second order cannot claim attempt `A`.

### 4.2 Why an old paid order can have an empty attempt link

`PaymentFlowVersion` tells you **which payment flow created the order**. `Orders.Status` tells you **what happened to the order**. An old order can already be `PaymentReceived` while its version is `0` and its attempt link is `NULL`. The migration preserves its recorded payment history without inventing evidence.

The version also matters for a new order. At readiness, order 123 already has version `1` and attempt `A`, but its status is still `Pending`. Only successful financial verification changes the status to `PaymentReceived`.

The reservation link lets the stock workers find the rows they own. Legacy release and expiry queries select reservations where `CheckoutAttemptId` is null. A reservation linked to `A` stays with the new checkout flow, which checks verification before releasing the two units.

### 4.3 The SQL and EF Core rules

Both attempt links are nullable foreign keys to `CheckoutPaymentAttempts.Id`. SQL restricts deletion of a referenced attempt. In EF Core, the guarded save paths reject changes to an order’s saved version or attempt link. The reservation link has no equivalent tracked-write guard. The service checks its binding to the attempt and purchase before using it. SQL supplies the version default of `0`. This migration adds no SQL check limiting the order version to 0 or 1.

| Table/field | CLR / SQL; nullability; SQL default | Meaning and write path |
| --- | --- | --- |
| `Orders.CheckoutAttemptId` | `Guid?` / `uniqueidentifier`; nullable; no SQL default | Optional restricted FK to the durable attempt. Null for historical/legacy records; new readiness writes A. Unique among nonnull rows. Tracked protocol-identity changes rejected after insertion. |
| `Orders.PaymentFlowVersion` | `int` / `int`; nonnull; **SQL default 0** | Existing rows/old-style inserts remain legacy version 0. New service explicitly writes 1. No new SQL check restricts this column to 0/1; current binding requires 1. Tracked changes rejected. |
| `InventoryReservations.CheckoutAttemptId` | `Guid?` / `uniqueidentifier`; nullable; no SQL default | Optional restricted attempt FK. Null means legacy ownership; nonnull enables one hold per attempt/variant. It is not added to the context's snapshot-immutability switch; workflow/token/binding checks govern its use. |

Existing reservation rows still have an integer `Id`, `ProductVariantId`, `Quantity`, required `PaymentIntentId:nvarchar(256)`, `ExpiresAt:datetimeoffset` and `Status:nvarchar(50)`, converted from the existing enum. They keep their inherited timestamps, variant foreign key and cascade, plus their provider/status and status/expiry indexes. Existing `InventoryItems` holds the stock counters. Existing `InventoryTransactions` holds the **ledger**, the history of stock changes.

Orders already store `Subtotal`, nullable `ShippingPrice` and `Total` in `decimal(18,2)`, currency, snapshot state and provenance, address and line snapshots. The existing `CaptureMoneySnapshot` method and `CK_Orders_MoneySnapshot` check enforce their money rules, including nonnegative amounts, equality and provenance. The new migration leaves historical prices, missing evidence and the earlier migration intact.

<a id="preparation-before-confirmation"></a>

## 5. Follow the 65 EUR purchase from the first click to the blocked handoff

The customer sees one checkout. LiliShop sees several places where it must save its progress. To read the code, keep one question in mind: **If the app stopped immediately after this step, what would the next instance find in SQL?**

We’ll follow the same purchase throughout: two units at 30 EUR each, plus 5 EUR shipping. We’ll call the local payment attempt `A`, the Stripe payment `pi_example65`, and the eventual order `123`. The two sequence diagrams each start their transaction numbers at 1. The [field lifecycle](#field-lifecycle) identifies each write by name.

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as API and CheckoutService
    participant D as SQL Server
    participant P as Stripe provider
    B->>C: "POST checkout with owner-scoped request key"
    C->>D: "TX 1: lock control, quote once, insert session and attempt"
    D-->>C: "Commit purchase and expected money"
    C->>D: "TX 2: claim token and persist first-create window"
    D-->>C: "Commit lease"
    Note over C,P: "No SQL transaction is open during provider network calls"
    C->>P: "Create with stable key, or retrieve saved PaymentIntentId"
    P-->>C: "Provider facts and temporary client secret"
    C->>D: "TX 3: check token and facts, save real provider identity"
    D-->>C: "Commit association independently"
    C->>D: "TX 4: conditional holds, ledger, order snapshot and Ready"
    D-->>C: "Commit all local readiness changes together"
    C-->>B: "CheckoutView without client secret"
```

### 5.1 The browser saves a key before sending anything

**No checkout SQL transaction is open.** The review page checks the signed-in account and moves an email-confirmed customer to the payment step. On submit, Angular reads the basket, address and delivery choice. It sends product and optional variant IDs, quantities, address, delivery ID and basket ID. The server will supply prices. Card fields stay with Stripe Elements, the card-entry components provided by Stripe.

Before making the first HTTP request, Angular writes three values to storage for the signed-in user.

| Stored value | What Angular saves |
|---|---|
| `requestKey` | A new GUID for this purchase. A retry sends that same key. |
| `fingerprint` | The purchase input as JSON, including the sorted lines, shipping address and delivery choice. Angular can recognize or replay this input. |
| `checkoutId` | Initially null. Angular fills it when LiliShop returns the ID of the saved checkout. |

The browser **saved the key before sending the request**. Suppose the server commits the 65 EUR purchase and the browser loses the reply. The original key is still there for an explicit retry. Once Angular has a checkout ID, it can resume by ID. The [Angular reference](#angular-follows-the-saved-checkout) shows the exact local storage shape and its privacy implications.

<a id="normalize-the-requested-purchase-then-price-it-once"></a>

### 5.2 The API checks what the customer asked for

**Still no checkout SQL transaction.** Authenticated `CheckoutController.Start` gets a positive numeric owner from `ClaimTypes.NameIdentifier`. The client cannot choose an owner in the JSON body. The controller passes that owner and a `CheckoutStart` record to `CheckoutService.StartAsync`. A record here is a **data transfer object (DTO)**, a named set of values passed from one part of the application to another.

`CheckoutProtocol.Normalize` puts equivalent input into a predictable form. It requires a nonempty request GUID, a positive delivery ID, positive product IDs and positive variant IDs whenever supplied. It accepts 1–100 submitted lines and 1–1000 units per line. `BasketId` may be null. If present, its submitted length must be at most 100 characters and the value is trimmed. All six address fields must contain text and each trimmed value can be at most 200 characters.

Lines with the same product and optional variant are combined. The combined quantity must still be at most 1000. The service sorts the result by product ID and variant ID. Then it serializes the whole normalized request and computes `RequestHash`. This includes the key, basket reference, delivery ID, address and lines. SQL will store the hash. Angular separately retains the original sorted input for recovery.

**`OwnerId` and `RequestKey` find the earlier request. `RequestHash` tells the server whether the customer is still asking for the same thing.**

### 5.3 The first SQL transaction saves the agreement

**Reads.** `BeginAsync` locks `CheckoutControls` row 1. `Admit` checks whether this browser operation is allowed. `StartAsync` searches `CheckoutSessions` by `(OwnerId,RequestKey)`. If a row exists, its `RequestHash` must match. A match reuses the saved ID and proceeds to preparation. A changed input under the same key returns HTTP 409 `request_key_conflict`. Another owner can use the same GUID for an independent purchase.

| What SQL finds for this owner and request key | What LiliShop does |
|---|---|
| Same key, same hash | Uses the checkout ID already in the row. The original prices still apply. |
| Same key, different hash | Returns `409 request_key_conflict`. The existing agreement stays intact. |
| No row | Checks the buyer, prices the purchase and creates the session and its attempt together. |

**New purchase only.** `StartAsync` reads the database user. The user must exist, have confirmed their email and have a nonblank email address. `QuoteAsync` reads the delivery method, active products, variants, stock and translated attribute names and values. It requires exactly one eligible active variant with an inventory row for each input line. If the customer omits the variant and several are available, the server cannot choose for them.

For each line, the service checks available stock and reads `variant.Price`. `VariantSnapshotBuilder` builds the localized description and attributes. An explicit and an implicit selection can still resolve to the same variant. The quote merges them, rechecks the quantity ceiling and sorts by resolved variant ID. It trims the configured seller currency and converts it to lowercase.

**Writes.** A `PurchaseSnapshot` records version, delivery ID/name, address, products, variants, quantities, unit prices, names, picture URLs, SKU (stock-keeping unit), descriptions, attribute JSON, subtotal, shipping, total and currency. For this purchase the amounts are `60`, `5` and `65`, in `eur`. If the catalog later says 400 per unit, shipping becomes 99 or the seller switches to USD, an identical replay still uses this saved agreement.

SQL inserts `CheckoutSessions` and `CheckoutPaymentAttempts` in the same commit. The session gets its request and purchase evidence, buyer, identity, creation time, expiry and `Preparing` state. The attempt gets its identity, checkout link, `6500` expected minor units, `eur`, provider account, mode and stable `ProviderKey`. The order ID, Stripe payment ID and verified fields are still null. **At this commit, the agreement exists.** LiliShop could restart with the full quote even if no request had reached Stripe. [Start and quote][b-service] · [Request and purchase records][b-protocol]

### 5.4 A second SQL transaction claims the preparation work

**Reads.** `PrepareAsync` locks the control row, locks the session and loads its one attempt. Browser calls repeat admission and ownership checks. Internal recovery may continue previously accepted work while starts are paused. If there is no preparation or unknown-ID recovery left to do, return the current view. An active lease also returns the current view. No second worker needs to call Stripe while the first still owns the claim.

**Writes.** A worker taking the claim saves a random `LeaseToken` and `LeaseUntil = Now.AddMinutes(2)` on the attempt. For the first creation with an unknown Stripe ID it also saves `FirstCreateAt` and `CreateDeadline = Now.AddHours(23)`. It copies the saved purchase hash, expected money, account, mode and provider key into `ProviderRequest`, reads any known `PaymentIntentId`, and **commits before using the network**.

For the lifetime of the lock and the saved claim, see [section 6.2](#section-6-2).

| Time | What it controls |
|---|---|
| **2 minutes** from the claim | How long this worker can publish preparation results with its token. |
| **20 minutes** from checkout creation | How long the purchase and its stock holds are eligible for ordinary confirmation and first verification. |
| **23 hours** from the first create boundary | How long LiliShop may retry creation with the same provider key when it still lacks the Stripe ID. |

There are two time checks before the claim. If creation is still unknown and the create deadline has passed, direct preparation records `ReviewRequired` with `provider_key_window_elapsed`. If the checkout expired and there is no started, unknown creation to recover, it records `Expired`. Recovery of a previously started creation can still identify a Stripe object after local expiry or cancellation, within the safe window. That recovery cannot reopen the purchase. [Preparation branches][b-service]

### 5.5 LiliShop calls Stripe outside SQL

If `PaymentIntentId` is null, use `ICheckoutProvider.CreateAsync` with the saved parameters and key. If a real ID is already known, use `RetrieveAsync` on that ID. A **capture** means the provider has taken the payment. Creating this card PaymentIntent with automatic capture configures how a successful payment will complete. Creating the object alone does not collect the 65 EUR.

The adapter builds a scoped `StripeClient`. Before **each** create or retrieve, `ClientAsync` checks test mode, the `sk_test_` key prefix, the `acct_` account prefix and the actual account returned by `GET /v1/account`. That ID must equal `ExpectedAccountId`. Creation also checks that the saved request account and mode still match the settings. This adapter uses a direct Stripe account. It neither changes `StripeConfiguration.ApiKey` globally nor routes requests to Connect accounts.

```csharp
        var intent=await new PaymentIntentService(client).CreateAsync(new PaymentIntentCreateOptions {
            Amount=request.AmountMinor,Currency=request.Currency,PaymentMethodTypes=["card"],CaptureMethod="automatic",
            Metadata=new Dictionary<string,string> { ["checkout_id"]=request.CheckoutId.ToString(),["attempt_id"]=request.AttemptId.ToString(),
                ["flow_version"]="1",["purchase_hash"]=request.PurchaseHash }
        },new RequestOptions {IdempotencyKey=request.IdempotencyKey},ct);
        return new(Map(intent,settings.ExpectedAccountId),intent.ClientSecret);
```

[backend `Main/LiliShop.Infrastructure/Checkout/StripeCheckoutProvider.cs`, line 25](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/StripeCheckoutProvider.cs#L25).

Read the call in three pieces. **How much?** The attempt supplies 6500 cents in `eur`. **Which purchase?** The metadata names the checkout and attempt and identifies the saved quote. **Which operation?** The idempotency key identifies the create operation for attempt `A`, even if Stripe receives the request twice.

The four metadata entries are labels attached to the Stripe object so the shop can match it later. The request names this checkout and attempt, identifies version `"1"`, and carries the saved purchase hash. The adapter sends fixed integer money and `card` as the payment method. It provides no update, repricing, cancellation or refund operation.

Both create and retrieve return `ProviderPayment`. Its `ProviderFacts` contain the intent ID, status, requested and received amounts, currency, mode, account and four metadata strings. Missing metadata maps to `""`. The direct account comes from the checked client or, for a webhook, the signed endpoint context. There is no made-up account property on a PaymentIntent. The adapter also returns a transient client secret if Stripe supplied one. The start response discards it. For release to the browser, see [section 5.8](#section-5-8). [Provider contract][b-protocol] · [Account lookup and mapping][b-provider]

<a id="section-5-6"></a>

### 5.6 A third SQL transaction saves the real Stripe ID

**Reads.** Reacquire the control and session locks. A worker whose token differs or whose lease has expired returns the current view. For the fencing check and takeover after a crash, see [section 6.2](#section-6-2) and [section 6.5](#section-6-5).

The attempt carries two identifiers for different jobs. In the first transaction, LiliShop derives `checkout-v1:<attempt-guid>:create` from the attempt’s GUID and stores it in `CheckoutPaymentAttempts.ProviderKey`. On the way to Stripe, that value passes through `ProviderRequest.IdempotencyKey` and `RequestOptions.IdempotencyKey`. There is no SQL column named `IdempotencyKey`. A lost reply leaves the create key intact. The association transaction below fills a different column with the ID Stripe actually returned. [Start and preparation][b-service] · [Request records][b-protocol] · [Stripe adapter][b-provider]

**Writes.** Check the returned provider facts against the expected purchase and require an ID starting with `pi_`. On a match, fill `CheckoutPaymentAttempts.PaymentIntentId` if it was null and commit. **This commit is deliberately separate from order creation.** If the stock transaction fails a moment later, SQL can still tell the next worker to retrieve `pi_example65`. The preparation lease stays in place for the next transaction. If the facts conflict, record `provider_prepare_mismatch`, review/pause and clear the claim. If the call threw earlier and cancellation was not requested, a separate transaction clears only the matching claim and records `provider_outcome_uncertain`. The outcome could already exist at Stripe. There is no placeholder ID.

<a id="all-stock-holds-and-the-order-become-ready-together"></a>

### 5.7 A fourth SQL transaction reserves both units and creates order 123

**Reads.** Lock the control and session again, read the attempt and check **the same token and expiry a second time**. The first check protected the Stripe association. This check protects stock and order creation in a later transaction. For this work the session must still be `Preparing` and unexpired. The expected unconfirmed provider states are `requires_payment_method` and `requires_confirmation`. A different state goes to review with `provider_not_unconfirmed`.

**Writes.** Clear the lease fields in this transaction. If the purchase is no longer eligible, do no stock or order work. An expired `Preparing` session becomes `Expired`. On the eligible path, use the saved lines in ascending variant ID order. A **conditional update** changes a stock row only if enough units are still available at the instant of the write.

```csharp
                foreach(var line in p.Lines.OrderBy(x => x.VariantId))
                {
                    var affected=await db.InventoryItems.Where(x => x.ProductVariantId == line.VariantId && x.QuantityOnHand-x.QuantityReserved >= line.Quantity)
                        .ExecuteUpdateAsync(x => x.SetProperty(y => y.QuantityReserved,y => y.QuantityReserved+line.Quantity),ct);
                    if(affected != 1) throw new CheckoutProblem(409,"reservation_failed");
                    db.InventoryReservations.Add(new InventoryReservation {CheckoutAttemptId=a.Id,ProductVariantId=line.VariantId,
                        Quantity=line.Quantity,PaymentIntentId=a.PaymentIntentId!,ExpiresAt=s.ExpiresAt,Status=InventoryReservationStatus.Active});
                    db.InventoryTransactions.Add(new InventoryTransaction {ProductVariantId=line.VariantId,Delta=line.Quantity,
                        Type=InventoryTransactionType.Reserve,Reason="A4 checkout hold",PerformedBy="checkout"});
                }
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs`, line 166](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L166).

For the customer's two units, `QuantityReserved` goes up by two. `QuantityOnHand` stays where it was. A hold in `InventoryReservations` links this attempt, real Stripe ID, variant, exact quantity and checkout expiry. Its status is `Active`. A ledger entry in `InventoryTransactions` records `Reserve`. Every line must update exactly one stock row. The earlier stock check during quoting cannot promise that another buyer has left the units available.

After the final hold, read the delivery identity. Build `OrderItem` and `ProductItemOrdered` from the saved product facts, including SKU, variant description and attribute JSON. Create the pending order with the buyer email, address, subtotal, provider ID, `PaymentFlowVersion=1` and `CheckoutAttemptId`. `Order.CaptureMoneySnapshot(p.Shipping,p.Currency)` fixes shipping, total and currency. The first `SaveChangesAsync` obtains the order ID. The second saves `CheckoutSessions.OrderId`, `State="Ready"` and `ReviewReason=null`. **Both saves, every counter and every ledger row share one commit.**

If a later line fails, `reservation_failed` unwinds the whole transaction. An earlier successful stock update also rolls back. In a separate transaction the still-owning token can record `ReviewRequired` and `reservation_failed` and clear the lease. This stock failure does not pause other customers. Other persistence errors propagate as temporary failures. The separately committed `PaymentIntentId` remains available. EF's `ExecuteUpdateAsync` bypasses tracked entity save guards. The explicit transaction and row-count check do the work here. [EF conditional updates](https://learn.microsoft.com/en-us/ef/core/saving/execute-insert-update-delete)

<a id="confirmation-is-a-controlled-release-of-authority"></a>

<a id="section-5-8"></a>

### 5.8 The browser asks for permission to confirm payment

Order `123` is `Pending`, the session is `Ready`, and two units are reserved. To allow card confirmation, the server must check the customer still owns it, the two units are still held and the 65 EUR payment still matches. `CheckoutController.Confirmation` delegates to `ConfirmationAsync`.

| Where | What the code reads or writes |
|---|---|
| First confirmation transaction | Read and lock `CheckoutControls` and the session. Check admission and owner. Load the attempt, require `Ready`, valid expiry and `BoundAsync`. This reads the order, delivery identity, saved lines and address, stock counters and holds. Copy the real `PaymentIntentId` and commit. |
| Outside SQL | Retrieve the known intent from the checked provider account. Keep the facts and client secret in memory. |
| Final confirmation transaction | Read the control, locked session and attempt again. Repeat admission and ownership. Compare provider facts. Repeat readiness, expiry and all local binding checks. A mismatch can write review state, a pause and an audit row, and commit. The ordinary read-only result leaves this transaction by disposal. |

A pause can happen **during** the retrieval. If LiliShop checked permission only before the call, it could hand out a fresh secret after the operator paused starts. The second check closes that window.

| What the final check finds | What the browser receives |
|---|---|
| Provider identity, amount or metadata conflict | A review view without a secret. The service records `provider_confirmation_mismatch` and pauses starts. |
| Local readiness, expiry or binding fails | HTTP 409 `checkout_not_ready`. |
| Stripe is already `processing` or `succeeded` and the local checks pass | A `Verifying` view with a null secret. SQL can still say `Ready` while LiliShop waits for the signed event. |
| `requires_payment_method`, `requires_confirmation` or `requires_action`, with a nonblank secret and all checks passed | A `ConfirmationView` authorizing the owner's browser to confirm this intent. |
| Another provider state, or an empty secret where one is needed | HTTP 409 `provider_not_confirmable`. |

A **client secret** gives the owner’s browser temporary permission to confirm this particular PaymentIntent. Possessing it or reaching a success page does not prove that the 65 EUR was paid. After Stripe replies, Angular reads LiliShop’s status. The server verifies payment against the signed receipt and local purchase.

These paths do not save the client secret in SQL, the basket, the browser's retained identity or a navigation URL. A local pause, cancellation or expiry can block a future release. The shop's 20-minute SQL deadline does not revoke a secret that Stripe has already allowed the browser to use.

### 5.9 The customer confirms with Stripe

**No checkout SQL transaction is open.** Angular calls `stripe.confirmCardPayment` only after it receives that authorization. Stripe Elements supplies the card details. The customer may have to complete **strong customer authentication (SCA)**, such as a bank challenge. The browser callback never updates `Orders.Status`, clears the basket or authorizes shipping. For the status check after confirmation, see [section 5.8](#section-5-8). A status GET reads the owner's saved session and attempt with no tracking, no provider call and no explicit snapshot transaction. Its separate reads can observe nearby moments.

<a id="signed-receipts-enter-a-durable-inbox"></a>

### 5.10 The webhook endpoint saves the signed receipt

The endpoint is `POST /api/payments/webhook`. Stripe signs the request and sends `Stripe-Signature`. The endpoint accepts at most 1,048,576 bytes (1 MiB). Signature checking uses the **unmodified** raw body. The request proves its origin through the signature and endpoint configuration. It does not need the customer's login token.

Before SQL, `ReceiveAsync` checks `WebhookSecret` and `ExpectedAccountId` and calls `EventUtility.ConstructEvent(raw,signature,secret,throwOnApiVersionMismatch:false)`. A `StripeException` yields 400 `invalid_signature`. A JSON parse exception yields 400 `invalid_payload`. The event ID must be present and at most 100 characters. Account, event type and API version also have 100-character limits. Unusable identity yields 400 `invalid_event_identity`. Missing signing/account configuration yields 503 `webhook_context_not_configured`.

**Receipt transaction.** Lock the control row and look in `PaymentInbox` by `(ProviderAccount,EventId)`. Insert the signed event identity, context, receipt time, payload hash, selected facts and initial classification, or use the existing receipt on redelivery. A review that requires a pause also writes `CheckoutControls` and `CheckoutControlAudits`. For intake outcomes and the HTTP response, see [section 6.3](#section-6-3).

```mermaid
sequenceDiagram
    participant P as Stripe sender
    participant A as API and inbox service
    participant D as SQL Server
    participant W as Recovery worker
    P->>A: "Raw body and Stripe-Signature"
    A->>A: "Verify signature and extract curated facts"
    A->>D: "TX 1: lock control and persist unique receipt"
    D-->>A: "Commit durable receipt"
    A-->>P: "HTTP 200 only after commit"
    W->>D: "TX 2: claim Pending or expired Processing row"
    D-->>W: "Commit Processing, token and lease"
    W->>D: "TX 3: check token, money, purchase and holds"
    D-->>W: "Commit financial verification and blocked handoff, or reason"
    Note over D,W: "A crash here leaves committed money and a reclaimable Processing row"
    W->>D: "TX 4: acknowledge only with current token and lease"
    D-->>W: "Commit Completed, Ignored or Review"
```

### 5.11 The background worker claims, applies and acknowledges

A background worker is code that runs even after the browser has closed. Hangfire schedules it to poll SQL. `ProcessOneAsync` calls the following three methods in order. Each starts a new control-row transaction.

| Transaction | What it reads | What it can commit |
|---|---|---|
| `ClaimAsync` | In `PaymentInbox`, the oldest ID that is `Pending` or is `Processing` with an expired lease. | `State="Processing"`, fresh `LeaseToken`, two-minute `LeaseUntil` and `DeliveryAttempts + 1`. Return the row ID and token. If no eligible row exists, there is no claim. |
| `ApplyAsync` | The same receipt's state, token, deadline, facts, event type and context. For a known attempt, the attempt, locked session, and when necessary order, lines, holds, counters or prior handoff. | For the first valid success, write the attempt's verification evidence, session state, paid order and one blocked handoff. Other branches can record a reason, review and pause, or leave financial state alone. The receipt is still `Processing`. |
| `AcknowledgeAsync` | The same inbox row, current state, token, expiry and reason. | `Completed`, `Ignored` or `Review`, plus `CompletedAt`. Clear the inbox claim. A stale worker cannot acknowledge for its successor. |

For the difference between HTTP acceptance and worker acknowledgement, including a matching decline, see [section 6.3](#section-6-3) and [section 8.1](#section-8-1). [Worker implementation][b-inbox]

### 5.12 Where this checkout ends

For the handoff created by the financial commit and what still has to happen to order `123`, see [section 6.6](#section-6-6) and [section 7](#section-7).

### What you would see in SQL for order 123

Read down the table as if you were refreshing a database viewer. These are sample observations immediately after the indicated boundary, assuming no other transition has happened yet.

| Last completed action | Session state and order link | Attempt or receipt evidence | What remains to be done |
|---|---|---|---|
| Start commit | `Preparing`, `OrderId=null` | `AmountMinor=6500`, `Currency="eur"`, `ProviderKey` saved, `PaymentIntentId=null` | Contact Stripe using this attempt. |
| Claim commit | `Preparing`, no order | Token, two-minute lease and first-create window saved | The SQL lock is already released. The network operation may start. |
| Stripe creates the intent, but its reply is lost | Can still be `Preparing`, no order | Local `PaymentIntentId` can still be null | Retry safely within the window. The absence of a local ID cannot tell you whether Stripe has one. |
| Association commit | `Preparing`, no order | `PaymentIntentId="pi_example65"` | Make the local order and holds ready. Recovery can now retrieve this exact intent. |
| Readiness commit | `Ready`, `OrderId=123` | Attempt claim cleared. Two units held. Order `Pending`. | Authorize confirmation and wait for evidence of payment. |
| Success receipt commit | Can still be `Ready`, order 123 | Inbox `evt_example65` is `Pending`. `VerifiedAt` is null. | The worker can now check the receipt. See [section 8.1](#section-8-1). |
| Financial apply commit | `PaymentVerified`, order 123 | `VerifiedEventId="evt_example65"`, order `PaymentReceived`, one blocked handoff, inbox still `Processing` | Acknowledge the inbox row. The two units are still reserved. |
| Worker acknowledgement | `PaymentVerified`, order 123 | Inbox `Completed`, `CompletedAt` set, inbox lease cleared | The handoff remains `BlockedAwaitingA5`. |

## 6. The checks that make retries safe

Suppose you open SQL Server and see three things at once: order `123` is `PaymentReceived`, its fulfillment handoff is `BlockedAwaitingA5`, and the Stripe receipt is still `Processing`.

That is a valid state. A worker may have committed the financial result and stopped just before it acknowledged the receipt. The next worker has to finish processing the message **without recording the 65 EUR a second time**. This chapter explains how it knows what to do.

<a id="section-6-1"></a>

### 6.1 Idempotency depends on what is being repeated

Follow the same purchase through three different retries. A browser retry carries `RequestKey` back to LiliShop. An uncertain create carries the persisted `ProviderKey` back to Stripe. A repeated webhook carries `EventId` back to the inbox. Each receiver uses the identity for **its** operation. Reusing an event ID to identify a purchase would miss two distinct success events about the same underlying payment.

| Repeat | What protects the 65 EUR purchase |
|---|---|
| Same start from the same owner | SQL enforces uniqueness of `(OwnerId,RequestKey)`. The same normalized input reuses the saved purchase. Different input under that key gets 409. A new key or another owner can represent a genuinely separate purchase. |
| Same create, uncertain Stripe reply | The original expected amount, currency, account, mode, metadata and key survive in SQL. Retry the same create inside the safe window. Once the real ID is known, retrieve it. |
| Two workers prepare the same checkout | One attempt per checkout, a short lease and two checks before publishing prevent two workers from creating independent local readiness results. |
| Same signed event delivered twice | `(ProviderAccount,EventId)` is unique. An identical raw hash needs no new row. A conflicting payload keeps the first evidence and enters review. |
| Two different success events report the same money | The verified attempt, matching successful facts hash and unique handoff together show that the shop already applied this payment. The second message can finish without a second financial effect. |

Look at the last row. Stripe can send two genuinely different messages about one payment. Both deserve an inbox row. LiliShop can acknowledge both and still record the 65 EUR only once.

Where does the create key come from? Take the attempt GUID and form `checkout-v1:<attempt-guid>:create`. The result lives in `CheckoutPaymentAttempts.ProviderKey`. The Stripe adapter passes that value as `RequestOptions.IdempotencyKey`. Looking for a SQL column called `IdempotencyKey` would send you to the wrong place.

#### Why the code keeps two checkout hashes

`RequestHash` answers, “Is the caller asking for the same purchase input?” `PurchaseHash = Hash(PurchaseJson)` answers, “Is this the exact purchase the server priced?” The first protects retries. The second travels in Stripe metadata and gets recomputed when the service checks the order. The attempt also stores expected money and provider identity in typed columns. A client cannot supply trusted prices or a paid flag. The basket ID helps find the corresponding basket, but a Redis basket or a provider ID in that basket cannot establish ownership or payment.

`CheckoutProtocol.Json<T>` uses default `System.Text.Json` serialization. Internal evidence uses the records' PascalCase names. HTTP JSON uses camelCase. `Hash` computes SHA-256 over UTF-8 bytes and returns uppercase hexadecimal. `Parse<T>` reads the saved JSON and rejects a null result. This checks exact serialized text. It makes no claim that all equivalent JSON representations produce the same hash.

Hashes help detect changes. They cannot authenticate a Stripe event or hide the buyer's address. Someone with access to both a value and its hash could change both. The signature, restricted writes, database keys and checks against the order and holds each do a different job. `PurchaseJson` contains readable address data.

#### Why 65 EUR becomes 6500

The currency rule in this version accepts EUR, USD and GBP with two decimal places. It uses the order's existing money validator, limits the total to `999999.99`, and sets minimums of 50 minor units for EUR/USD and 30 for GBP. Unsupported currency gives 422 `currency_not_supported`. Unsupported precision, range or minimum gives `amount_not_supported`. The database separately checks positive bounded minor units.

```csharp
    public static long Minor(decimal total, string currency)
    {
        var minimum = currency switch { "eur" or "usd" => 50L, "gbp" => 30L, _ => throw new CheckoutProblem(422,"currency_not_supported") };
        if (!Order.IsValidMoney(total) || total > 999999.99m || total * 100 < minimum)
            throw new CheckoutProblem(422,"amount_not_supported");
        return checked((long)(total * 100));
    }
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs`, line 46](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs#L46).

A version-1 buyer must be authenticated and have a confirmed email. Products must resolve to active, stock-tracked variants. Payment uses automatic card capture. LiliShop implements no guest checkout, exchange-rate conversion, manual capture or general handling of zero- and three-decimal currencies in this flow. Stripe's currency rules cover more cases. [Stripe currency units](https://docs.stripe.com/currencies)

<a id="short-transactions-use-a-common-sql-lock"></a>

<a id="section-6-2"></a>

### 6.2 The SQL lock ends before the lease does

Imagine two application instances, **worker A** and **worker B**, both trying to prepare order `123`. While A is writing to SQL, the database can make B wait. But A also has to call Stripe, and LiliShop closes the SQL transaction before making that call. How does B know someone is still working?

**While changing SQL**, `BeginAsync` clears the scoped EF context's tracked objects, requires SQL Server, begins a transaction and loads control row 1 with `UPDLOCK,HOLDLOCK`. An update lock coordinates writers. `HOLDLOCK` gives this table reference serializable semantics through transaction completion. A competing protocol transaction must wait to take that lock. The method disposes the transaction if acquiring the row fails.

```csharp
    internal async Task<(IDbContextTransaction Transaction,CheckoutControl Control)> BeginAsync(CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        if(!db.Database.IsSqlServer()) throw new CheckoutProblem(503,"sql_server_required");
        var tx=await db.Database.BeginTransactionAsync(ct);
        try { return (tx,await db.CheckoutControls.FromSqlRaw("SELECT * FROM CheckoutControls WITH (UPDLOCK,HOLDLOCK) WHERE Id = 1").SingleAsync(ct)); }
        catch { await tx.DisposeAsync(); throw; }
    }
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs`, line 22](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L22).

`LockedSessionAsync` can then lock a specific session by its GUID using parameterized SQL, or throw 404. Control first, session second is the lock order for these transitions. Clearing tracking avoids stale entities from the previous transaction. These services need their scoped context for protocol work. Clearing it could also discard unrelated unsaved edits if another caller tried to share it.

The singleton makes conflicting protocol changes wait across different application instances. It also makes unrelated checkouts that follow this protocol compete for row 1. The first quote runs under this lock too. The tests establish ordering under controlled races. They do not measure production capacity. Direct SQL and unrelated legacy writers do not acquire this lock just because it exists. [SQL Server table hints](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)

<a id="leases-and-fencing-protect-work-outside-sql"></a>

**While waiting for Stripe**, A relies on a **lease**. Think of a temporary parking permit with a unique number and an expiry time. SQL stores the number in `LeaseToken` and the time in `LeaseUntil`. Committing the claim releases the SQL lock. Those two values remain on the attempt. There is no open checkout transaction during the network call.

**Next, A saves a temporary claim.** Here are the actual lines that acquire and check the preparation lease. They come from different transactions in `PrepareAsync`.

```csharp
            token=Guid.NewGuid(); attempt.LeaseToken=token; attempt.LeaseUntil=Now.AddMinutes(2);
```

```csharp
            if(a.LeaseToken != token || a.LeaseUntil <= Now) return View(s,a); // stale worker cannot publish readiness
```

Suppose A gets a two-minute lease and takes three minutes to return from Stripe. At that point B can take a new token, use the same provider operation and finish preparation. When A returns, its permit number no longer matches. Even if nobody has replaced A's token yet, an expired deadline still prevents publication. In both cases A returns the current view.

Even a valid Stripe reply in A’s hands cannot give A permission to write after its lease expires.

**Why check twice?** Saving the provider ID and saving readiness are separate commits. A may still own the first write and lose permission before the second. `PrepareAsync` checks the token **and** the deadline once before associating the real `pi_` ID and again before touching reservations and the order. The inbox uses the same idea on its own row, before financial application and again before worker acknowledgement. These are separate leases. [Checkout preparation][b-service] · [Inbox worker][b-inbox]

| How ownership ends | What actually happens to the fields |
|---|---|
| Normal preparation | The association commit keeps the claim. The readiness transaction clears both fields and commits them with the order and holds. A still-current worker also clears them on a handled provider mismatch or when the readiness gate stops further work. |
| Handled provider exception or stock failure | In a new transaction, the matching token can clear its lease and record the reason. The stock-failure cleanup runs after the stock transaction has rolled back. |
| Local cancellation | Owner cancellation clears the preparation claim on an unverified session. It makes no remote Stripe cancellation call. |
| Crash, request cancellation, unexpected SQL failure or very slow worker | The stored values can remain. Passing `LeaseUntil` makes the claim eligible for replacement. No timer needs to erase it first. No automatic renewal extends it. |
| Normal inbox acknowledgement | A worker that still owns a live `Processing` row records its classification and `CompletedAt` and clears both inbox lease fields. A stale acknowledgement changes nothing. |

| Policy | Source expression and role | Limit |
| --- | --- | --- |
| Checkout lifetime | New `CheckoutSession.ExpiresAt = Now.AddMinutes(20)` in `StartAsync` | Local readiness/confirmation and first financial verification must occur before this expiry. It does not expire a Stripe object remotely. |
| Preparation and inbox leases | `Now.AddMinutes(2)` in `PrepareAsync` and `ClaimAsync` | Work may be reclaimed; no automatic lease renewal is implemented. A very slow legitimate worker can lose permission. |
| Unknown-create window | First call saves `FirstCreateAt=Now`, `CreateDeadline=Now.AddHours(23)` | The application stops unknown create replay at the deadline. A known provider ID is retrieved, not recreated. |

These durations are literal expressions in the methods. The **20 minutes** limit local purchase readiness, confirmation and first verification. The **two minutes** allow another worker to take over. The **23 hours** limit retries of an unknown Stripe creation after the first create boundary. None expires a remote PaymentIntent or extends a customer's stock hold. Stripe API v1 can prune an idempotency key once it is at least 24 hours old. Reusing unchanged parameters within the shorter local window avoids relying on indefinite retention. It cannot resolve every network error. [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)

<a id="what-is-retained-and-how-repeated-receipts-behave"></a>

<a id="section-6-3"></a>

### 6.3 The durable inbox makes HTTP 200 a promise LiliShop can keep

Imagine sending 200 first. Stripe has a reason to consider the message accepted. If the process stops one instruction before the SQL insert, the next worker finds nothing to process. LiliShop commits the receipt first, then sends an empty HTTP 200. The order can still be `Pending` at that instant. Once the commit succeeds, even a crash before the HTTP response is safe for the stored evidence. Stripe can repeat its delivery. No separate job enqueue has to survive that instant.

`ReceiveAsync` checks the signed event before attempting to interpret payment facts. The inbox service calls the Stripe.net signature utility on the original text. The SDK call allows an API-version mismatch through signature verification so the shop can retain the mismatch for review. For a direct-account event with no `receipt.Account`, use the configured expected account. Check the event mode as well. If the explicit account or mode disagrees, record `provider_context_mismatch`. If the signed API version differs from `StripeConfiguration.ApiVersion`, record `unsupported_api_version`.

| Under the control-row lock | What SQL keeps or changes |
|---|---|
| New event, ordinary context | Save `Pending`, the identity and the selected facts. For a PaymentIntent the facts include ID, status, requested and received amounts, currency, account, mode and the four metadata values. Another object type yields the JSON text `null`. |
| New event, wrong account/mode or unsupported API version | Save `Review` with its reason and pause starts. Add an audit row in the same commit. A signed message can deserve a 200 receipt and still need human review. |
| Same account/event ID and same raw-text hash | Keep the existing row. An exact redelivery also leaves a completed or reviewed receipt alone. |
| Same account/event ID and different raw-text hash | Keep the original payload hash and facts. Set the existing row to `Review` with `event_identity_payload_conflict` and pause. Even a whitespace change affects the raw-text hash. |
| Database cannot commit | No 200. For unexpected non-aborted failures the endpoint returns 503 `webhook_not_persisted` so Stripe can retry. An intentional `CheckoutProblem` becomes Problem Details with its status and code as the title. |

The retained envelope contains event ID, event type, API version, mode and receive time. `PayloadHash` is the hash of the raw signed text. `FactsJson` contains the selected facts. There is no raw body, client secret, billing record, card detail or customer object in the inbox. `DeliveryAttempts` counts local worker claims. It cannot tell you how many times Stripe made an HTTP call. [Webhook implementation][b-inbox] · [Stripe webhook guidance](https://docs.stripe.com/webhooks)

<a id="the-worker-verifies-money-before-recording-it"></a>

### 6.4 What must match before order 123 becomes paid?

First the worker claims just one row. The oldest eligible receipt wins under the SQL lock. A previous worker's `Processing` row is eligible again when its lease has expired.

```csharp
        var (tx,_)=await checkout.BeginAsync(ct); await using(tx)
        {
            var row=await db.PaymentInbox.Where(x=>x.State=="Pending" || x.State=="Processing" && x.LeaseUntil<=Now)
                .OrderBy(x=>x.Id).FirstOrDefaultAsync(ct);
            if(row is null) return null;
            var token=Guid.NewGuid(); row.State="Processing"; row.LeaseToken=token; row.LeaseUntil=Now.AddMinutes(2); row.DeliveryAttempts++;
            await db.SaveChangesAsync(ct); await tx.CommitAsync(ct); return (row.Id,token);
        }
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs`, line 53](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs#L53).

`ApplyAsync(id,token)` does nothing unless the row is still `Processing` and the supplied token and deadline are valid. It recognizes `payment_intent.succeeded` and `payment_intent.payment_failed` as financial event types. For a local attempt, it uses `Matches` to compare the provider's report to the saved agreement.

```csharp
    internal static bool Matches(CheckoutSession s,CheckoutPaymentAttempt a,ProviderFacts f,bool captured) =>
        (a.PaymentIntentId is null || a.PaymentIntentId==f.PaymentIntentId) && f.Amount==a.AmountMinor
        && f.Currency==a.Currency && f.Account==a.ProviderAccount && f.LiveMode==a.LiveMode
        && f.CheckoutId==s.Id.ToString() && f.AttemptId==a.Id.ToString() && f.Version=="1" && f.PurchaseHash==s.PurchaseHash
        && (!captured || f.Status=="succeeded" && f.AmountReceived==a.AmountMinor);
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs`, line 228](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L228).

Read that predicate in two passes.

1. **Identify the payment.** Compare expected amount, currency, account, live/test mode, local checkout and attempt GUIDs, `flow_version="1"` and purchase hash. Match the real `PaymentIntentId` wherever one is already saved. During initial association the local ID can be null and the returned ID must start with `pi_`. Application of a receipt requires a saved provider ID and also checks the inbox's account and mode against the attempt.
2. **Verify the capture.** For a success, the provider status must be `succeeded`. `Amount` must be 6500 **and** `AmountReceived` must be 6500. An intent requesting 6500 cents could have received less. Checking just the requested amount cannot establish payment. Confirmation and preparation use `captured=false` because they authorize steps before this proof exists.

For the **first** successful verification, `BoundAsync` also has to find the whole local agreement intact.

| Evidence read from SQL | Exact question |
|---|---|
| Session and purchase | Is `FlowVersion` 1? Does recomputing the hash of `PurchaseJson` give `PurchaseHash`? Do the real order and intent IDs exist? Is the parsed purchase version 1? |
| Order and buyer | Is the saved order `Pending` and version 1, with this attempt, this intent, the same delivery ID and the same buyer email? |
| Money | Is the order money snapshot complete? Do subtotal, shipping, total and currency match? Does the saved total convert to exactly the attempt's `AmountMinor` and `Currency`? |
| Address and lines | Does the serialized shipping address match? Is the number of items the same? For each variant, compare product ID, name, image, variant ID, quantity, unit price, SKU, description and attributes. |
| Backing stock | For each variant, does the reserved counter cover its saved quantity? Does `QuantityOnHand` cover all `QuantityReserved` units on that inventory row? |
| Holds | Are there exactly as many attempt-bound holds as saved lines? Does each variant have an `Active` hold for exactly its quantity and provider ID, with the exact checkout expiry still in the future? |

These checks use the saved delivery identity and product facts. A changed tariff, label or shelf price does not rewrite the agreement. They establish the local bindings the protocol uses. They do not audit the entire warehouse ledger. The session must still be `Ready`, with time remaining at verification. A success that reaches processing too late can need review even though money actually moved.

| What the worker finds | Durable decision |
|---|---|
| Other event type | Record `ignored_event_type`. Acknowledgement will classify it as `Ignored`. |
| Financial type with missing payment facts | Record `missing_payment_facts` and pause starts. |
| Attempt metadata cannot identify a local attempt | Record `unmatched_or_legacy_payment` for review. This branch neither adopts an old order nor pauses all starts. |
| Found attempt, wrong financial facts, identity or context | Record `financial_facts_mismatch` and call `Review`/`Pause`. Preserve any already-verified state. |
| Matching failure before verification | Record the decline observation through completion of this receipt. Leave the order and holds alone. There is no `PaymentFailed` transition here. The customer may retry the same valid attempt. |
| Matching late failure after verification | Preserve the paid order and reserved units. Event delivery order does not determine financial order. |
| Another success on a verified attempt | Require the same curated facts hash and an existing handoff for that attempt/order. Event ID is outside `ProviderFacts`, so different event IDs can report the same result. A mismatch or missing handoff records `verified_evidence_conflict` and pauses while keeping the paid state. |
| First success, but cancelled, expired, wrong state, incomplete purchase or lost holds | Record `purchase_or_reservation_not_ready` and call `Review`/`Pause`. Keep the provider evidence for reconciliation. |
| Order unexpectedly no longer pending at the final write | Record `unexpected_order_state` and review. The earlier binding check normally catches this while the protocol lock is held. |
| First success, all checks pass | Record the financial evidence, session, order and handoff together. |

Try this with order `123`. If both amounts are 6500 and the currency is `eur`, but one of the two units no longer has an active hold, the money can be real while the purchase fails the local binding check. The worker keeps the evidence and sends the case to review. It cannot safely promise those two units to the customer.

**Reconciliation** means comparing what Stripe reports with local evidence and deciding what to do about differences. A captured 65 EUR payment after the holds have expired needs a decision. A human may have to resolve it. This code issues no automatic refund and cannot discover arbitrary remote Stripe objects missing from SQL.

Here are the financial writes. They sit inside one `SaveChangesAsync` and SQL commit.

```csharp
                            a.VerifiedAt=Now; a.VerifiedEventId=inbox.EventId; a.VerifiedFactsHash=factsHash;
                            s.State="PaymentVerified"; s.ReviewReason=null; order.Status=OrderStatus.PaymentReceived;
                            db.FulfillmentHandoffs.Add(new FulfillmentHandoff {Id=Guid.NewGuid(),AttemptId=a.Id,OrderId=order.Id,CreatedAt=Now});
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs`, line 101](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs#L101).

<a id="acknowledgement-can-safely-occur-after-the-financial-commit"></a>

A separate transaction acknowledges the work. A null reason yields `Completed`, `ignored_event_type` yields `Ignored`, and another reason yields `Review`. All three classifications can have a `CompletedAt`. `ProcessOneAsync` returns false only when it had no claim.

```csharp
        var (tx,_)=await checkout.BeginAsync(ct); await using(tx)
        {
            var row=await db.PaymentInbox.SingleAsync(x=>x.Id==id,ct);
            if(row.State!="Processing" || row.LeaseToken!=token || row.LeaseUntil<=Now) return;
            row.State=row.Reason is null ? "Completed" : row.Reason=="ignored_event_type" ? "Ignored" : "Review";
            row.CompletedAt=Now; row.LeaseToken=null; row.LeaseUntil=null; await db.SaveChangesAsync(ct); await tx.CommitAsync(ct);
        }
```

[backend `Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs`, line 114](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs#L114).

<a id="recovery-replays-work-without-inventing-a-new-purchase"></a>

<a id="section-6-5"></a>

### 6.5 How recovery chooses the next action

| Last completed boundary | What survives | How the same purchase continues |
|---|---|---|
| Browser saved the key, no start reply | Original key and input in local storage. SQL may or may not have received the request. | Explicit resume can replay that key/input. If SQL already has the agreement, it reuses it. |
| Start committed, before the create | Session and attempt, expected amount, currency, key and purchase. No remote success can be inferred. | Resume or maintenance prepares the existing attempt after checking state and lease. |
| Claim committed, Stripe reply uncertain, or real ID could not be saved | First-create boundary and stable key in SQL. `PaymentIntentId` can still be null even if the remote object exists. | Recover the unknown ID within the 23-hour window using the same parameters/key. An active lease may first have to expire. Out of window, direct preparation records review. |
| Stripe ID committed, readiness failed | Known real ID and original quote. Failed local stock/order writes rolled back. | A retry can retrieve the known object. A local stock failure already classified for review stays in review. |
| Order and holds committed, browser disappears | Pending order, complete reservations and a `Ready` session. | The owner reads status or explicitly resumes. Confirmation checks the current state before releasing a secret. Reload alone never charges. |
| Secret issued, checkout then cancelled, expired or paused | Local status and any released holds, plus the fact that the browser may still possess usable provider authorization. | Continue accepting signed events. A first capture that no longer binds safely enters review. |
| Receipt committed, no job enqueued or HTTP reply lost | A durable inbox row. | The scheduled poll finds `Pending`. A repeat from Stripe uses the same stored event identity. |
| Worker claimed, then stopped before apply committed | A `Processing` row and deadline, with no committed financial write from that failed transaction. | Reclaim once the lease expires. |
| Financial apply committed, worker stopped before acknowledgement | Verified attempt, paid order and exactly one blocked handoff. Receipt may still say `Processing`. | Reclaim, check the existing facts and handoff, then acknowledge. The old token cannot acknowledge for the new worker. |
| Receipt acknowledged | Final inbox classification and local completion time. | Identical delivery leaves the stored evidence intact. Review needs an operator decision. |

Once the claim transaction ends, SQL releases its lock. Recovery reads the token and deadline still stored on the row. A live lease tells it to wait. After expiry it can take a new claim and continue from the last commit.

**What the scheduled job actually does.** `CheckoutMaintenance.RunAsync` uses `ShopDbContext`, the checkout and inbox services and an injected `TimeProvider`. Each run has three bounded passes.

1. Process up to **100** inbox claims, one receipt at a time. Claim, apply and acknowledge keep their own transactions.
2. Select up to **100** expired, unverified sessions that still have active attempt-linked holds. Call `ExpireAsync` on each.
3. Select up to **50** unverified attempts with no live preparation lease, ordered by first-create time. A session qualifies if it is `Preparing`, or if the provider ID is unknown, `FirstCreateAt` exists and `CreateDeadline` is in the future. Call `PrepareAsync(0,id,recovery:true)`.

Recovery skips browser admission/owner checks to continue accepted work while starts are paused. `recovery` is an internal argument. HTTP clients cannot set it. Recovery still uses the saved money, account, mode and provider key, the lease checks, and the adapter's own test/account restrictions. An unknown ID on a non-preparing row outside its deadline fails the second selection condition. The job does not automatically turn `ReviewRequired` into `Ready` or replay an inbox row classified `Review` or `Ignored`.

**Releasing stock.** `ExpireAsync` locks the session and reads its attempt. When the checkout has expired and `VerifiedAt` is null, `ReleaseAsync` visits active holds in variant order. It decrements `QuantityReserved` only when the counter covers the hold, sets the hold to `Released` and writes a negative `ReleaseReservation` ledger entry. A failed decrement gives 409 `reservation_counter_mismatch` and rolls the transaction back. A second release sees no active hold to release twice. The code uses `Released` here, not the legacy reservation status `Expired`.

Expiry changes a session to `Expired` only from `Preparing` or `Ready`. It can release unverified holds in other states while leaving their state intact. `CancelAsync` checks the owner and can run during a pause. For an unverified session it releases holds, records `Cancelled` and clears the preparation claim. Both paths preserve verified money and reserved units even beyond the original 20 minutes. Neither calls Stripe to cancel or refund, nor changes the pending order to a cancelled order status.

**Scheduling and limits.** `Program.cs` configures Hangfire on SQL Server using `DefaultConnection`, calls `AddHangfireServer` and registers `durable-checkout-recovery` with `service => service.RunAsync()` and cron `* * * * *` (every minute). Receipt intake never enqueues an immediate job. Hangfire's existing queue poll interval is 15 seconds. That interval says nothing about checkout lease length or a guaranteed completion time.

`RunAsync` has no per-row catch. An unexpected exception can end the invocation and leave a lease to expire. There is no inbox-specific exponential backoff, maximum retry count, dead-letter queue for repeatedly failing rows, or automatic lease renewal. An early failing row can delay others after reclaim. Operators need the backlog age and errors, not just a count of scheduled runs. [Recovery job][b-maintenance] · [Hangfire registration][b-program]

<a id="the-handoff-is-a-contract-with-no-consumer-yet"></a>

<a id="section-6-6"></a>

### 6.6 Why the handoff stays blocked

For order `123`, a row of kind `FulfillVerifiedPaymentV1` and state `BlockedAwaitingA5` says the money matched and the next part of the system owes work. The worker writes the handoff inside the same transaction that sets `VerifiedAt`, `VerifiedEventId` and `VerifiedFactsHash`, marks the session `PaymentVerified` and records `PaymentReceived` on the order. The two units remain reserved. There is no `Deduct` ledger entry, invoice, email or dispatch on this path. Its own GUID, creation time, attempt link and order link are immutable through the guarded save paths. It has no completion time, claim fields or processing methods.

Imagine a future fulfillment worker deducts the two units and then fails while creating the invoice. After restart it needs to find that deduction and retry the invoice. Running the whole operation again without checking could remove another two units from stock.

A safe consumer needs to claim and reclaim work, deduct each line at most once in effect, recover after a partial deduction, retry invoices and email, and leave an operator a way to resolve exceptions. Until that exists, opening sales would accumulate paid orders whose units remain held.

The older services have explicit boundaries here. `InventoryService.DeductForOrderAsync` refuses version 1. Legacy lookups, release, expiry and active-quantity calculations use null attempt links. `InvoiceService.CreateInvoiceForOrderAsync` may return an invoice that already exists, then rejects new issuance for version 1. Its missing-invoice sweep selects only version 0. Existing invoice reads and PDFs remain available. Neither legacy sweep consumes a blocked handoff. [Inventory service][b-inventory] · [Invoice service][b-invoice]

**The worker can safely finish the `Processing` receipt because the 65 EUR payment and its handoff already committed. Finishing that receipt leaves the two units reserved and the handoff blocked.**

<a id="section-7"></a>

## 7. Why ordinary checkout stays closed

Suppose a customer asks, “I paid 65 EUR for order 123. Have you shipped my two items?” In the version described by article 0068, support can answer the payment question from SQL. To answer the shipping question, they would need evidence the system does not yet produce.

| What support can see | What it tells them |
|---|---|
| `Orders.Status = PaymentReceived` | LiliShop matched Stripe’s report of 6500 cents received to this order, its saved price and its active stock holds. |
| Two units still reserved | The shop set those units aside. Financial verification left the on-hand quantity unchanged. |
| One handoff in `BlockedAwaitingA5` | The shop recorded what fulfillment owes this customer. No worker in this version picks up that instruction. |

**Why a worker matters.** Imagine the next version deducts the two units and then stops before creating the invoice. When it restarts, it must recognize that the deduction already happened, retry the invoice and handle the email. Otherwise one paid order could remove four units from stock. Saving the handoff gives that future worker a place to start.

**Why the test switch matters.** Setting `NewFlowEnabled=true` and `StartsPaused=false` opens only the SQL gate. The application also requires explicit permission for isolated confirmation, test mode, an isolated database and the expected Stripe account. During a pause, a customer who has already paid can still have their signed receipt stored and their payment verified.

**What has to happen before release?** The team needs a fulfillment worker that can recover partial work, a real Stripe sandbox exercise covering confirmation, bank authentication, declines and delayed or repeated webhooks, a transition plan for old clients and unresolved payments, and a capacity test for the shared SQL lock. Article 0068 records the implementation before those release checks were complete. Later testing belongs to the companion article.

[Later testing and hardening](https://github.com/jahanalem/LinkedIn2GitHub/blob/main/0070_Testing_and_Hardening_Checkout_and_Order_Recovery_in_LiliShop.md)

### Implementation and test scope

**Implemented.** LiliShop can accept a purchase for an authenticated, email-confirmed buyer, price it on the server, save its identity and money, and prepare one Stripe attempt. It can reserve all lines, authorize browser confirmation, store signed receipts, verify captured money against the order and holds, and save one blocked handoff. The local protocol can recover accepted work after the interruptions described above. Angular can restore a saved checkout, read its status, and clean up the matching basket after server verification.

**Still missing at this source version.** There is no safe fulfillment consumer, automated refund, remote orphan scan, operator replay or completed review dashboard. The implementation run did not exercise real Stripe sandbox create/retrieve, card confirmation, declines, SCA or webhook delivery. A provider adapter exists. A compiled adapter and a test double do not establish how the real account and API version behave. Production capacity was also unmeasured.

<a id="controls-authorization-and-retired-behavior"></a>

### Who can open or pause the flow?

`CheckoutController` requires authentication and uses `ResponseCache(NoStore=true,Location=None)`. The ordinary actions read a positive numeric owner from the identity claim. An unusable claim gives 401 `authentication_required`. Looking up another customer's checkout yields the same 404 as an absent checkout. A new purchase requires a confirmed, nonblank email on the database user. An exact replay reuses its saved buyer and quote.

`Admit` first checks the SQL flags. Disabled flow or paused starts gives 503 `checkout_paused`. Even if the flags allow work, **all four** conditions below must hold. Otherwise the result is 503 `fulfillment_release_not_ready`.

| Gate | Required value for isolated confirmation |
|---|---|
| Allow the test explicitly | `CheckoutPayment:AllowIsolatedTestConfirmation=true` |
| Keep the provider in test mode | `CheckoutPayment:LiveMode=false` |
| Use an isolated database | Database name starts exactly with `LiliShop_A4_` |
| Name a direct provider account | `CheckoutPayment:ExpectedAccountId` starts with `acct_` |

The adapter independently needs an `sk_test_` key and verifies the actual account ID. Start, browser resume and **both** confirmation checks apply admission. Status, local cancellation, webhook intake, expiry, verification and internal recovery remain available during a pause. A switch in SQL cannot enable live sales or take back an already-issued secret.

Only a `SuperAdmin` can read or change the controls or read the audit. `UpdateControlAsync` validates a nonblank reason (at most 250 trimmed characters) and compares the submitted `Revision` under the control lock. On a match it writes both flags, the numeric actor as text, change time and the next revision, then inserts the matching audit. A stale revision yields 409 `control_revision_conflict`. SQL does not generate this revision as a `rowversion`. It is an application check under lock.

The verifier uses `Pause` to set `StartsPaused=true`, increment the revision and record `payment-verifier`, the time and an audit row. `Review` saves a session reason and calls `Pause`. It sets `ReviewRequired` only if the checkout has not already reached `PaymentVerified`. A create-window expiry or an ordinary reservation failure can go to local review without pausing all starts. An unmatched legacy event can go to inbox review without a global pause.

The audit endpoint counts what is in local SQL now. It cannot search Stripe for an unlinked payment. Its separate reads do not share one database snapshot. `uncertainPreparations` counts current `provider_outcome_uncertain` reasons, not historical outages. `blockedHandoffs` counts every handoff because all handoffs are blocked in this version. Find every counter, sample size and response field in the [API reference](#api-reference). There is no Angular controls screen.

<a id="old-routes-no-longer-start-purchases"></a>

### What became of the old routes?

Authenticated `POST /api/orders` and `POST /api/payments/{basketId}` return 409 `legacy_checkout_retired`. Neither calls its former creation service, even when the new flow is disabled. Clients that first created an intent from a basket and then posted an order must change. Existing order, delivery and invoice reads still work.

`PaymentService.UpdateOrderPaymentSucceededAsync` and `UpdateOrderPaymentFailedAsync` return a failed `OperationResult<Order>` with `InvalidData`. They cannot use a provider ID alone to change an order, deduct stock or create an invoice. `HandleStripeWebhookAsync` also fails closed and directs callers to the durable inbox. The change removed the old private status mutator and the diagnostic amount check that used to run after the status write. The constructor still accepts HTTP-context/invoice dependencies for compatibility but no longer stores them or the old webhook secret.

The internal legacy `CreateOrUpdatePaymentIntentAsync` and its separate settings, price and reservation helpers still exist. The retired start routes cannot reach them. `BasketController.GetBasketById` nulls `ClientSecret` and `PaymentIntentId` before returning a basket. `UpdateBasket` nulls both after mapping and before storage. This change strips payment authority from public basket operations. It introduces no authenticated basket ownership, bulk scrub of old Redis entries or change to basket deletion. [Old orders route][b-orders] · [Payments routes][b-payments] · [Legacy payment service][b-legacy-payment] · [Basket controller][b-basket]

### Which writes does the application protect?

`ShopDbContext.SaveChanges` and the cancellation-token `SaveChangesAsync` override call `ValidateCheckoutSnapshots` before the existing order validation and timestamp work. These are **tracked-write guards**: they inspect changes EF has tracked before those save methods write them. Request, purchase, financial expectation and receipt evidence resist replacement or deletion. A provider ID, creation window or verification evidence that has been set cannot be cleared or overwritten on these paths. Audit and handoff rows reject later edits and deletion. The order guard also protects `PaymentFlowVersion` and `CheckoutAttemptId`.

These rules are enforced in the application. Neither direct SQL, bulk updates nor every base EF overload passes through them. SQL enforces its own keys, lengths, foreign keys and three new checks. `BoundAsync` tests the agreement again before financial use. The [write-guard reference](#exact-tracked-write-immutability-sets) lists the exact field sets.

### Before release

The source calls for four pieces of work. Fulfillment must handle and recover partial work. A deliberate Stripe sandbox exercise must cover account and API version, create, retrieve, card confirmation, SCA, declines, delayed and duplicate signed deliveries. Operators need a reviewed transition for old clients, writers and unresolved legacy payments. The system also needs measured capacity, including contention on the single control row. No combination of configuration switches supplies this evidence.

Operations needs an owner for captured money that cannot bind to an order, failed receipt commits, repeated worker exceptions and lease reclaims. Watch the oldest pending receipt and oldest blocked handoff. A small percentage of failures tells you little about a single unexplained duplicate or wrong-currency payment. During rollback, close starts, preserve the expanded schema and all evidence, and keep compatible receipt intake, recovery and review running. An old binary with the retired payment authority could undo the point of the change. [Recorded test evidence](#what-the-recorded-full-run-established) · [Local operation and migration](#local-use-and-the-current-operational-boundary)

## 8. Common misunderstandings

A customer buys two units at 30 EUR each and pays 5 EUR for shipping. They call about order `123`. You open the logs and see that Stripe sent `payment_intent.succeeded` and your webhook endpoint returned HTTP 200. **What can you tell the customer?**

<a id="section-8-1"></a>

### 8.1 What does HTTP 200 tell you?

“We received Stripe’s message.” After checking the signature, LiliShop commits the receipt to `PaymentInbox` before it sends 200. If Stripe sends an identical copy, the existing receipt is enough. A signed event saved for review can also receive 200.

To answer “Did you record my payment?”, follow the receipt to the payment attempt and order. To answer “Did you ship my items?”, you need fulfillment evidence. Here is what you could see at three different points for the same successful payment.

| When you look | What you see in SQL | What you can tell the customer |
|---|---|---|
| Just after the receipt commits | The receipt is `Pending`. Order `123` can still be `Pending`. | “We received the payment notification. We still need to check it against your order.” |
| After the worker verifies the money | The attempt has `VerifiedAt`. The session is `PaymentVerified`, the order is `PaymentReceived`, and the handoff is `BlockedAwaitingA5`. The receipt can still be `Processing`. | “We verified your 65 EUR payment. Your two items are still reserved.” |
| After the worker acknowledges this success receipt | The receipt is `Completed` and has a `CompletedAt` time. The same handoff is still blocked. | “Your payment is recorded. We have no dispatch confirmation.” |

The middle row explains an apparent contradiction. The worker saves the financial result in one transaction and acknowledges the receipt in another. If it stops between them, the next worker checks the saved payment facts and handoff before acknowledging the receipt. It can finish the job without recording another 65 EUR.

### 8.2 Which clues are easy to misread in the code?

| What you see | How to read it |
|---|---|
| `RequestOptions.IdempotencyKey` in the Stripe call | For the stored value and its name at each step, see [section 5.6](#section-5-6) and [section 6.1](#section-6-1). |
| `LeaseToken` and `LeaseUntil` on an attempt | For the claim that survives commit and the two checks before a worker can publish, see [section 6.2](#section-6-2). |
| A null `PaymentIntentId` | LiliShop has no saved Stripe ID yet. Stripe might already have created the payment object and its reply might have been lost. The saved create key lets LiliShop retry the same operation within its 23-hour window. |
| A client secret or a successful browser callback | For what the browser may do and how it learns the payment status, see [section 5.8](#section-5-8). |
| A `Completed` inbox row | Read the event type. A worker can finish processing a matching card decline too. That receipt can be `Completed` while the order remains `Pending`. |
| `PaymentVerified` on the session | For the handoff and the work still owed to this customer, see [section 6.6](#section-6-6) and [section 7](#section-7). |
| The old checkout URLs still appear in a controller | Authenticated calls to `POST /api/orders` and `POST /api/payments/{basketId}` return HTTP 409 with `legacy_checkout_retired`, even during a pause. The old completion methods also reject attempts to mark an order paid using only a provider ID. |

> **Ambiguity in source:** The article calls `FirstCreateAt` the first create-call boundary. The code writes it in the claim transaction **before** calling Stripe. If the process stops immediately after commit, the timestamp exists even though no request reached Stripe. Use it to find the start of the retry window. [Read the preparation code](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs)

<a id="appendix-a-glossary"></a>

## 9. Glossary

Suppose you are tracing order `123` in the debugger. You see `RequestKey`, `ProviderKey`, `PaymentIntentId` and `EventId`. All four belong to the same 65 EUR purchase. Which one should you look up? That depends on whether you are tracing the customer’s click, LiliShop’s request to Stripe, the payment itself or a message about it.

### 9.1 Which ID follows which operation?

| Term | What it means in this checkout |
|---|---|
| **Request key** · `RequestKey` | Angular saves this key before sending the first request. If the reply is lost, it sends the same key again. LiliShop uses the owner and key to find the original checkout, then checks that the purchase input still matches. |
| **Checkout session and payment attempt** | The session tracks the customer’s purchase. Its attempt records the money LiliShop expects, the Stripe account and the payment evidence. Each has its own GUID, a globally unique identifier. The order has its own ID too. |
| **Idempotency** | Repeating one identified operation has the same business effect as doing it once. Retrying the start should reuse the checkout. Retrying the Stripe create should recover the same payment object. Reprocessing success should record the money only once. Each operation has its own protection. |
| **Provider key** · `ProviderKey` | Identifies one Stripe create operation. For the saved value and its derivation, see [section 5.6](#section-5-6). |
| **PaymentIntent** · `PaymentIntentId` | Stripe’s object for a payment. Its status can change while its ID stays the same. In our example, `pi_example65` identifies the payment for order `123`. |
| **Event and webhook** · `EventId` | An event is a message about something Stripe observed. A webhook is how Stripe delivers that message to LiliShop over HTTP. One payment can produce several events. Stripe can also deliver the same event again or deliver events out of order. |

### 9.2 What did the customer agree to pay?

| Term | What it means in this checkout |
|---|---|
| **Purchase snapshot** | The server’s saved copy of the agreed purchase, including the items, quantities, prices, address, shipping and currency. Two units at 30 EUR plus 5 EUR shipping still total 65 EUR if the catalog price changes tomorrow. |
| **Fingerprint and hash** | Angular keeps the sorted purchase input as readable JSON so it can recognize a retry. The backend computes SHA-256 hashes of exact serialized text. `RequestHash` checks the normalized request. `PurchaseHash` checks the quote the server actually priced. |
| **Minor units** | The integer units used to send money to Stripe. For euros, one unit is one cent, so LiliShop sends `6500` with currency `eur`. |
| **Capture** | Stripe collects the money. For order `123`, verification checks both the amount requested and the amount received. Each must equal 6500 cents. |
| **Metadata** | Named values attached to the Stripe object. LiliShop sends `checkout_id`, `attempt_id`, `flow_version` and `purchase_hash` so it can match Stripe’s report to the saved purchase. |
| **Client secret and SCA** | For the client secret released to the browser, see [section 5.8](#section-5-8). During confirmation, the customer’s bank may require **strong customer authentication** (SCA), such as approving a challenge. Article 0068’s local tests did not exercise a real bank challenge. |
| **Binding and invariant** | Binding means checking that the attempt, order, buyer, saved lines and active stock holds belong together. An invariant is a rule that must stay true. For example, receiving 6500 cents in the wrong currency cannot settle this 65 EUR order. |

### 9.3 Who may write the next result?

| Term | What it means in this checkout |
|---|---|
| **SQL lock** | SQL Server makes competing checkout transactions wait while one transaction holds the shared control row. For the transaction boundary and the separate lease, see [section 6.2](#section-6-2). |
| **Lease, claim and reclaim** | To claim work, a worker saves a token and a deadline. That temporary ownership is its lease. If the worker stops, another worker can reclaim the work after the deadline. The preparation attempt and the inbox receipt each have their own lease. |
| **Fencing token** | The token a worker must still own when it writes a result. LiliShop checks the saved token and its expiry before saving the Stripe ID, then again before reserving stock and creating the order. A late reply from Stripe gives an expired worker no permission to write. |
| **Atomic commit and rollback** | An atomic commit saves all the changes in one SQL transaction together. A rollback undoes its unfinished changes. For order `123`, the holds and the pending order commit together. SQL cannot roll back a payment object already created at Stripe. |
| **Conditional update** | SQL changes a row only if its condition still holds at the instant of the write. To reserve two units, the update requires at least two available. The service checks that exactly one inventory row changed. |
| **Reservation and ledger** | A reservation sets two units aside for this purchase. The inventory ledger records the movement as `Reserve`. The on-hand quantity stays the same until a later stock deduction. |
| **Foreign key, correlation and filtered unique index** | A foreign key makes SQL check that a referenced row exists. A correlation value such as `VerifiedEventId` helps you find related evidence. A filtered unique index enforces uniqueness only on rows that meet its condition, so older rows can keep a null attempt link. |

### 9.4 What survives after the browser closes?

| Term | What it means in this checkout |
|---|---|
| **Signature and durable inbox** | LiliShop checks Stripe’s signature against the original request body using the endpoint secret. `PaymentInbox` retains the accepted message across restarts. For HTTP acceptance, see [section 6.3](#section-6-3). |
| **Polling and background worker** | Polling means checking periodically. Hangfire schedules a worker that checks SQL for receipts, claims one and processes it even if the customer has closed the page. |
| **Acknowledgement** | The worker records `Completed`, `Ignored` or `Review` on the inbox row. For the earlier HTTP acknowledgement, see [section 8.1](#section-8-1). |
| **Reconciliation and review** | Reconciliation means comparing Stripe’s evidence with the local purchase to resolve a discrepancy. If 65 EUR arrives after the holds expire, the case needs a decision. `Review` is an inbox state. `ReviewRequired` is a checkout session state. |
| **Handoff, consumer and fulfillment** | A handoff is a saved instruction. A consumer is the code that would carry it out. Fulfillment includes stock deduction, invoicing, email and dispatch. For the blocked handoff in this version, see [section 6.6](#section-6-6). |

### 9.5 Terms you will see in the .NET and Angular code

| Term | What it means in this checkout |
|---|---|
| **API and DTO** | The API exposes operations such as starting a checkout or reading its status. A data transfer object (DTO) carries the values for one of those calls. `CheckoutStart` carries the customer’s request. `CheckoutView` carries the result the browser may display. |
| **Authentication and authorization** | Authentication answers “Who is calling?” Authorization answers “May this caller act on this checkout?” A signed-in customer can still lack permission to read someone else’s order. |
| **Signal and Observable** | An Angular signal holds a value the page tracks. An RxJS Observable delivers values or errors over time. An HTTP Observable normally completes after the response. Angular uses these to update the screen while the server decides the payment state. |
| **Tracked entity and CLR initializer** | Entity Framework can track changes to a loaded .NET object. A CLR initializer gives an object a starting value when .NET creates it. A SQL default is a separate rule applied by the database. |
| **Test double and fixture** | A test double stands in for a dependency such as Stripe. A fixture sets up the conditions for the test, such as a disposable SQL database and a controllable clock. That clock lets a test expire a lease without waiting two real minutes. |

## 10. Field lifecycle

The full per-field reference, including the first write, later changes, and clearing rule for every column in the six new tables and the three added columns, is in [Appendix B](#field-lifecycle).

# Reference · Using the API and following the browser

<a id="api-reference"></a>

## API routes and outcomes

`BaseApiController` supplies `api/[controller]`. ASP.NET matches route casing without case sensitivity. Examples below use lowercase paths. HTTP objects use camelCase. The service returns state strings, including the response-only `Verifying`.

| Verb and path | Authentication and authority | Body/result and service method | Important outcomes |
| --- | --- | --- | --- |
| `POST /api/checkout` | Authenticated numeric owner; a new session requires confirmed database email. | `CheckoutStart` → `CheckoutView`; `StartAsync` then `PrepareAsync`. | 200 can mean `Preparing`, `Ready`, review or another current state. 409 key/stock conflict; 422 invalid purchase; 403 unverified buyer; 503 admission/temporary failure. |
| `GET /api/checkout/{id:guid}` | Authenticated owner. | No body → `CheckoutView`; `StatusAsync`. | 200 saved state/money; 404 missing/other-owner session. Available during pause; no provider call. |
| `POST /api/checkout/{id:guid}/resume` | Authenticated owner; browser admission applies. | Empty body → `CheckoutView`; `PrepareAsync`. | Reuse/reclaim same attempt; active lease can return `Preparing`. 404 ownership; 503 pause; terminal state remains terminal except evidence recovery/review rules already described. |
| `POST /api/checkout/{id:guid}/confirmation` | Authenticated owner; admission checked before and after retrieval. | Empty body → `ConfirmationView`; `ConfirmationAsync`. | 200 view with secret only when authorized/confirmable; 200 no secret for `Verifying` or mismatch review; 409 not ready/not confirmable; 503 pause/provider/temporary errors. |
| `POST /api/checkout/{id:guid}/cancel` | Authenticated owner. | Empty body → `CheckoutView`; `CancelAsync`. | 200 local cancellation or unchanged verified state; 404 ownership; 409 counter mismatch. No remote cancellation/refund. |
| `GET /api/checkout/control` | Authenticated `SuperAdmin`. | No body → `CheckoutControl` row; controller SQL query. | 200 current flags/revision/actor/time; 401 anonymous, 403 wrong role, 503 SQL failure. |
| `PUT /api/checkout/control` | Authenticated `SuperAdmin` with numeric actor. | `ControlUpdate` → updated `CheckoutControl`; `UpdateControlAsync`. | 200 audited change; 409 stale revision; 422 reason invalid. This API does not override the hard release gate. |
| `GET /api/checkout/audit` | Authenticated `SuperAdmin`. | No body → aggregate object described below; controller SQL queries. | 200 local evidence; 401/403 role boundary; 503 unavailable. Queries are not wrapped in one snapshot transaction, so counters can reflect nearby moments. |
| `POST /api/payments/webhook` | Valid Stripe signature and configured endpoint context; no customer JWT required. | Raw signed event → empty 200 after durable receipt; `ReceiveAsync`. | 400 invalid signature/payload/identity; 503 missing context or storage failure; body limit can produce 413 at the host. Review receipts still acknowledge after commit. |
| `POST /api/orders` | Existing controller authentication. | Old `OrderDto` accepted only far enough to reject the route. | 409 `legacy_checkout_retired`; no creation call. Existing order/delivery/invoice GET routes remain. |
| `POST /api/payments/{basketId}` | Authenticated. | Old route retired; no secret returned. | 409 `legacy_checkout_retired`; no legacy provider-preparation call. |

Authentication, role checks, malformed JSON, route constraints and model validation can reject a request before the named service method runs. For a deliberate `CheckoutProblem`, the checkout controller's `Run` wrapper sends the problem's status and a body shaped like `{ "code": "..." }`. For another exception, unless the request was aborted, it sends 503 with `{ "code": "checkout_temporarily_unavailable" }`. The webhook endpoint uses ASP.NET Problem Details. A client reading webhook errors needs to understand that second shape.

### Request and response fields

**Start.** `CheckoutStart` contains `requestKey`, nullable `basketId`, `deliveryMethodId`, `shipToAddress` and `lines`. The address supplies `firstName`, `lastName`, `street`, `city`, `state` and `zipCode`. Each line supplies `productId`, optional/nullable `productVariantId` and `quantity`. The contract accepts no client price, total, currency, provider ID or paid flag.

**Status and confirmation.** `CheckoutView` contains `id`, `attemptId`, `state`, nullable `orderId`, `expiresAt`, `subtotal`, `shipping`, `total`, `currency` and nullable `reviewReason`. It reveals the saved money and progress without exposing the provider ID or card data. `ConfirmationView` wraps that whole view as `checkout` plus a nullable `clientSecret`.

**Control.** `ControlUpdate` takes the `revision` the admin read, desired `newFlowEnabled` and `startsPaused`, and a `reason`. `CheckoutControl` returns `id`, both flags, the new `revision`, `changedBy` and `changedAt`. An audit row has `id`, `revision`, both flags, `actor`, `reason` and `changedAt`. No admin endpoint can change the purchase price or force an order to paid.

**Audit response.** Counts and samples come from local SQL. Read a timestamp together with its count. No oldest pending receipt or oldest blocked handoff exists if the corresponding set is empty.

| Fields | Meaning and shape |
| --- | --- |
| `scope` | Warning string identifying local SQL evidence only. |
| `legacyOrders`, `legacyPending`, `legacyPaid` | Version-0 order counts, with pending/paid status subsets. |
| `unresolvedMoney` | Count of all orders whose money snapshot state is `Unresolved`, not only legacy orders. |
| `legacyUnassociated`, `legacyDuplicateProviderGroups` | Legacy orders lacking a provider ID; number of nonempty provider-ID groups with more than one legacy order. |
| `legacyActiveReservations` | Active holds with null attempt link. |
| `legacySample` | First 100 legacy orders by ID: `id`, `status`, `moneySnapshotState`, `hasProviderAssociation`. |
| `acceptedPreparations`, `uncertainPreparations` | All session count; sessions currently carrying `provider_outcome_uncertain`. |
| `reclaimedInbox`, `pendingInbox`, `oldestPendingReceipt` | Receipts with `DeliveryAttempts>1`; pending/processing count; nullable earliest local receive time among them. |
| `reviewReasons` | Inbox review groups with `reason` and `count`. |
| `verifiedPayments`, `blockedHandoffs`, `oldestBlockedHandoff` | Verified-attempt count; all handoff count; nullable earliest handoff creation time. |
| `recentReviews` | Up to 50 sessions with nonnull reason, newest creation first: `id`, `state`, `reviewReason`, `orderId`. Includes uncertainty and post-verification reasons. |
| `controls` | Last 50 `CheckoutControlAudit` rows, newest ID first. |

### Four example payloads

The customer submits two units. The request lets the server look up the price.

```json
{
  "requestKey": "11111111-1111-4111-8111-111111111111",
  "basketId": "basket-example",
  "deliveryMethodId": 4,
  "shipToAddress": {
    "firstName": "Example",
    "lastName": "Buyer",
    "street": "Example Street 1",
    "city": "Example City",
    "state": "Example State",
    "zipCode": "00000"
  },
  "lines": [
    { "productId": 10, "productVariantId": 20, "quantity": 2 }
  ]
}
```

With two units at 30 EUR and shipping at 5 EUR, a ready response looks like this:

```json
{
  "id": "22222222-2222-4222-8222-222222222222",
  "attemptId": "33333333-3333-4333-8333-333333333333",
  "state": "Ready",
  "orderId": 123,
  "expiresAt": "2026-10-23T10:20:00+00:00",
  "subtotal": 60,
  "shipping": 5,
  "total": 65,
  "currency": "eur",
  "reviewReason": null
}
```

The address, time and IDs are fictional. If the provider reply was lost, a 200 response could instead contain `state="Preparing"`, `orderId=null` and `reviewReason="provider_outcome_uncertain"`, while still showing the same 65 EUR. The client must read the state before deciding what to do.

Confirmation can tell the browser to wait:

```json
{
  "checkout": {
    "id": "22222222-2222-4222-8222-222222222222",
    "attemptId": "33333333-3333-4333-8333-333333333333",
    "state": "Verifying",
    "orderId": 123,
    "expiresAt": "2026-10-23T10:20:00+00:00",
    "subtotal": 60,
    "shipping": 5,
    "total": 65,
    "currency": "eur",
    "reviewReason": null
  },
  "clientSecret": null
}
```

On the authorized confirmable branch, the client secret would be a sensitive string. There is no need to print one. A later owner status GET can return `PaymentVerified` after the signed receipt has been checked.

Finally, an admin who has read revision 7 can request a pause:

```json
{
  "revision": 7,
  "newFlowEnabled": false,
  "startsPaused": true,
  "reason": "Keep checkout closed while release prerequisites are reviewed"
}
```

### Error codes and review reasons

| Status and codes | Origin and expected response |
| --- | --- |
| 401 `authentication_required`; 404 `checkout_not_found` | Numeric owner claim and ownership/session lookup. Framework authentication/roles also yield 401/403 before service work. |
| 403 `verified_buyer_required` | New owner record missing, email unconfirmed or email blank. |
| 409 `request_key_conflict`, `stock_unavailable` | Reused owner/key changed input; initial quote lacks available stock. |
| 422 `invalid_purchase`, `invalid_address`, `invalid_quantity` | Request normalization fails. |
| 422 `delivery_unavailable`, `product_unavailable`, `tracked_variant_required`, `invalid_server_price`, `invalid_shipping` | Server quote cannot produce an allowed authoritative purchase. |
| 422 `currency_not_supported`, `amount_not_supported` | Unsupported currency/precision/range/minimum. |
| 409 `checkout_not_ready`, `provider_not_confirmable` | Secret withheld because local binding/lifetime or provider state is unsuitable. |
| 409 `reservation_counter_mismatch` | Release cannot safely decrement its backing stock counter. |
| 409 `control_revision_conflict`; 422 `control_reason_required` | Administrative compare-under-lock or reason validation fails. |
| 503 `checkout_paused`, `fulfillment_release_not_ready`, `sql_server_required` | Rollout/pause, hard isolated-release restrictions or unsupported database engine. |
| 503 `test_provider_not_configured`, `provider_account_mismatch`, `provider_context_changed` | Adapter context errors. During preparation the non-cancelled provider exception branch records uncertainty rather than necessarily returning these directly. During confirmation they can surface through `Run`. |
| 503 `checkout_temporarily_unavailable` | Other non-aborted checkout-controller failures. Retain identity rather than assuming no server work occurred. |
| 400 `invalid_signature`, `invalid_payload`, `invalid_event_identity` | Webhook rejected before durable acceptance. |
| 503 `webhook_context_not_configured`, `webhook_not_persisted` | Webhook cannot durably accept; no false 200. |
| 409 `legacy_checkout_retired` | Old start routes intentionally reject. |

A thrown internal status need not reach the caller in that form. For example, `reservation_failed` throws a 409 `CheckoutProblem` to unwind readiness, then the service catches it and normally returns a review view. `provider_prepare_mismatch` is another durable reason. Read HTTP status, returned checkout state and review reason in their respective contexts.

<a id="angular-follows-the-saved-checkout"></a>

## What the customer sees in Angular

The parent `CheckoutComponent` owns a signal-based form for the address, delivery option and name on the card. The payment child reads `checkoutForm().address().value()`, `checkoutForm().delivery.deliveryMethod().value()` and `checkoutForm().payment.nameOnCard().value()`. Reading a signal registers a dependency for the UI. Setting `loading.set(true)` can therefore update the button. These are form reads. HTTP work begins in separate service calls. An HTTP Observable produces a result or error and finishes. `lastValueFrom` lets the submit handler await those calls in order.

<a id="review-only-advances-to-the-payment-step"></a>

### The review page advances the stepper

The template still calls a method named `CheckoutReviewComponent.createPaymentIntent()`. The name predates this flow. The method refreshes the account and reads one current-user value. With confirmed email it advances the stepper. Otherwise it opens the translated confirmation-email dialog. It makes no `BasketService.createPaymentIntent` call.

The review page subscribes to basket changes with `takeUntil(destroy$)`. Destruction emits and completes that subject. Review shows the basket in the current shop currency. The later payment view also shows the server's saved total and currency, because that is the agreement to be paid.

### The browser keeps enough input to recover a missing reply

Angular `CheckoutService` uses `HttpClient`, `AccountService`, `BasketService` and `Router`. Its `storageKey()` waits for one authenticated user value, requires an email and token, and constructs `lilishop.checkout.v1:<user.id>`. When the ID is absent, it uses the lowercase email suffix. The server still validates the token and checks ownership.

```typescript
  prepareCheckout(input: CheckoutInput): Observable<CheckoutView> {
    return from(this.storageKey()).pipe(switchMap(key => {
      const normalized = {...input, lines: [...input.lines].sort((a,b) => a.productId-b.productId || (a.productVariantId??0)-(b.productVariantId??0))};
      const fingerprint = JSON.stringify(normalized);
      const saved = this.read(key);
      if (saved && saved.fingerprint !== fingerprint) throw {error: {code: 'checkout_input_changed'}};
      const identity = saved ?? {requestKey: crypto.randomUUID(), fingerprint, checkoutId: null};
      // Persist before the first HTTP request. An absent response never means the server did nothing.
      localStorage.setItem(key, JSON.stringify(identity));
      const result = identity.checkoutId ? this.http.post<CheckoutView>(`${this.baseUrl}checkout/${identity.checkoutId}/resume`, {})
        : this.http.post<CheckoutView>(`${this.baseUrl}checkout`, {...normalized, requestKey: identity.requestKey});
      return result.pipe(tap(view => localStorage.setItem(key, JSON.stringify({...identity, checkoutId: view.id}))));
    }));
  }
```

[frontend `src/app/core/services/checkout.service.ts`, line 56](https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/services/checkout.service.ts#L56).

Angular copies and sorts the lines by product and optional variant ID. It uses `JSON.stringify` on this input as its fingerprint. There is no SHA-256 step in the browser. The browser does not trim addresses or combine duplicates the way the backend does. Even different whitespace can cause a local conflict for inputs the backend would normalize alike. Before the first HTTP request, one object goes into browser storage:

| Stored member | Contents and purpose |
| --- | --- |
| `requestKey` | Random `crypto.randomUUID()` for this logical start, reused after a lost response. |
| `fingerprint` | JSON string containing `basketId`, `deliveryMethodId`, full `shipToAddress` including names/street/city/state/zip, and sorted product/variant/quantity lines. It preserves the original purchase input for explicit recovery. |
| `checkoutId` | Initially null; replaced with returned `view.id` after a successful response. |

The fingerprint contains the full shipping address as readable text. This checkout identity object excludes card fields, name-on-card, the access token and the client secret. Adding the user's identity to a storage key keeps entries apart. It provides no encryption or protection against same-origin scripts or other access to the browser. This service implements neither a time-to-live nor a logout cleanup. An unresolved or expired entry can remain until resolution, successful cancellation or verified cleanup. Clearing it manually loses the recovery information and leaves the server purchase intact.

| Browser situation | What the service does |
|---|---|
| Saved fingerprint differs | Throw `checkout_input_changed` before any HTTP request. |
| Same fingerprint and known checkout ID | POST to `/{id}/resume`. |
| Same fingerprint but no checkout ID yet | Start with the original input and request key. Save the returned `view.id`. |
| Reload or `retainedStatus()` | GET a known ID. With unknown ID or no record, return null. Do not silently start a payment. |
| Explicit `resumeSavedCheckout()` | Resume by ID or replay the saved input/key to establish the server identity. |
| Explicit `cancelSavedCheckout()` with unknown ID | Keep the local identity and report `checkout_outcome_uncertain`. Explicitly resume first. On a known ID, remove the entry only when the server returns `Cancelled`. |

The storage reader parses JSON and checks that `requestKey` and `fingerprint` are strings. It is not a full schema validator. Separate browser tabs have no atomic cross-tab key lock. Two new keys can legitimately start two purchases for the same person. The same-key guarantee applies only when the calls actually share a key.

### Submitting, waiting and resuming

`submitOrder()` exits immediately if already loading or destroyed. It sets loading before reading the basket, resets it and exits for a missing basket, and requires a selected delivery option. It sends the saved input fields described above. Then:

1. Await `prepareCheckout(input)`. Accept the returned view. If it says `Preparing`, start polling and stop this submission. Any other state besides `Ready` also stops it.
2. Await `confirmation(prepared.id)`. Accept that view. With no secret, poll and stop before contacting Stripe.
3. Call `stripe.confirmCardPayment(secret,{payment_method:{card:cardNumber,billing_details:{name:...}}})`. Stripe Elements supplies the card data.
4. Send any provider error to `NotificationService`, then query server status. Stripe's browser callback alone cannot clear the basket or navigate to verified success.

The handler checks `destroyed` between awaits and resets loading in `finally`. Destroying the component cannot cancel a request already sent to Stripe. Pause and release errors produce a temporary unavailability message. A changed input asks the user to resume or cancel. Other failures preserve the uncertain outcome and local identity.

`pollStatus` replaces its previous subscription with `timer(0,2000).pipe(take(15),exhaustMap(...status...))`. The first tick is immediate, then one every two seconds, up to 15 emissions. `exhaustMap` skips overlapping requests while one is in flight. Fifteen emissions are neither fifteen guaranteed replies nor an unlimited recovery loop. `acceptStatus` updates the signals and stops polling on verified, review, expired or cancelled states. Only `PaymentVerified` requests navigation to success.

Manual resume shows the returned state. Manual cancellation shows the result and clears the component checkout signal only after successful cancellation. Neither action automatically calls Stripe. On initialization the component loads retained status and polls only `Preparing` or `Ready`. Reloading never automatically calls `confirmCardPayment`.

<a id="template-and-stripe-elements-behavior"></a>

### The button, the card fields and the status text

The template binds `[disabled]="isActivatedSubmitButton()"` and `(click)="submitOrder()"`. Despite the method name, true means **disabled**. The conditions include loading, terminal or review state, invalid payment form, or incomplete card number, expiry or CVC. The handler's loading guard also covers repeated programmatic calls.

`ngAfterViewInit` gets the existing `window.Stripe` instance through `getStripeInstance`, creates number/expiry/CVC Elements, mounts them at three required `viewChild` targets and attaches `cardHandler`. `onChange` updates the validity signals and card error text. A theme effect computes Element colors. Destruction unsubscribes polling and destroys the Elements. These UI actions have no authority to verify money.

The template renders `statusMessage()` in a polite live region for assistive technology. Its `@if` blocks show resume/cancel actions and the saved total and currency. Existing labels use `TranslatePipe`. Some new operational messages and action strings are English literals at this version.

<a id="status-component-and-reload-safe-routing"></a>

### Opening the status URL after a reload

`CheckoutSuccessComponent.refresh()` reads the `checkout` query parameter and calls `status(id)`. The page shows “Payment received” only for `PaymentVerified`. Other states show review, unavailable or unverified messages. The user can choose “Check again” or follow the returned order ID or order history. A missing query identity does not authorize a success display. Refresh and destruction unsubscribe the previous subscription.

The baseline success route expected `navigation.extras.state.order`, but the payment component navigated with `{queryParams:{checkout:view.id}}`. That difference could send the customer home before the status component loaded, including on direct reload. The local correction removes the obsolete `successMatchGuard` child binding and import. The helper file remains. The `USER_LAYOUT_ROUTES` parent still applies `authGuard`. `GET /api/checkout/{id}` still checks ownership. A rejected status request displays unavailable status. Opening the URL causes no provider creation or confirmation.

<a id="routing-correction-source-note"></a>

#### The exact local routing correction

The source did not have a new commit permalink for the corrected route. This is the complete corrected file as inspected:

```typescript
import { Routes } from '@angular/router';
import { CheckoutComponent } from './checkout.component';
import { CheckoutSuccessComponent } from './checkout-success/checkout-success.component';

export const CHECKOUT_ROUTES: Routes = [
  { path: '', component: CheckoutComponent },
  { path: 'success', component: CheckoutSuccessComponent },
];
```

The production parent route remained at the frontend baseline. The baseline's old child route is not evidence that the later local edit had been published. The two file fingerprints at inspection time were:

| Current local file | State and SHA-256 of inspected bytes |
| --- | --- |
| `src/app/features/user-area/checkout/checkout.routes.ts` | Modified; `cf46adf05c473a733c09c756a4b224b1941fb872d46cc648592f89225774bbd6` |
| `src/app/features/user-area/checkout/checkout.routes.spec.ts` | Added; `185555abc00ed0df983f191183c4fa1df43b867562dfd800ef71e4c3c818e39f` |

The original component tests created the success page directly, and the payment tests mocked `Router.navigate`. Neither executed the route that connects those components. The later tests used the production parent and lazy child routes, a real Angular Router, the real status component and checkout service, and `HttpTestingController` for controlled API responses. The harness omitted unrelated page chrome. Its reload recreates the injector and router with the same URL/storage. See the [eight Router cases](#router-integration-evidence-for-the-status-route) for exactly what was exercised.

### When the basket is cleared

A successful `status()` response with `PaymentVerified` starts `finishVerified(view.id)` asynchronously. A cleanup failure does not alter financial status. The helper first checks the owner-scoped entry still belongs to that checkout. It parses the retained input and compares the current basket ID and sorted product, variant and quantity lines.

For a matching basket it awaits `BasketService.deleteBasket`. That sends DELETE, clears local basket/totals and removes `basket_id` on success. A changed or replacement basket is preserved. After a successful delete or a decision to preserve a changed basket, the helper removes the retained checkout identity only if it still names the same checkout. If deletion throws, it leaves the identity so another verified status read can retry. There is no dedicated infinite cleanup job or new cleanup-failure message.

The comparison happens **before** asynchronous DELETE. Another tab could edit the basket between those two operations. The basket endpoint has no new optimistic version check, so the protection holds at comparison time only. Basket cleanup leaves the durable purchase and payment evidence in SQL.

# Reference · What was tested and how to operate the documented version

<a id="failure-scenarios-and-test-evidence"></a>

## Evidence for individual failure scenarios

Read the right-hand column together with the middle one. A predicate in production code, a test of that predicate against SQL Server, and a payment exercised at Stripe are three different levels of evidence. `CheckoutSqlA4Tests` refers to the [SQL/HTTP fixture][t-sql]. All test names below are the original identifiers so you can find their assertions.

| Scenario and guarantee | Enforcing source | Real evidence and its limit |
| --- | --- | --- |
| Two identical starts share one checkout/attempt; no early secret | `StartAsync`, unique owner/key, lease, confirmation binding | `ConcurrentIdenticalStartsUseOneAttemptAndNoSecretBeforeReady`; separate SQL contexts with a provider barrier. |
| Changed request conflicts; another owner cannot access the checkout | Request hash, `Own`, owner-filtered status | `KeyConflictAndOwnershipAreEnforced`; another owner using the same GUID legitimately gets an independent checkout. |
| Timeout after provider acceptance keeps the same quote/key/object | Saved purchase, stable `ProviderKey`, uncertainty branch | `LostProviderResponseReusesKeyAndSavedPricesAcrossInstances`; catalog, tariff and currency are changed between attempts; provider is a double. |
| Failure before provider acceptance also retains identity | Durable insert before call; same-key retry | `FailureBeforeProviderAcceptanceRetainsTheSameDurableRequest`. |
| Provider acceptance followed by SQL association-save loss | Independent lease/association commits | `ProviderAcceptanceThenAssociationPersistenceFailureReusesTheSameProviderObject`; real SQL trigger throws after the double accepts. |
| Order save fails after association | Separate association and readiness transactions | `LocalOrderFailureAfterProviderAssociationRecoversByRetrieval`; SQL trigger failure, clock advance, known ID retrieval. |
| First or later line cannot reserve; no partial readiness | Sorted conditional updates in one transaction | `ReservationFailureRollsBackAllHoldsAndWithholdsSecret`; `FailureOnSecondLineRollsBackFirstReservationAndLedger`. |
| Old preparation worker resumes after reclaim | Token and lease checks at both publish boundaries | `ExpiredPreparationLeaseFencesTheOldWorkerAcrossConnections`; controlled interleaving, no sleep-based race guess. |
| Unknown creation cannot replay outside local retention window | First-call/deadline write; deadline guard | `UnknownProviderOutcomeCannotRecreateBeyondRetentionWindow`; fake clock advances 24 hours, no extra create. |
| Concurrent duplicate receipt, distinct events and stale failure | Inbox unique key; verified facts/handoff guard | `ConcurrentSignedReceiversWorkersAndDistinctEventsProduceOneBlockedHandoff`; one handoff, no invoice/deduction, holds retained and sensitive marker absent from stored facts. |
| Amount/captured amount/currency/hash/account/mode/order/hold mismatch | Intake context; `Matches`; `BoundAsync`; review/pause | `MismatchesNeverReleasePaidOrder`, ten data cases: `amount`, `received`, `currency`, `identity`, `account`, `mode`, `snapshot`, `incomplete`, `reservation`, `reservation_counter`. Some deeper line/address predicates are source-covered rather than separately parameterized faults. |
| Receipt commit survives without enqueue; unknown API is retained | SQL polling and intake API-version review | `DurablePollerRecoversAcceptedInboxWithoutAnEnqueueAndReviewsUnknownApi`. |
| Claim crash and financial-commit-before-ack crash | Three durable worker phases, token fencing | `ClaimCrashAndCommitBeforeAcknowledgementAreRecoverable`; independent contexts/clock advances. |
| Expiry/cancellation followed by signed success is reviewed | Lifetime/state/binding requirements; retained inbox | `ExpiryCancelAndLegacyEventsRequireReviewWithoutRegressingHistory`; `SuccessAfterCancellationIsReviewAndARepeatedCancelReleasesOnlyOnce`. |
| Verified money and holds survive cancel/expiry/repeated success | `VerifiedAt` release guard; non-regressing state | `CancelAndExpiredHoldsNeverRegressVerifiedMoney`. |
| Starts pause across instances while receipts continue | Authoritative control row; admission separate from intake/apply | `PauseIsAuthoritativeAcrossInstancesButDoesNotStopReceipts`. |
| Pause during provider retrieval withholds secret | Confirmation's second admission check | `PauseBetweenProviderRetrievalAndSecretReleaseWithholdsConfirmation`. |
| Ordinary/live release remains blocked | Hard `Admit` policy; adapter checks | `LiveModeAndOrdinaryReleaseAreHardBlocked` directly tests live mode and disabled test allowance. Database-name restriction is explicit source policy; no real key/account integration is proved. |
| Duplicate SQL identity and tracked snapshot mutation fail | Unique indexes; context guards | `SqlUniqueConstraintsAndImmutableSnapshotsRejectDuplicates`; direct duplicate owner/key insert and tracked JSON edit. Not an independent mutation test for every column/index. |
| Legacy stock workers cannot consume new verified work | Version guard, null-attempt filters, immutable version | `LegacyStockWorkersAndVersionDowngradeCannotConsumeNewFlowOrders`. |
| Legacy start and provider-ID-only authority are gone | Controller retirement; failed payment mutators | `LegacyOrderEndpointCannotStartAnUnboundCheckout`, `LegacyPaymentEndpointCannotExposeAnUnboundSecret`, `ProviderIdAloneCannotAuthorizeOrRegressPayment` in [historical regression tests][t-unsafe]. The last has success/stale-failure cases. |
| Unsupported currency/precision/range fails early | `Minor` and quote | `UnsupportedMinorUnitsAreRejected` with JPY, ISK, fractional EUR and excessive USD data. |
| Real local HTTP rejects bad signatures and failed durable acceptance | Controller body/signature path; inbox commit | `RealHttpSignatureReceiptPersistenceAndDatabaseFailureAcknowledgements`; real Kestrel/SQL, synthetic HMAC and test authentication, not the full production JWT setup or Stripe delivery. |
| Browser preserves request identity and cannot erase uncertainty | Angular storage/replay/cancel rules | [Checkout service tests][t-browser], including `reuses the same request key after a lost response`, `rejects changed purchase identity before a network request`, and `resolves a lost response with the original saved purchase before cancellation`. |
| No Stripe confirm before server preparation/authorization | Await order and loading guard | `does not confirm while server preparation is still pending` in [sequencing regression][t-sequence]; `renders a disabled submit while preparation is pending and ignores repeated clicks` and `waits for confirmation authorization and never navigates based on browser success` in [rendered tests][t-rendered]. |
| Reload restores status without charging; server alone grants success | Retained status, `acceptStatus`, success component | `restores status on reload without automatically charging`, `navigates only when server status is PaymentVerified`; success tests `does not claim payment from a success route` and `handles a missing identity without trusting navigation state`. These component cases are now complemented by the real production-route integration cases below; their eight cases include direct navigation, modeled reload, server-only status and retained parent authentication. |
| Verified cleanup preserves changed baskets or failed-delete identity | `status`/`finishVerified` | Browser tests `clears only the paid basket after server verification`, `preserves a basket edited after checkout preparation`, `retains the verified identity if paid-basket cleanup fails`; no cross-tab atomicity proof. |

### Two requests arrive for one purchase

The concurrency fixture uses the same two units at 30 EUR and 5 EUR shipping. In `ConcurrentIdenticalStartsUseOneAttemptAndNoSecretBeforeReady` the two requests have the **same input and key**. Two explicit signals hold the first request at a known point:

```csharp
        var entered=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        provider.BeforeCreate=async()=>{entered.TrySetResult();await release.Task;};
        var input=Input(); var first=Start(input);await entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var second=await Start(input);Assert.Equal("Preparing",second.State);
        await using(var db=Db()) { var e=await Assert.ThrowsAsync<CheckoutProblem>(()=>Service(db).ConfirmationAsync(owner,second.Id));Assert.Equal("checkout_not_ready",e.Code); }
        release.SetResult();var ready=await first;Assert.Equal(second.Id,ready.Id);Assert.Equal("Ready",ready.State);
        await using(var db=Db()) { Assert.Equal(1,await db.CheckoutPaymentAttempts.CountAsync());Assert.Equal(1,await db.InventoryReservations.CountAsync(x=>x.CheckoutAttemptId!=null));Assert.Equal(1,provider.CreateCalls); }
```

[backend `Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs`, line 86](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs#L86).

`entered` tells the test the first call reached the provider double. `release` holds it there. The second start must return `Preparing`. A separate SQL context must get `checkout_not_ready` when it asks for confirmation. Once the test releases the first call, both replies point to the same checkout and the first reaches `Ready`. A final context counts one attempt, one new-flow hold and one provider create. A controlled interleaving tests the race without relying on an arbitrary sleep. It does not measure throughput, unrelated writers or real network faults.

### What if the second line fails after the first succeeds?

`FailureOnSecondLineRollsBackFirstReservationAndLedger` deliberately extends the cart with a second stocked variant so there can be a failure *after* the first line. The price and quantities in this test fixture are part of the test code.

```csharp
        int secondId;
        await using(var db=Db()) {var v=new ProductVariant {ProductId=product,Sku="A4-second-"+Guid.NewGuid(),Price=10,IsActive=true,AxisSignature="second"};db.ProductVariants.Add(v);db.InventoryItems.Add(new InventoryItem {ProductVariant=v,QuantityOnHand=10});await db.SaveChangesAsync();secondId=v.Id;}
        provider.BeforeCreate=async()=>{await using var db=Db();await db.InventoryItems.Where(x=>x.ProductVariantId==secondId).ExecuteUpdateAsync(x=>x.SetProperty(y=>y.QuantityOnHand,0));};
        var view=await Start(Input() with {Lines=[new(product,variant,2),new(product,secondId,1)]});Assert.Equal("ReviewRequired",view.State);
        await using var verify=Db();Assert.Equal(0,(await verify.InventoryItems.SingleAsync(x=>x.ProductVariantId==variant)).QuantityReserved);
        Assert.Empty(await verify.InventoryReservations.Where(x=>x.CheckoutAttemptId==view.AttemptId).ToListAsync());
        Assert.False(await verify.InventoryTransactions.AnyAsync(x=>x.ProductVariantId==variant && x.Type==InventoryTransactionType.Reserve));
```

[backend `Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs`, line 273](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs#L273).

A different SQL context sets the second variant's on-hand quantity to zero after quoting and while the provider double is in use. The earlier line can reserve first. The later line fails, and the checkout reports `ReviewRequired`. A fresh context checks the earlier reserved counter is zero, there are no attempt-linked holds, and no reserve ledger entry remains for that earlier variant. This exercises rollback of real SQL writes. It makes no claim about physical warehouse stock.

### Stop after claim. Then stop after financial commit.

`ClaimCrashAndCommitBeforeAcknowledgementAreRecoverable` starts a ready checkout, saves a signed receipt and deliberately omits the next call at two different boundaries:

```csharp
        var view=await Start();await Receive(Raw(await Facts(view.Id)));
        (long Id,Guid Token) abandoned;
        await using(var db=Db()) abandoned=(await Inbox(db).ClaimAsync())!.Value;
        clock.Advance(TimeSpan.FromMinutes(3));
        (long Id,Guid Token) reclaimed;
        await using(var db=Db()) {reclaimed=(await Inbox(db).ClaimAsync())!.Value;await Inbox(db).ApplyAsync(reclaimed.Id,reclaimed.Token);}
        await using(var db=Db()) {Assert.Single(await db.FulfillmentHandoffs.ToListAsync());Assert.Equal("Processing",(await db.PaymentInbox.SingleAsync()).State);await Inbox(db).AcknowledgeAsync(abandoned.Id,abandoned.Token);Assert.Equal("Processing",(await db.PaymentInbox.AsNoTracking().SingleAsync()).State);}
        clock.Advance(TimeSpan.FromMinutes(3));await Process();await using var verify=Db();Assert.Single(await verify.FulfillmentHandoffs.ToListAsync());Assert.Equal("Completed",(await verify.PaymentInbox.SingleAsync()).State);
```

[backend `Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs`, line 170](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs#L170).

The first worker abandons its claim. The test clock advances three minutes, longer than the two-minute lease. A second worker reclaims and applies the receipt. Before acknowledgement another context finds **one handoff and a `Processing` receipt**. An attempt to acknowledge with the abandoned token leaves the state as it was. After another three minutes normal processing finishes the row as `Completed`, still with one handoff.

The test interrupts the sequence at actual commits. It never has to kill an OS process mid-packet. It does not test disk loss. The signature helper uses real UTC timestamps. Only the protocol's injected clock advances, so the test is not a measurement of elapsed Stripe signature time.

<a id="read-the-rendered-button-test"></a>

### Exercise the actual submit button while the server is still preparing

```typescript
  it('renders a disabled submit while preparation is pending and ignores repeated clicks',async()=>{
    const pending=new Subject<any>();const {fixture,component,service}=render({prepareCheckout:vi.fn().mockReturnValue(pending)});
    const submitted=component.submitOrder();await component.submitOrder();fixture.detectChanges();
    expect(service.prepareCheckout).toHaveBeenCalledTimes(1);expect(stripe.confirmCardPayment).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('button[mat-raised-button]').disabled).toBe(true);
    pending.next({...ready,state:'ReviewRequired'});pending.complete();await submitted;fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('needs review');expect(stripe.confirmCardPayment).not.toHaveBeenCalled();fixture.destroy();
  });
```

[frontend `src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts`, line 35](https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts#L35).

The `Subject` keeps preparation pending. Two calls to the handler produce one preparation and zero Stripe confirmations. After change detection the rendered button is disabled. The subject then yields `ReviewRequired` and completes. `lastValueFrom` resolves, the template displays review text, Stripe has still received no confirmation, and the fixture is destroyed.

These tests use the actual payment template with a stub for the shared text input and a stubbed `window.Stripe`. Other rendered cases cover pause, uncertainty, authorized confirmation and server-only navigation. The mocked router cannot prove a real route activates. The synthetic card elements cannot prove a provider integration.

<a id="router-integration-evidence-for-the-status-route"></a>

### The eight status-route cases

On 23 October 2026 the final route fixture was run against the old and corrected child routes. The old route failed six cases and passed two. With the obsolete guard removed, the same eight passed. The earlier fixture iterations have separate local logs.

| Exact test name in `checkout.routes.spec.ts` | Observed boundary |
| --- | --- |
| `accepts the payment component navigation with checkout query and no state.order` | Calls the same `Router.navigate` shape as the payment component. The real route activates, GETs status and displays received money only after a verified response. |
| `opens and reloads the direct status URL without preparing or confirming payment` | Starts at the URL, then creates a fresh router/injector with the same URL/storage. Each visit only reads status; retained identity remains for a Ready response. |
| `ignores a claimed router success and waits for the server status` | Even supplied `state.order` and `paid=true` cannot change a Ready response into received payment. |
| `renders review from the server without claiming payment received` | ReviewRequired is rendered as review. |
| `does not claim success when the status API rejects access with %s` | Two data cases, 401 and 404: no success or returned-order link. These are controlled HTTP responses; backend ownership enforcement remains separate evidence. |
| `handles a direct status URL without a checkout identity without sending payment requests` | Shows the missing-identity message and issues no HTTP request. |
| `keeps the production parent authentication guard for anonymous direct visits` | The real parent guard redirects an anonymous visit to login before any checkout HTTP call. |

Every case also checked that opening a status page did not prepare, resume, confirm or cancel a checkout, construct Stripe or call `confirmCardPayment`. Unexpected non-GET traffic failed the fixture. The guard, router, activated component and service HTTP construction were real. The API responses were controlled. The two unauthorized/missing responses (401 and 404) account for two cases under one parameterized test name.

The related frontend run passed **40 tests across eight files**, including those eight cases. A production build passed with output redirected to the task workspace. This focused correction ran no backend suite, database migration/reset, host or provider operation. The modeled reload and mocked HTTP boundary do not establish a real browser/Stripe end-to-end payment. [Router testing APIs](https://angular.dev/guide/routing/testing)

<a id="what-the-recorded-full-run-established"></a>

### The original full implementation run

The original implementation report records these results for **23 October 2026**. Keep the numbers with their scope. The 36 SQL/HTTP cases already count toward 411 backend cases. The later 40 frontend tests are a focused run, separate from the original 281. The eight Router cases are already inside the 40.

| Recorded check | Result and scope |
| --- | --- |
| Backend Release/full xUnit, 08:49–08:50 Europe/Berlin | 411 passed, 0 failed, 0 skipped. This total already includes 36 SQL/HTTP-fixture contract cases and four historical backend regression cases; do not add those again. |
| Frontend full run, 08:51–08:52 Europe/Berlin | 281 passed across 65 files; no failed/unhandled tests. |
| Frontend production build | Passed. This is compilation/bundling, not a deployment or proof of router/business integration. |
| Actual SQL Server migration paths | Preceding money-snapshot schema → durable-checkout schema, and empty database → all migrations. Synthetic paid EUR 60/5/65 and unresolved USD legacy records survived with version 0 and null attempt links. Fresh schema contained 45 migration entries. |
| EF model consistency | No pending model changes against the generated migration model. |
| Safe Newman collection | 26 requests, 105 assertions, zero failures. Of 184 items, 158 conditional items did not execute; mutation/destructive/external flags remained false. This does not cover payment-provider success. |

The original report initially called the implementation files “uncommitted.” The article subsequently compared their retained fingerprints to the files at the documented commits. The later route/test pair has its own local hashes. Its focused run never replaced the original full-suite numbers.

The SQL tests used real SQL Server contexts/connections and actual migrations. They did not substitute `EnsureCreated` or an in-memory provider. `ICheckoutProvider` supplied controlled provider behavior. The HTTP fixture used real local Kestrel, raw-body signature verification, a synthetic HMAC signature and a SQL trigger that could reject an insert. Its header-based `A4AuthHandler` exists only in tests. Production authentication does not trust those headers.

**What the full run left open:** real Stripe sandbox create/retrieve, card confirmation, SCA, declines and real webhook delivery. Real account/API-version behavior still needed a deliberately configured sandbox run. The later route correction proved an application routing connection. It did not supply the missing provider evidence.

<a id="local-use-and-the-current-operational-boundary"></a>

## Local operations and migration

The commands below are the article's development reference. They were not executed for this rewrite. Match the repository versions first. Identify the intended SQL Server database, inspect its current schema and take an appropriate backup before changing it. Starting the normal host runs migrations and seeding. Starting it just to “look around” can therefore write data.

### Inspect the schema before applying the migration

From the backend root, move to the API directory so the EF design-time factory can find `appsettings.json`. The factory reads `DefaultConnection` to construct its context. The explicit command-line connection selects the reviewed operation target.

```powershell
Set-Location Main/LiliShop.API
$developmentConnection = '<VERIFIED DEVELOPMENT SQL SERVER CONNECTION>'
dotnet ef migrations list --project ../LiliShop.Infrastructure/LiliShop.Infrastructure.csproj --startup-project LiliShop.API.csproj --context ShopDbContext --connection $developmentConnection
```

Inspect `__EFMigrationsHistory` there. The migration immediately before this work is `20261022152136_A3_OrderMoneySnapshots`. The target is `20261023053141_A4_DurableCheckout`. Review the generated migration/SQL and backup before the owner applies the upgrade:

```powershell
dotnet ef database update 20261023053141_A4_DurableCheckout --project ../LiliShop.Infrastructure/LiliShop.Infrastructure.csproj --startup-project LiliShop.API.csproj --context ShopDbContext --configuration Release --connection $developmentConnection
```

The upgrade adds six tables, two nullable attempt links, the order's default legacy version, the keys/indexes/checks and the closed control seed. It imports no old payment events, guesses no missing prices and links no historical orders to a PaymentIntent. A decision about old financial evidence needs its own review. To inspect the target after an authorized upgrade:

```sql
SELECT MigrationId FROM __EFMigrationsHistory ORDER BY MigrationId;
SELECT Id, NewFlowEnabled, StartsPaused, Revision FROM CheckoutControls;
SELECT PaymentFlowVersion, COUNT(*) AS OrderCount
FROM Orders GROUP BY PaymentFlowVersion;
```

An operational rollback keeps the expanded schema and accepted evidence. Pause new starts and keep compatible intake, worker and review paths. The generated `Down` migration removes structures holding evidence. An old binary can also reintroduce unsafe payment routes. Neither is a compatible way to pause this checkout.

<a id="configuration-reference"></a>

### Configuration and safe starting values

| Configuration | Purpose and safe default/example |
| --- | --- |
| `ConnectionStrings:DefaultConnection` | Reviewed SQL Server database used by EF and Hangfire storage. Placeholder only: `<VERIFIED DEVELOPMENT SQL SERVER CONNECTION>`. |
| `ConnectionStrings:Redis` | Existing basket/cache infrastructure; required by normal API startup, not financial authority. Use an isolated local instance for tests. |
| `CheckoutPayment:ExpectedAccountId` | Expected direct Stripe account. Default empty; synthetic documentation example `acct_example`. Actual provider operations must verify account lookup. |
| `CheckoutPayment:LiveMode` | Default false. True is rejected by release policy and adapter. |
| `CheckoutPayment:AllowIsolatedTestConfirmation` | Default false. Along with SQL flags, nonlive mode, expected account and `LiliShop_A4_` database prefix, this restricts test admission. Leave false for ordinary use. |
| `CheckoutPayment:SecretKey` | Default empty. Adapter requires a properly configured test key; no credential is supplied in this guide. Empty keeps remote creation unavailable. |
| `CheckoutPayment:WebhookSecret` | Default empty. Required to durably accept signed receipts; a real endpoint secret belongs in protected configuration, never source or an article. |
| `SellerProfile:Currency` | Existing seller currency, normalized when quoting. Defaults to `eur`; version 1 permits only EUR/USD/GBP. Historical saved attempts are not changed by a later setting. |
| `Token:Key`, `Token:Issuer` | Existing normal-host authentication configuration. Use isolated synthetic local material for local HTTP fixtures; do not publish tokens/keys. |
| Frontend `environment.apiUrl` | API base URL for checkout calls; the trailing path convention is used by service concatenation. |
| Frontend `environment.stripePublishableKey` | Existing Stripe.js public-key setting; it must match any deliberately tested provider environment. A publishable key does not bypass server gates. |
| SQL `CheckoutControls.NewFlowEnabled`, `StartsPaused` | Authoritative rollout and emergency pause. Seeded false/true and read under transaction lock. These are database fields, not `CheckoutPayment` options. |

A closed configuration can look like this:

```json
{
  "CheckoutPayment": {
    "ExpectedAccountId": "",
    "LiveMode": false,
    "AllowIsolatedTestConfirmation": false,
    "SecretKey": "",
    "WebhookSecret": ""
  }
}
```

An endpoint that must continue receiving in-flight events needs its protected signing and account settings even while starts are closed. Missing webhook context intentionally gives 503. Services receive `IOptions` values. The control row remains the shared source of rollout and pause state.

### Reproduce the tests only in the intended environment

The backend SQL fixture reads the explicit environment variable `LILISHOP_A4_SQL`. The disposable database must already be fully migrated. Its name must start with `LiliShop_A4_` and end with `_Races`. **The fixture resets checkout rows and stock counters in that database.** Never use an ordinary application database. Without the variable, the custom fact/theory attributes skip these cases. A green run with skipped cases does not reproduce the zero-skip result.

From the backend root, after provisioning that disposable database:

```powershell
$env:LILISHOP_A4_SQL = '<EXPLICIT CONNECTION TO A DISPOSABLE LiliShop_A4_example_Races DATABASE>'
dotnet test Main/Applications/Lili.Shop.Tests/Lili.Shop.Tests.csproj --configuration Release --no-restore
```

The placeholder is not a connection string or a provisioning command. The recorded environment used .NET SDK 10.0.402, EF 10.0.10, Stripe.net 52.1.1 and SQL Server 15.0.2000.5. The fixture supplies the fake provider and clock and needs no real provider key. The recorded validation returned admission to its closed state afterward.

From the frontend directory containing `package.json` and `src/`, the recorded setup used Node 24.19.0, npm 11.19.1, Angular 22 and Vitest 4.1.8. The retained Vitest configuration used `pool: 'threads', maxWorkers: 1`.

```powershell
npm test -- --watch=false --runner-config '<PATH TO THE RETAINED vitest.config.mjs>'
npm run build -- --configuration production
```

Existing frontend integration fixtures also need the isolated API at `http://127.0.0.1:6001`, its matching fully migrated database, Redis on port 16379, and synthetic local authentication and signature settings. The retained runtime helper starts the closed API with blank external credentials, uses a separate `_Fresh` database and copies runtime appsettings into an isolated content directory. These are machine-local helpers. Review their target, ports and settings before reusing them.

The usual production build writes to the configured backend `wwwroot`. That produces local static files. It does not deploy the site. The safe Newman run used the existing Postman collection, the isolated host and disabled mutation/external flags. It established no Stripe payment completion. The [release requirements](#controls-authorization-and-retired-behavior) still apply to this documented version.

# Reference · The exact schema, code and evidence

<a id="appendix-c-complete-database-reference"></a>

## SQL dictionary and constraints

Use the lifecycle appendix for **when** a value is written. Use the tables below when you need the exact declaration in C# and SQL. `S` means the example checkout GUID and `A` means the example attempt GUID in the [API payloads](#api-reference). The email, dates and identifiers are examples. A `?` on a CLR value type or string means the value can be null.

None of the six new tables has a per-column SQL default constraint. A .NET constructor can supply an initial value without giving arbitrary SQL inserts the same default. SQL identity counters and the seeded control row are separate. The application supplies the new GUID keys. These six entities do not inherit `BaseEntity` or acquire inherited `CreatedDate`/`ModifiedDate` fields. The order version on the **existing** `Orders` table does have a SQL default of 0. [Additive migration][b-migration] · [Entity declarations][b-records] · [Entity mappings][b-config] · [Order mapping in the context][b-db] · [Reservation mapping][b-hold-config] · [Designer][b-designer] · [EF model snapshot][b-snapshot]

<a id="checkoutsessions--checkoutsession"></a>

### CheckoutSessions · Exact columns

The start transaction fixes the request and quote for the lifetime of the checkout. The order link, lifecycle state and review reason track later work.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Checkout identity; stable primary key. Example: `S`. |
| `OwnerId` | `int` / `int` | No | `0` / no SQL default | Authenticated numeric owner; immutable, no user FK. Example: `42`. |
| `BuyerEmail` | `string` / `nvarchar(256)` | No | `""` / no SQL default | Saved verified buyer email; immutable. Example: `buyer@example.test`. |
| `RequestKey` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Owner-scoped logical start identity; immutable. Example: `request GUID in the API example`. |
| `RequestHash` | `string` / `nvarchar(64)` | No | `""` / no SQL default | SHA-256 of normalized serialized CheckoutStart; immutable. Example: `64 uppercase hex characters`. |
| `PurchaseJson` | `string` / `nvarchar(max)` | No | `""` / no SQL default | Server-priced PurchaseSnapshot JSON, including address; immutable. Example: `saved 60 + 5 = 65 EUR purchase`. |
| `PurchaseHash` | `string` / `nvarchar(64)` | No | `""` / no SQL default | SHA-256 of exact PurchaseJson; immutable and sent in metadata. Example: `64 uppercase hex characters`. |
| `FlowVersion` | `int` / `int` | No | `1` / no SQL default | Protocol version; immutable and constrained to 1. Example: `1`. |
| `CreatedAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Local creation time; immutable. Example: `2026-10-23T10:00:00Z`. |
| `ExpiresAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Fixed local lifetime boundary; immutable. Example: `2026-10-23T10:20:00Z`. |
| `State` | `string` / `nvarchar(40)` | No | `"Preparing"` / no SQL default | Mutable checkout lifecycle string, not a SQL enum. Example: `Ready`. |
| `ReviewReason` | `string?` / `nvarchar(100)` | Yes | `null` / no SQL default | Mutable reason or uncertainty diagnostic; may coexist with verified state. Example: `null or provider_outcome_uncertain`. |
| `OrderId` | `int?` / `int` | Yes | `null` / no SQL default | Optional real FK assigned when local readiness commits. Example: `null while preparing; 123 when ready`. |

<a id="checkoutpaymentattempts--checkoutpaymentattempt"></a>

### CheckoutPaymentAttempts · Exact columns

The first seven fields identify the attempt and expected agreement. Provider ID, first-create window and verified fields are set once. The two lease fields must remain writable for reclaim.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Attempt identity; stable primary key. Example: `A`. |
| `CheckoutId` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Required unique session FK; immutable. Example: `S`. |
| `AmountMinor` | `long` / `bigint` | No | `0` / no SQL default | Expected integer money, not an observed provider amount; immutable. Example: `6500`. |
| `Currency` | `string` / `nvarchar(3)` | No | `""` / no SQL default | Saved lowercase expected currency; immutable. Example: `eur`. |
| `ProviderAccount` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Saved direct-account identity; immutable. Example: `acct_example`. |
| `LiveMode` | `bool` / `bit` | No | `false` / no SQL default | Saved expected provider mode; immutable. Example: `false`. |
| `ProviderKey` | `string` / `nvarchar(150)` | No | `""` / no SQL default | Stable global unique create-operation key; immutable. Example: `checkout-v1:<A>:create`. |
| `PaymentIntentId` | `string?` / `nvarchar(256)` | Yes | `null` / no SQL default | Real provider identity; null until associated, then cannot be replaced. Example: `null then pi_example65`. |
| `FirstCreateAt` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | First persisted create-call boundary; set once. Example: `2026-10-23T10:00:01Z`. |
| `CreateDeadline` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | First-create time plus 23 hours; set once. Example: `2026-10-24T09:00:01Z`. |
| `LeaseToken` | `Guid?` / `uniqueidentifier` | Yes | `null` / no SQL default | Mutable random preparation fencing token. Example: `worker GUID, then null`. |
| `LeaseUntil` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | Mutable preparation lease end. Example: `2026-10-23T10:02:01Z`. |
| `VerifiedAt` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | Local financial-verification time; set once. Example: `2026-10-23T10:05:00Z`. |
| `VerifiedEventId` | `string?` / `nvarchar(100)` | Yes | `null` / no SQL default | First verified receipt identity; set once, correlation not FK. Example: `evt_example65`. |
| `VerifiedFactsHash` | `string?` / `nvarchar(64)` | Yes | `null` / no SQL default | Hash of curated successful ProviderFacts; set once. Example: `64 uppercase hex characters`. |

<a id="paymentinbox--paymentinbox"></a>

### PaymentInbox · Exact columns

Treat the stored original receipt evidence separately from its processing fields. In `FactsJson` the amount `6500` paired with `eur` means **6500 minor units, or 65 EUR**. The JSON text `null` is a possible value in this nonnullable SQL column.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `long` / `bigint` | No | `0` / IDENTITY(1,1) | SQL-generated durable receipt/work ordering key. Example: `1`. |
| `ProviderAccount` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Signed/configured account context; immutable receipt fact. Example: `acct_example`. |
| `EventId` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Provider receipt identity within account; immutable. Example: `evt_example65`. |
| `EventType` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Signed event classification; immutable. Example: `payment_intent.succeeded`. |
| `ApiVersion` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Signed event API version; immutable. Example: `exact StripeConfiguration.ApiVersion value`. |
| `LiveMode` | `bool` / `bit` | No | `false` / no SQL default | Signed event envelope mode; immutable. Example: `false`. |
| `ReceivedAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Local acceptance time; immutable, not provider event ordering. Example: `2026-10-23T10:05:00Z`. |
| `PayloadHash` | `string` / `nvarchar(64)` | No | `""` / no SQL default | SHA-256 of exact signed raw text; immutable; raw payload absent. Example: `64 uppercase hex characters`. |
| `FactsJson` | `string` / `nvarchar(max)` | No | `""` / no SQL default | Curated ProviderFacts JSON or literal JSON null; immutable. Example: `financial facts for 6500 eur, or null text`. |
| `State` | `string` / `nvarchar(40)` | No | `"Pending"` / no SQL default | Mutable receipt processing classification. Example: `Pending, Processing, Completed, Ignored or Review`. |
| `Reason` | `string?` / `nvarchar(100)` | Yes | `null` / no SQL default | Mutable ignored/review/fault classification. Example: `null or financial_facts_mismatch`. |
| `LeaseToken` | `Guid?` / `uniqueidentifier` | Yes | `null` / no SQL default | Mutable random inbox fencing token. Example: `worker GUID, then null`. |
| `LeaseUntil` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | Mutable inbox claim deadline. Example: `2026-10-23T10:07:00Z`. |
| `DeliveryAttempts` | `int` / `int` | No | `0` / no SQL default | Mutable count of local claims, not webhook HTTP delivery count. Example: `1; 2 after reclaim`. |
| `CompletedAt` | `DateTimeOffset?` / `datetimeoffset` | Yes | `null` / no SQL default | Local worker acknowledgement time; also used for review/ignored completion. Example: `2026-10-23T10:05:02Z`. |

<a id="fulfillmenthandoffs--fulfillmenthandoff"></a>

### FulfillmentHandoffs · Exact columns

The six fields form one immutable instruction. The kind and state strings below are CLR initializers. SQL has no allowed-state constraint for these strings.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Durable handoff identity; immutable. Example: `handoff GUID`. |
| `AttemptId` | `Guid` / `uniqueidentifier` | No | `Guid.Empty` / no SQL default | Required unique attempt FK; immutable. Example: `A`. |
| `OrderId` | `int` / `int` | No | `0` / no SQL default | Required unique order FK; immutable. Example: `123`. |
| `Kind` | `string` / `nvarchar(60)` | No | `"FulfillVerifiedPaymentV1"` / no SQL default | Versioned downstream instruction; immutable. Example: `FulfillVerifiedPaymentV1`. |
| `State` | `string` / `nvarchar(40)` | No | `"BlockedAwaitingA5"` / no SQL default | Blocked contract state; immutable in this implementation. Example: `BlockedAwaitingA5`. |
| `CreatedAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Local financial-commit preparation time; immutable. Example: `2026-10-23T10:05:01Z`. |

<a id="checkoutcontrols--checkoutcontrol"></a>

### CheckoutControls · Exact columns

Only ID 1 is allowed. Other fields reflect the most recent control decision. Revision zero is a seed without an audit entry.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `int` / `int` | No | `1` / no SQL default | Singleton PK; never database-generated; only 1 permitted. Example: `1`. |
| `NewFlowEnabled` | `bool` / `bit` | No | `false` / no SQL default | Mutable SQL rollout flag. Example: `false`. |
| `StartsPaused` | `bool` / `bit` | No | `true` / no SQL default | Mutable SQL emergency pause flag. Example: `true`. |
| `Revision` | `long` / `bigint` | No | `0` / no SQL default | Mutable compare-under-lock version; increments per change. Example: `0 initially, then 1`. |
| `ChangedBy` | `string` / `nvarchar(100)` | No | `"migration"` / no SQL default | Mutable last actor string. Example: `migration, numeric actor or payment-verifier`. |
| `ChangedAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Mutable last-change time. Example: `2026-10-23T00:00:00Z seed`. |

<a id="checkoutcontrolaudits--checkoutcontrolaudit"></a>

### CheckoutControlAudits · Exact columns

Each service change adds a permanent record of its outcome. Actor and reason remain available after the next change updates the singleton.

| Field | CLR / SQL type | SQL null | CLR initializer or initial value / SQL generation | Meaning and example |
| --- | --- | --- | --- | --- |
| `Id` | `long` / `bigint` | No | `0` / IDENTITY(1,1) | SQL-generated append-only audit identity. Example: `1`. |
| `Revision` | `long` / `bigint` | No | `0` / no SQL default | Unique control revision represented by this immutable history row. Example: `1`. |
| `NewFlowEnabled` | `bool` / `bit` | No | `false` / no SQL default | Immutable copy of resulting rollout flag. Example: `false`. |
| `StartsPaused` | `bool` / `bit` | No | `false` / no SQL default | Immutable copy of resulting pause flag. Example: `true`. |
| `Actor` | `string` / `nvarchar(100)` | No | `""` / no SQL default | Immutable change actor string. Example: `42 or payment-verifier`. |
| `Reason` | `string` / `nvarchar(250)` | No | `""` / no SQL default | Immutable human/automatic reason. Example: `financial_facts_mismatch`. |
| `ChangedAt` | `DateTimeOffset` / `datetimeoffset` | No | `default(DateTimeOffset)` / no SQL default | Immutable local change time. Example: `2026-10-23T10:05:01Z`. |

### Primary keys and deletes

The six primary keys are `PK_CheckoutSessions`, `PK_CheckoutPaymentAttempts`, `PK_PaymentInbox`, `PK_FulfillmentHandoffs`, `PK_CheckoutControls` and `PK_CheckoutControlAudits`. Receipt/audit IDs use SQL `bigint IDENTITY(1,1)`. Session, attempt and handoff use GUIDs. SQL never generates the control ID.

| Exact added foreign key | Child → parent key | Optional? / delete action |
| --- | --- | --- |
| `FK_CheckoutSessions_Orders_OrderId` | `CheckoutSessions.OrderId` → `Orders.Id` | Nullable / Restrict |
| `FK_CheckoutPaymentAttempts_CheckoutSessions_CheckoutId` | `CheckoutPaymentAttempts.CheckoutId` → `CheckoutSessions.Id` | Required / Restrict |
| `FK_Orders_CheckoutPaymentAttempts_CheckoutAttemptId` | `Orders.CheckoutAttemptId` → `CheckoutPaymentAttempts.Id` | Nullable / Restrict |
| `FK_InventoryReservations_CheckoutPaymentAttempts_CheckoutAttemptId` | `InventoryReservations.CheckoutAttemptId` → `CheckoutPaymentAttempts.Id` | Nullable / Restrict |
| `FK_FulfillmentHandoffs_CheckoutPaymentAttempts_AttemptId` | `FulfillmentHandoffs.AttemptId` → `CheckoutPaymentAttempts.Id` | Required / Restrict |
| `FK_FulfillmentHandoffs_Orders_OrderId` | `FulfillmentHandoffs.OrderId` → `Orders.Id` | Required / Restrict |

All six new foreign keys specify `Restrict`. The retained generated SQL uses `ON DELETE NO ACTION`, so a parent deletion cannot cascade away linked evidence. That alone cannot stop someone editing business fields or deleting an unreferenced row. There are no additional user, provider, event, audit-control or JSON-purchase foreign keys.

<a id="every-added-index"></a>

### Every added index

| Exact index name | Columns and uniqueness | Purpose/filter |
| --- | --- | --- |
| `IX_CheckoutSessions_OwnerId_RequestKey` | `(OwnerId,RequestKey)`, unique | One logical start per owner/key. No filter. |
| `IX_CheckoutSessions_OrderId` | `OrderId`, unique | At most one checkout per linked order; `[OrderId] IS NOT NULL`. |
| `IX_CheckoutSessions_State_ExpiresAt` | `(State,ExpiresAt)`, nonunique | Lifecycle/expiry scan. |
| `IX_CheckoutPaymentAttempts_CheckoutId` | `CheckoutId`, unique | Version 1 allows one attempt per session. |
| `IX_CheckoutPaymentAttempts_ProviderKey` | `ProviderKey`, unique | Stable create-operation identity, globally unique within this table rather than account-qualified. |
| `IX_CheckoutPaymentAttempts_ProviderAccount_LiveMode_PaymentIntentId` | `(ProviderAccount,LiveMode,PaymentIntentId)`, unique | One local association in that provider context; `[PaymentIntentId] IS NOT NULL`. |
| `IX_PaymentInbox_ProviderAccount_EventId` | `(ProviderAccount,EventId)`, unique | Receipt uniqueness; mode is stored/checked but is not part of this index. |
| `IX_PaymentInbox_State_LeaseUntil` | `(State,LeaseUntil)`, nonunique | Claim/reclaim scan. |
| `IX_FulfillmentHandoffs_AttemptId` | `AttemptId`, unique | At most one handoff per attempt. |
| `IX_FulfillmentHandoffs_OrderId` | `OrderId`, unique | At most one handoff per order. |
| `IX_CheckoutControlAudits_Revision` | `Revision`, unique | One audit row per recorded control revision. |
| `IX_Orders_CheckoutAttemptId` | `CheckoutAttemptId`, unique | At most one order per attempt; `[CheckoutAttemptId] IS NOT NULL`. |
| `IX_InventoryReservations_CheckoutAttemptId_ProductVariantId` | `(CheckoutAttemptId,ProductVariantId)`, unique | One saved hold per attempt/variant, regardless of hold state; `[CheckoutAttemptId] IS NOT NULL`. |

There are 13 added indexes, 11 unique and two nonunique. The filters let multiple legacy rows keep null links. The attempt-plus-variant index covers a released hold too, since its filter only checks the presence of the attempt link. No separate unique index covers `LeaseToken`. No index by itself proves financial completion.

### New check constraints

| Added check | Exact expression | Meaning |
| --- | --- | --- |
| `CK_Checkout_Version` | `[FlowVersion] = 1` | Only the implemented session flow version. |
| `CK_CheckoutAttempt_Amount` | `[AmountMinor] > 0 AND [AmountMinor] <= 99999999` | Positive bounded expected minor amount. |
| `CK_CheckoutControl_Singleton` | `[Id] = 1` | Only singleton control key 1. |

SQL also enforces column lengths and nullability. It does not check every state string, hash format, JSON shape, email identity, amount/currency match, circular order/checkout agreement or stock backing. It has no trigger that performs `BoundAsync`. The earlier order-money constraint remains in force. It is not one of the three additions above.

<a id="exact-tracked-write-immutability-sets"></a>

### Exact tracked-write guards

| Entity | Immutable after insert through guarded tracked saves | Set-once/progress fields |
| --- | --- | --- |
| `CheckoutSession` | `OwnerId`, `BuyerEmail`, `RequestKey`, `RequestHash`, `PurchaseJson`, `PurchaseHash`, `FlowVersion`, `CreatedAt`, `ExpiresAt` | `State`, `ReviewReason`, `OrderId` track workflow. Primary key identity follows EF key rules. Deletion rejected. |
| `CheckoutPaymentAttempt` | `CheckoutId`, `AmountMinor`, `Currency`, `ProviderAccount`, `LiveMode`, `ProviderKey` | Once nonnull: `PaymentIntentId`, `FirstCreateAt`, `CreateDeadline`, `VerifiedAt`, `VerifiedEventId`, `VerifiedFactsHash` cannot change/clear. `LeaseToken`, `LeaseUntil` mutable. Deletion rejected. |
| `PaymentInbox` | `ProviderAccount`, `EventId`, `EventType`, `ApiVersion`, `LiveMode`, `ReceivedAt`, `PayloadHash`, `FactsJson` | `State`, `Reason`, `LeaseToken`, `LeaseUntil`, `DeliveryAttempts`, `CompletedAt` mutable. Deletion rejected. |
| `FulfillmentHandoff`, `CheckoutControlAudit` | Every tracked modification and deletion rejected | No current mutable processing contract. |
| `CheckoutControl` | Singleton/check constraints; no new snapshot guard preventing ordinary field edits | Service controls locking/revision/audit policy. Direct context/SQL writers are not automatically turned into audited service calls. |
| Existing `Order` | Added immutable `PaymentFlowVersion`, `CheckoutAttemptId`; existing money fields remain protected | Status can change through authorized protocol; deeper order/item/address/provider consistency is checked by `BoundAsync`. |

<a id="migration-preservation-and-evidence"></a>

### What the generated schema preserves

The generated Designer and model snapshot describe the same six new entities, 62 fields, three additions to existing tables, six new foreign keys, 13 indexes and three new checks. `Up` expands the schema and seeds closed controls. Existing orders receive version 0 and keep null new associations. There is no price backfill, event import, legacy payment adoption or seeded audit revision 0. Generated `Down` is a structural inverse. For financial rollback, preserve the evidence instead. See the [original upgrade and fresh-database checks](#what-the-recorded-full-run-established).

<a id="appendix-f-types-and-members"></a>

## Appendix F · Types and members reference

“Added” and “modified” compare the documented commits with their parents. The separate working-tree route fix is identified explicitly. There is no new production enum for checkout, inbox or handoff states. The code uses strings for those states and reuses the order/inventory enums.

### Added production types and dependencies

The six simple entities declare 62 properties in total. The [SQL dictionary](#appendix-c-complete-database-reference) gives every field. A public CLR setter alone does not grant permission to replace a tracked value.

| Type | Layer and own dependencies/state | Responsibility and detailed location |
| --- | --- | --- |
| `CheckoutSession` | Domain; no constructor dependencies or base entity. Own 13 properties are listed in the [database reference](#checkoutsessions--checkoutsession). | Immutable purchase/request identity plus mutable readiness/lifecycle/order link. [Source][b-records]. |
| `CheckoutPaymentAttempt` | Domain; no constructor dependencies or base entity. Own 15 properties are listed [below](#checkoutpaymentattempts--checkoutpaymentattempt). | Expected financial agreement, provider association, lease and verified evidence. [Source][b-records]. |
| `PaymentInbox` | Domain; no constructor dependencies or base entity. Own 15 properties are listed [below](#paymentinbox--paymentinbox). | Signed receipt evidence plus claim/classification progress. [Source][b-records]. |
| `FulfillmentHandoff` | Domain; no constructor dependencies. Six immutable properties in [database reference](#fulfillmenthandoffs--fulfillmenthandoff). | Unique blocked downstream contract. [Source][b-records]. |
| `CheckoutControl` | Domain; no constructor dependencies. Six properties in [database reference](#checkoutcontrols--checkoutcontrol). | Authoritative singleton rollout/pause/revision. [Source][b-records]. |
| `CheckoutControlAudit` | Domain; no constructor dependencies. Seven immutable properties in [database reference](#checkoutcontrolaudits--checkoutcontrolaudit). | Append-only change history. [Source][b-records]. |
| `CheckoutPaymentOptions` | Infrastructure contract; `ExpectedAccountId`, `SecretKey`, `WebhookSecret` are strings initialized empty; `LiveMode`, `AllowIsolatedTestConfirmation` are bools initialized false. | Bound from `CheckoutPayment`; all options are covered in [local configuration](#configuration-reference). [Source][b-protocol]. |
| `CheckoutLineInput`, `CheckoutStart` | Infrastructure positional records; fields below; no service dependencies. | Untrusted requested purchase. [Source][b-protocol]. |
| `PurchaseLine`, `PurchaseSnapshot` | Infrastructure positional records; fields below. | Saved authoritative purchase JSON. [Source][b-protocol]. |
| `CheckoutView`, `ConfirmationView` | Infrastructure positional records; fields below. | Browser-safe status/money and separately controlled secret response. [Source][b-protocol]. |
| `ControlUpdate` | Infrastructure positional record; fields below. | Expected revision, desired flags and reason. [Source][b-protocol]. |
| `ProviderRequest`, `ProviderFacts`, `ProviderPayment` | Infrastructure positional records; fields below. | Stable adapter request, curated observations, transient secret. [Source][b-protocol]. |
| `ICheckoutProvider` | Infrastructure interface; no own fields. Two methods below. | Small create/retrieve boundary used by orchestration and test doubles. [Source][b-protocol]. |
| `CheckoutProblem` | Infrastructure exception; primary constructor `(int status,string code)`; read-only `Status:int` and `Code:string`; base exception message is the code. | Carries intentional HTTP/business rejection through controller wrappers. [Source][b-protocol]. |
| `CheckoutProtocol` | Infrastructure static helper; no fields or constructor. | JSON/hash/parse/money/input-normalization methods below. [Source][b-protocol]. |
| `StripeCheckoutProvider` | Infrastructure adapter; constructor `IOptions<CheckoutPaymentOptions>`; private readonly `settings`. | Creates checked scoped clients and maps provider objects. [Source][b-provider]. |
| `CheckoutService` | Infrastructure orchestration; constructor `ShopDbContext db`, `ICheckoutProvider provider`, `TimeProvider clock`, `IOptions<CheckoutPaymentOptions> options`, `IOptions<SellerProfileOptions> seller`. Own `Now` reads injected UTC clock; readonly `settings=options.Value`. | All checkout/control/hold transitions. Collaborates with existing order snapshots, variants and inventory. [Source][b-service]. |
| `CheckoutInboxService` | Infrastructure messaging; constructor `ShopDbContext db`, `CheckoutService checkout`, `IOptions<CheckoutPaymentOptions> options`, `TimeProvider clock`; private `Now` getter. | Signed intake, durable claim/apply/ack phases. [Source][b-inbox]. |
| `CheckoutMaintenance` | Infrastructure job; constructor context, checkout service, inbox service, clock; no separately declared state fields. | Bounded SQL polling, expiry and preparation recovery. [Source][b-maintenance]. |
| `CheckoutController` | API; constructor checkout service and context; private owner getter and `Run` wrapper. | Authenticated checkout and privileged control/audit endpoints. [Source][b-controller]. |
| `CheckoutConfiguration` | Infrastructure/EF; no constructor dependencies or fields. Implements six `IEntityTypeConfiguration<T>` interfaces. | Six `Configure` overloads establish the [schema reference](#appendix-c-complete-database-reference). [Source][b-config]. |
| `A4_DurableCheckout` | Infrastructure migration partial class; no business state or service dependencies. | `Up`, generated target model and generated `Down`; see migration metadata below. Exact historical identifier retained. [Migration][b-migration], [Designer][b-designer]. |
| `CheckoutInput`, frontend `CheckoutView`, `CheckoutConfirmation` | TypeScript interfaces; no runtime constructor. | New client contracts in [model reference](#frontend-models-and-service-members). [Source][f-model]. |

<a id="record-fields-and-contract-helpers"></a>

### DTOs, internal records and helpers

Start with `CheckoutStart` for browser input, `PurchaseSnapshot` for the server-priced agreement, `ProviderRequest` for what leaves the server, and `ProviderFacts` for what comes back. These positional records declare public init properties from their constructor parameters. They have no hidden service dependencies or workflow methods. The type names in this table use exact CLR casing. HTTP serialization supplies the camelCase names.

| Record | Every own field and its meaning |
| --- | --- |
| `CheckoutLineInput` | `ProductId:int` identifies requested product; `ProductVariantId:int?` optionally selects a variant; `Quantity:int` is requested units. |
| `CheckoutStart` | `RequestKey:Guid` logical start; `BasketId:string?` correlation; `DeliveryMethodId:int` selected delivery; `ShipToAddress:Address` requested shipping address; `Lines:CheckoutLineInput[]` requested items. |
| `PurchaseLine` | `ProductId:int`, `VariantId:int` resolved identities; `Quantity:int`; `UnitPrice:decimal` server price; `Name:string`, `PictureUrl:string` saved product display; `Sku:string`; `Description:string?` saved variant description; `AttributesJson:string?` saved structured attribute display. |
| `PurchaseSnapshot` | `Version:int` format/version 1; `DeliveryMethodId:int`, `DeliveryName:string` saved delivery identity/display; `Address:Address`; `Lines:PurchaseLine[]`; `Subtotal:decimal`, `Shipping:decimal`, `Total:decimal`, `Currency:string` authoritative agreement. |
| `CheckoutView` | `Id:Guid`, `AttemptId:Guid`, `State:string`, `OrderId:int?`, `ExpiresAt:DateTimeOffset`, `Subtotal:decimal`, `Shipping:decimal`, `Total:decimal`, `Currency:string`, `ReviewReason:string?`; the complete owner-visible view. |
| `ConfirmationView` | `Checkout:CheckoutView` current status; `ClientSecret:string?` temporary provider authority, released only by confirmation checks. |
| `ControlUpdate` | `Revision:long` expected version; `NewFlowEnabled:bool`, `StartsPaused:bool` desired SQL flags; `Reason:string` required audit explanation. |
| `ProviderRequest` | `CheckoutId:Guid`, `AttemptId:Guid`, `PurchaseHash:string` binding metadata; `AmountMinor:long`, `Currency:string` expected money; `Account:string`, `LiveMode:bool` saved provider context; `IdempotencyKey:string` stable create-operation identity. |
| `ProviderFacts` | `PaymentIntentId:string`, `Status:string`, `Amount:long`, `AmountReceived:long`, `Currency:string`, `LiveMode:bool`, `Account:string`; metadata strings `CheckoutId`, `AttemptId`, `Version`, `PurchaseHash`. No event ID, customer data or secret. |
| `ProviderPayment` | `Facts:ProviderFacts` curated observation; `ClientSecret:string?` transient retrieval/create result. |

| Helper/member | Caller, action, result and failure behavior |
| --- | --- |
| `CheckoutProtocol.Json<T>(T value)` | Orchestration/inbox use default `JsonSerializer.Serialize`; produces exact internal evidence text. HTTP serializer options do not automatically apply. |
| `Hash(string value)` | SHA-256 over UTF-8, uppercase hex; used for request, purchase, payload and verified facts comparisons. Not encryption or a signature. |
| `Parse<T>(string json)` | Reads saved purchase/facts. Throws on malformed JSON or missing/null evidence rather than inventing an empty purchase. |
| `Minor(decimal total,string currency)` | Quote, expected-attempt creation and binding use supported two-decimal conversion/limits; returns `long` or 422 problem. |
| `Normalize(CheckoutStart input)` | `StartAsync` validates, trims, aggregates and orders input; returns a record copy. No price authority comes from this input. |
| `ICheckoutProvider.CreateAsync(ProviderRequest request,CancellationToken ct)` | Preparation calls outside SQL using immutable parameters/key; returns facts and optional secret, may fail with an uncertain remote outcome. |
| `ICheckoutProvider.RetrieveAsync(string paymentIntentId,CancellationToken ct)` | Preparation recovery/confirmation retrieve a known identity outside SQL. There is no update/reprice/refund/cancel method in this interface. |

<a id="backend-service-method-reference"></a>

### Backend methods

Public checkout operations accept an optional `CancellationToken ct=default`. A cancellation token lets the caller signal that work should stop. Internal transaction, binding and release helpers receive the token explicitly. Do not equate cancellation of a local HTTP request with cancellation of a Stripe payment. Follow [preparation](#preparation-before-confirmation), [holds](#all-stock-holds-and-the-order-become-ready-together) and [confirmation](#confirmation-is-a-controlled-release-of-authority) for the call order.

| `CheckoutService` member | Caller → result; checks and failure/concurrency role |
| --- | --- |
| `BeginAsync(ct)` internal | Service/inbox transitions → `(IDbContextTransaction Transaction,CheckoutControl Control)`. Clear tracking; require SQL Server; begin transaction and lock singleton; dispose on acquisition failure. Caller owns disposal/commit. |
| `LockedSessionAsync(Guid id,ct)` internal | Mutating transitions → locked session or 404. Uses parameterized `FromSqlInterpolated` with `UPDLOCK,HOLDLOCK`. Does not itself check owner; callers do that where needed. |
| `Admit(CheckoutControl control)` private | Browser start/resume/confirmation → no result or 503. Checks SQL flags plus isolated test release restrictions. It cannot revoke an issued secret. |
| `Own(CheckoutSession session,int owner)` private static | Owner-sensitive transitions → no result or 404; hides another owner's identity. |
| `StartAsync(int owner,CheckoutStart raw,ct)` | Controller start → current/prepared `CheckoutView`. Normalize/hash; locked admission; reuse exact owner/key or validate buyer and quote once; commit session/attempt; prepare. No secret response. |
| `QuoteAsync(CheckoutStart input,ct)` private | New start → immutable `PurchaseSnapshot`. Resolve active product/one tracked variant, stock and money; capture localized attributes; merge/sort resolved variants; validate currency/minor amount. Called inside initial SQL transaction. |
| `PrepareAsync(int owner,Guid id,ct,bool recovery=false)` | Start/resume/job → `CheckoutView`. Admission/owner unless internal recovery; claim durable lease/window; provider call outside SQL; fenced association commit; atomic readiness; uncertainty/review/expiry handling. No secret release. |
| `StatusAsync(int owner,Guid id,ct)` | Controller status → owner-filtered persisted view using no-tracking queries. No provider call/admission/state mutation; concurrent transitions can occur between its separate reads. |
| `ConfirmationAsync(int owner,Guid id,ct)` | Controller confirmation → `ConfirmationView`. Two guarded local reads around external retrieve; compare provider facts and full binding; return secret, response-only verifying view, review/no secret or rejection. |
| `Matches(CheckoutSession s,CheckoutPaymentAttempt a,ProviderFacts f,bool captured)` internal static | Preparation/confirmation/inbox → boolean. Compares expected money/context/metadata, optional known ID and, for capture, succeeded status/received amount. No SQL or mutation itself. |
| `BoundAsync(CheckoutSession s,CheckoutPaymentAttempt a,ct)` internal | Confirmation/first successful apply → boolean. Checks saved hash/version, complete pending order money/address/lines/delivery/owner association, active unexpired exact holds and backing counters. No repricing. |
| `Review(CheckoutSession session,CheckoutControl control,string reason)` internal | Provider/financial mismatch → session reason and shared pause. Leaves `PaymentVerified` state intact. Caller saves in its transaction. |
| `Pause(CheckoutControl c,string reason)` internal | Review/intake conflicts → paused flag, incremented revision, actor/time and added audit row. Does not save/commit itself. |
| `View(CheckoutSession s,CheckoutPaymentAttempt a)` internal static | Status/result paths → view parsed from saved purchase; does not query Stripe or infer payment from a browser callback. |
| `CancelAsync(int owner,Guid id,ct)` | Controller cancel → view. Lock/owner; release unverified holds once, mark cancelled, clear lease; verified state unchanged. Available under pause; no remote cancellation. |
| `ReleaseAsync(CheckoutPaymentAttempt a,ct)` internal | Cancel/expiry → pending local release writes. Return if verified; sorted active holds; conditional decrement, Released state and ledger. Counter mismatch throws so enclosing transaction rolls back. |
| `ExpireAsync(Guid id,ct)` | Maintenance → no view. Lock; when lifetime elapsed and unverified, release; change preparing/ready to expired; save/commit. Verified holds remain. |
| `UpdateControlAsync(int actor,ControlUpdate input,ct)` | Privileged controller → updated control. Validate reason, compare revision under lock, update flags/metadata and append audit atomically. Does not bypass release policy. |

| Other new class/member | Caller, dependencies and ordered mechanism |
| --- | --- |
| `StripeCheckoutProvider.ClientAsync(ct)` private | Create/retrieve → new `StripeClient`. Test-mode/key/account-prefix checks, real account lookup, exact account match; failures prevent provider work in that context. |
| `StripeCheckoutProvider.CreateAsync(request,ct)` | Preparation → mapped payment. After client/account check, verify saved request context, create automatic card intent with fixed money/metadata/key; outside SQL. |
| `StripeCheckoutProvider.RetrieveAsync(paymentIntentId,ct)` | Preparation/confirmation → mapped known payment via scoped checked client; no update. |
| `StripeCheckoutProvider.Map(PaymentIntent intent,string account)` static | Adapter/intake → curated `ProviderFacts`; missing metadata empty; account comes from checked/signed endpoint context. |
| `CheckoutInboxService.ReceiveAsync(string raw,string signature,ct)` | Webhook → durable receipt or problem. Verify raw signature; curate facts/context; unique identity/hash conflict handling; commit before returning. Does not process financial success inline. |
| `CheckoutInboxService.ClaimAsync(ct)` | `ProcessOneAsync`/tests → nullable `(long Id,Guid Token)`. Shared lock; oldest claimable row; new two-minute lease/token and incremented claim count. |
| `CheckoutInboxService.ApplyAsync(long id,Guid token,ct)` | Worker → no view. Require current claim; classify type/missing/unmatched/context; compare financial and local evidence; commit verification/handoff or reason. Does not acknowledge processing state. |
| `CheckoutInboxService.AcknowledgeAsync(long id,Guid token,ct)` | Worker → no view. Current token/lease only; Completed/Ignored/Review, local completion time, clear lease and commit. |
| `CheckoutInboxService.ProcessOneAsync(ct)` | Maintenance → bool indicating a claim was available. Sequential claim/apply/ack; exceptions propagate and leave durable retry state. |
| `CheckoutMaintenance.RunAsync()` | Hangfire recurring job → task. Up to 100 inbox rows, 100 expiries, 50 preparation recoveries. No cancellation argument, per-row exception isolation or custom backoff; relies on durable selection/leases across runs. |
| `CheckoutController.Owner` private getter | Actions → positive numeric name-identifier claim or 401. No owner ID is accepted from the request body. |
| `CheckoutController.Run(Func<Task<object>> action)` private | All checkout/control/audit actions → 200 result, intentional status/code, or temporary 503; aborted requests are not converted by its general catch. |
| `CheckoutController.Start`, `Status`, `Resume`, `Confirmation`, `Cancel` | Route actions delegate to the corresponding owner service methods; [endpoint reference](#api-reference) covers inputs/results. |
| `CheckoutController.Control(CancellationToken)` / `Control(ControlUpdate,CancellationToken)` | SuperAdmin actions read SQL singleton or call audited control update; overloads map GET/PUT. |
| `CheckoutController.Audit(CancellationToken)` | SuperAdmin action returns exactly the aggregates listed in the API reference; direct read-only context queries, no provider scan/replay. |
| `CheckoutConfiguration.Configure(EntityTypeBuilder<CheckoutSession>)` | EF assembly-discovered configuration → session table/key/lengths, version check, owner/key and optional-order uniqueness, state/expiry index, restricted order FK. |
| `Configure(EntityTypeBuilder<CheckoutPaymentAttempt>)` | EF → amount check, unique session/provider-operation/provider-context identity, lengths and restricted session FK. |
| `Configure(EntityTypeBuilder<PaymentInbox>)` | EF → durable receipt identity uniqueness, lengths and state/lease scan index. No attempt FK. |
| `Configure(EntityTypeBuilder<FulfillmentHandoff>)` | EF → unique attempt/order and restricted FKs, kind/state lengths. No consumer state machine. |
| `Configure(EntityTypeBuilder<CheckoutControl>)` | EF → singleton check, never-generated ID and explicit disabled/paused seed. |
| `Configure(EntityTypeBuilder<CheckoutControlAudit>)` | EF → unique revision and actor/reason lengths. No control FK. |
| `A4_DurableCheckout.Up(MigrationBuilder)` | EF migration runner → additive schema, indexes/FKs/checks and seed. No legacy adoption/backfill. |
| `A4_DurableCheckout.Down(MigrationBuilder)` | Generated inverse schema metadata; would remove the expansion and evidence tables. It is not a compatible operational rollback and is not executed/recommended here. |
| Designer `BuildTargetModel(ModelBuilder)` | Generated target model for this migration. Captures exact schema metadata; no independent checkout business method. |

<a id="modified-backend-types-and-integration-members"></a>

### Existing backend types that changed

No checkout-specific application DTO mapper was added. The service/controller construct the new records directly and use existing HTTP serialization. Existing `OrderItem`, `ProductItemOrdered`, `Address` and `VariantSnapshotBuilder` supply purchase details. Import, byte-order mark and comment edits do not add payment behavior.

| Modified type/member | What changed and why it matters |
| --- | --- |
| `Order.PaymentFlowVersion`, `Order.CheckoutAttemptId` | Added public virtual int/nullable GUID. Legacy marker defaults to 0 in SQL; new service writes 1 and attempt ID. Existing constructor, `CaptureMoneySnapshot`, `HasCompleteMoneySnapshot`, `GetTotal` supply saved-money context and are reused, not reimplemented. [Source][b-order]. |
| `InventoryReservation.CheckoutAttemptId` | Added nullable GUID identifying new-flow hold ownership; legacy holds remain null. Existing variant, quantity, provider ID, expiry and status still describe the hold. [Source][b-hold]. |
| `ShopDbContext.CheckoutSessions`, `CheckoutPaymentAttempts`, `PaymentInbox`, `FulfillmentHandoffs`, `CheckoutControls`, `CheckoutControlAudits` | Six new `DbSet` accessors. New code uses the concrete context rather than adding corresponding sets to `IShopDbContext`. [Source][b-db]. |
| `ShopDbContext.OnModelCreating` | Adds order-attempt restricted FK, filtered unique index and version default after existing assembly configuration discovery. |
| `SaveChanges`, `SaveChangesAsync(CancellationToken)` | Add checkout evidence guard before retained order guard/timestamps. Neither is a new SQL trigger. |
| `ValidateCheckoutSnapshots` | New private helper covers the precise immutable/set-once/append-only fields listed in the [database reference](#appendix-c-complete-database-reference). Rejects tracked deletion of evidence and all audit/handoff edits. |
| `ValidateOrderMoneySnapshots` | Adds immutability of payment flow version/attempt link while retaining existing money checks. Unrelated `UpdateTimestamps` and `IShopDbContext.Set` are unchanged. |
| `InventoryReservationConfiguration.Configure` | Adds restricted attempt FK plus unique `(CheckoutAttemptId,ProductVariantId)` for nonnull attempts. Existing provider/status and status/expiry scan indexes, status conversion and variant FK remain. [Source][b-hold-config]. |
| `BasketController.GetBasketById`, `UpdateBasket` | Null provider ID/secret before returning or persisting mapped basket input. `ToEntity` still maps the basket; the explicit clearing changes authority. Delete is unchanged. [Source][b-basket]. |
| `OrdersController.CreateOrder` | Returns retired-route 409 without old creation call. Order history, delivery methods and invoice retrieval still use existing services. Constructor dependencies stay. [Source][b-orders]. |
| `PaymentsController.CreateOrUpdatePaymentIntent` | Returns retired-route 409 without old preparation call; existing `IPaymentService` constructor remains. [Source][b-payments]. |
| `PaymentsController.StripeWebhook` | Adds injected inbox and cancellation token, 1 MiB limit, raw reading, durable receive, explicit empty 200/Problem Details. No old inline fulfillment call. |
| `ApplicationServiceExtensions.AddApplicationServices` | Binds `CheckoutPaymentOptions` from `CheckoutPayment`, registers singleton `TimeProvider.System`, scoped `ICheckoutProvider`→`StripeCheckoutProvider`, `CheckoutService`, `CheckoutInboxService`, `CheckoutMaintenance`. Other application registrations remain. [Source][b-di]. |
| `Program.ConfigureServices` | Adds recurring `durable-checkout-recovery` within existing Hangfire setup. Retains server/storage, HTTP camelCase/enum/reference handling, old sweeps and host migration/seeding behavior. [Source][b-program]. |
| `InventoryService.DeductForOrderAsync` | Adds early version-1 failure; its legacy matching hold filter excludes attempt-linked rows. [Source][b-inventory]. |
| `ReleaseIntentReservationsAsync`, `ReleaseExpiredReservationsAsync`, `GetActiveReservedQuantityAsync` | Add null-attempt filters so old release/expiry/count logic cannot operate on new holds. Other existing reserve/movement helpers remain legacy behavior. |
| `InvoiceService.CreateInvoiceForOrderAsync` | After existing-invoice lookup, rejects new version-1 issuance. Existing invoice reading is not blocked. [Source][b-invoice]. |
| `InvoiceService.ReconcileMissingInvoicesAsync` | Selects paid orders only with `PaymentFlowVersion==0`, protecting blocked new handoffs. Existing invoice allocation/rendering/email code is not a new consumer. |
| `PaymentService` constructor/fields | Stops retaining HTTP context, invoice service and legacy webhook secret after removing unsafe inline completion; compatibility constructor parameters remain. [Source][b-legacy-payment]. |
| `UpdateOrderPaymentFailedAsync`, `UpdateOrderPaymentSucceededAsync`, `HandleStripeWebhookAsync` | Fail closed with failed operation results; no provider-ID-only financial/status/stock/invoice authority. |
| Removed `UpdateOrderPaymentStatusByPaymentIntentIdAsync`, `VerifyPaidAmountMatchesOrder` | Deletes old status-before-check/inline downstream flow and merely diagnostic amount comparison. Retained legacy preparation helpers are not the new protocol. |
| `ShopDbContextModelSnapshot.BuildModel` | Generated model expanded with six entities, three columns, relationships, indexes and seed. Shared with generated Designer; not an independent runtime algorithm. [Source][b-snapshot]. |

<a id="frontend-models-and-service-members"></a>

### Angular models and checkout service methods

The frontend requires a basket ID where the backend permits null. Its state union includes the response-only `Verifying`. Read each model in the context of the endpoint that supplies it.

| Type/member | Contract and responsibility |
| --- | --- |
| `CheckoutInput` added interface | `basketId:string`, `deliveryMethodId:number`, `shipToAddress:IAddress`, `lines:{productId:number;productVariantId?:number;quantity:number}[]`. Frontend basket ID is required even though backend accepts null. |
| Frontend `CheckoutView` added interface | `id`, `attemptId`, `expiresAt`, `currency` strings; `orderId:number\|null`; numeric `subtotal`, `shipping`, `total`; `reviewReason:string\|null`; state union `Preparing`/`Ready`/`Verifying`/`PaymentVerified`/`ReviewRequired`/`Expired`/`Cancelled`. `Verifying` allows the confirmation response-only state. |
| `CheckoutConfirmation` added interface | `checkout:CheckoutView`, `clientSecret:string\|null`; frontend name differs from backend `ConfirmationView`, while JSON shape matches. |
| Angular `CheckoutService` modified type | Injected `http`, `account`, `baskets`, `router`; readonly `baseUrl=environment.apiUrl`. Existing delivery lookup retained; old `createOrder` removed in favor of durable operations. [Source][f-service]. |
| `getDeliveryMethods()` | Existing observable GET/sort/error behavior retained, with route `orders/deliveryMethods`; not provider preparation. |
| `storageKey()` private async | Reads one current user, requires email/token, returns owner-scoped key; throws before storage/network if absent. |
| `prepareCheckout(input)` | Sorts input, compares saved fingerprint, persists new/reused identity before HTTP, starts/resumes and stores returned ID. Returns observable view. |
| `read(key)` private | Reads/parses local storage; checks key/fingerprint strings; returns identity or null, throws on invalid saved data. |
| `retainedStatus()` | Known ID → `status`; unknown ID/no record → null. No automatic confirmation/start. |
| `status(id)` | GET saved state; verified response asynchronously initiates guarded cleanup; swallows cleanup rejection only, not status HTTP errors. |
| `finishVerified(id)` private async | Match owner/checkout and original basket/lines; await matching basket delete; remove same identity on completion/preserved changed basket. Failed deletion retains entry. |
| `resumeSavedCheckout()` | Explicit original-input/key replay or ID resume; retain returned ID. No Stripe call. |
| `confirmation(id)` | POST confirmation authorization; returns `CheckoutConfirmation`. Does not itself invoke Stripe. |
| `cancelSavedCheckout()` | Reject unknown server identity; POST known cancellation; remove identity only on `Cancelled`. |

<a id="modified-frontend-components-and-templates"></a>

### Angular components and templates

The review, payment and status pages make different decisions. Review advances the stepper. Payment sequences the calls. The status page displays what the server can prove.

| Type/member | Complete behavior-relevant reference |
| --- | --- |
| `CheckoutPaymentComponent` dependencies | Retains required `checkoutForm` input; number/expiry/CVC `viewChild` references; Stripe instance/elements, `cardErrors`, bound `cardHandler`; injected basket/checkout/notification/router/theme/injector/document. New checkout/status signals, polling subscription and destroyed flag replace order-creation assumptions. [Source][f-payment]. |
| `cardNumberValid`, `cardExpiryValid`, `cardCvcValid`, `loading` | Reactive validity/action state; paired with `checkout:signal<CheckoutView\|null>` and `statusMessage:signal<string>`. These are UI state, not persisted money. |
| `ngOnInit` | Restore known status; display/poll preparing/ready; report unavailable without discarding identity. |
| `ngAfterViewInit`, `buildStripeElementStyle`, `resolveThemeColor` | Existing Elements setup/theme behavior retained; mount three provider-owned elements, use resolved CSS colors via a temporary probe and reactive theme effect. No readiness authority. |
| `ngOnDestroy` | Set destroyed flag, unsubscribe polling, destroy all card Elements with cleanup exception handling. |
| `submitOrder` | Loading guard; explicit input; sequential prepare→authorize→Stripe→server status; destroyed checks; state/error messages; finally reset loading. |
| `pollStatus` private | Replace subscription, bounded timer/exhaustMap HTTP polling, preserve uncertainty on error. |
| `acceptStatus` private | Set view/message, stop terminal polling, request navigation only after server `PaymentVerified`; the corrected query-based route and its tests are described above. |
| `resumeSavedCheckout`, `cancelSavedCheckout` | Explicit action/loading/error handling; neither automatically confirms. Cancelled view clears component checkout signal. |
| `onChange` | Provider element completion/error → validity signals/cardErrors. |
| `isActivatedSubmitButton` | Returns disabled condition despite method name: loading, terminal/review state, invalid payment form or incomplete card fields. |
| Payment HTML | Existing form/Elements mounts and submit binding; new live status, saved total, explicit resume/cancel and local-cancellation notice. Raw interpolation shows total/currency; no secret is rendered. [Source][f-payment-html]. |
| `CheckoutReviewComponent.ngOnInit`, `ngOnDestroy` | Basket signal subscription now follows destroy subject. Existing stepper/account/dialog/translation/currency dependencies remain. [Source][f-review]. |
| `CheckoutReviewComponent.createPaymentIntent` | Existing name/template binding; refresh/confirmed-email check now only advances stepper or shows dialog; no provider preparation. |
| `CheckoutSuccessComponent` state/dependencies | `checkout` and `message` signals; injected route/service and optional subscription. Existing constructor-style dependencies/claimed router order were replaced. [Source][f-success]. |
| `ngOnInit`, `refresh`, `ngOnDestroy` | Initial/manual server query from checkout query parameter; verified/review/unavailable messages; unsubscribe lifecycle. No router-state financial authority. |
| Success HTML | Payment status live region, manual refresh and server order link; no unconditional success claim. [Source][f-success-html]. |
| `CHECKOUT_ROUTES` | Modified locally: remove only the obsolete success guard import/binding; the status component handles query identity and server status. Production parent authentication is retained. [Current route/source note][f-routes]. |
| Existing `successMatchGuard` | Unchanged legacy helper, no longer registered on the status route. It is not the current status access rule. [Retained helper][f-guard]. |

<a id="appendix-d-implementation-coverage-matrix"></a>

## Changed-file coverage

The source inventory covers 26 backend files and 14 frontend files across the implementation and local routing correction. That is **31 production files and nine test files**. The generated migration, Designer and EF model snapshot are listed separately so you can find their metadata without mistaking generated methods for checkout logic.

| Repository / exact changed source path | Change | Type/member coverage | Document section |
| --- | --- | --- | --- |
| backend [`Main/LiliShop.Domain/Entities/Checkout/CheckoutRecords.cs`][b-records] | Added | Six evidence/control entities; every field/default/lifecycle | [Reference](#appendix-c-complete-database-reference) |
| backend [`Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs`][b-protocol] | Added | Options; ten records; interface; problem; JSON/hash/parse/minor/normalize helpers | [Reference](#record-fields-and-contract-helpers) |
| backend [`Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs`][b-service] | Added | All constructor dependencies, Now/settings, and 18 workflow/guard/helper methods | [Reference](#backend-service-method-reference) |
| backend [`Main/LiliShop.Infrastructure/Checkout/StripeCheckoutProvider.cs`][b-provider] | Added | settings; ClientAsync, CreateAsync, RetrieveAsync, Map | [Reference](#backend-service-method-reference) |
| backend [`Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs`][b-inbox] | Added | Now; ReceiveAsync, ClaimAsync, ApplyAsync, AcknowledgeAsync, ProcessOneAsync | [Reference](#backend-service-method-reference) |
| backend [`Main/LiliShop.Infrastructure/Checkout/CheckoutMaintenance.cs`][b-maintenance] | Added | RunAsync selection, bounded batches, expiry/recovery and exceptions | [Reference](#recovery-replays-work-without-inventing-a-new-purchase) |
| backend [`Main/LiliShop.API/Controllers/CheckoutController.cs`][b-controller] | Added | Owner/Run; all checkout, control and audit actions | [Reference](#api-reference) |
| backend [`Main/LiliShop.Infrastructure/Data/Config/CheckoutConfiguration.cs`][b-config] | Added | All six Configure overloads, keys/lengths/checks/FKs/indexes/seed | [Reference](#appendix-c-complete-database-reference) |
| backend [`Main/LiliShop.Infrastructure/Data/Migrations/20261023053141_A4_DurableCheckout.cs`][b-migration] | Added | Up additive operations; Down inverse metadata and rollback limit | [Reference](#migration-preservation-and-evidence) |
| backend [`Main/LiliShop.Infrastructure/Data/Migrations/20261023053141_A4_DurableCheckout.Designer.cs`][b-designer] | Added | Generated BuildTargetModel, grouped as migration metadata | [Reference](#migration-preservation-and-evidence) |
| backend [`Main/LiliShop.Infrastructure/Data/Migrations/ShopDbContextModelSnapshot.cs`][b-snapshot] | Modified | Generated BuildModel target expansion, grouped as model metadata | [Reference](#migration-preservation-and-evidence) |
| backend [`Main/LiliShop.Infrastructure/Data/ShopDbContext.cs`][b-db] | Modified | Six sets; model links/default; save hooks; checkout and order guards | [Reference](#modified-backend-types-and-integration-members) |
| backend [`Main/LiliShop.Domain/Entities/OrderAggregate/Order.cs`][b-order] | Modified | PaymentFlowVersion, CheckoutAttemptId; reused money snapshot context | [Reference](#existing-table-additions-and-preserved-context) |
| backend [`Main/LiliShop.Domain/Entities/InventoryReservation.cs`][b-hold] | Modified | CheckoutAttemptId; retained reservation context | [Reference](#existing-table-additions-and-preserved-context) |
| backend [`Main/LiliShop.Infrastructure/Data/Config/InventoryReservationConfiguration.cs`][b-hold-config] | Modified | Attempt FK and filtered attempt/variant uniqueness | [Reference](#every-added-index) |
| backend [`Main/LiliShop.API/Controllers/BasketController.cs`][b-basket] | Modified | GetBasketById/UpdateBasket strip provider authority | [Reference](#old-routes-no-longer-start-purchases) |
| backend [`Main/LiliShop.API/Controllers/OrdersController.cs`][b-orders] | Modified | CreateOrder retirement; unchanged history/delivery/invoice context | [Reference](#old-routes-no-longer-start-purchases) |
| backend [`Main/LiliShop.API/Controllers/PaymentsController.cs`][b-payments] | Modified | Retired preparation; raw signed durable webhook and errors | [Reference](#signed-receipts-enter-a-durable-inbox) |
| backend [`Main/LiliShop.API/Extensions/ApplicationServiceExtensions.cs`][b-di] | Modified | AddApplicationServices options, clock/provider and scoped services | [Reference](#modified-backend-types-and-integration-members) |
| backend [`Main/LiliShop.API/Program.cs`][b-program] | Modified | ConfigureServices recurring job; existing serializer/host prerequisites | [Reference](#recovery-replays-work-without-inventing-a-new-purchase) |
| backend [`Main/LiliShop.Infrastructure/Services/InventoryService.cs`][b-inventory] | Modified | DeductForOrderAsync and three null-attempt legacy filters | [Reference](#the-handoff-is-a-contract-with-no-consumer-yet) |
| backend [`Main/LiliShop.Infrastructure/Services/InvoiceService.cs`][b-invoice] | Modified | CreateInvoiceForOrderAsync guard; ReconcileMissingInvoicesAsync filter | [Reference](#the-handoff-is-a-contract-with-no-consumer-yet) |
| backend [`Main/LiliShop.Infrastructure/Services/PaymentService.cs`][b-legacy-payment] | Modified | Failed mutators/webhook, removed unsafe helpers/dependencies, retained preparation | [Reference](#old-routes-no-longer-start-purchases) |
| frontend [`src/app/shared/models/checkout.ts`][f-model] | Added | CheckoutInput/View/Confirmation; every field/state | [Reference](#frontend-models-and-service-members) |
| frontend [`src/app/core/services/checkout.service.ts`][f-service] | Modified | Owner identity, every storage/HTTP/cleanup member; removed createOrder | [Reference](#frontend-models-and-service-members) |
| frontend [`src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.ts`][f-payment] | Modified | State, lifecycle, sequential submit, polling, resume/cancel, validity and retained Elements helpers | [Reference](#modified-frontend-components-and-templates) |
| frontend [`src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.html`][f-payment-html] | Modified | Disabled submit, live status, saved total, resume/cancel | [Reference](#template-and-stripe-elements-behavior) |
| frontend [`src/app/features/user-area/checkout/checkout-review/checkout-review.component.ts`][f-review] | Modified | ngOnInit subscription cleanup; createPaymentIntent now advances only | [Reference](#review-only-advances-to-the-payment-step) |
| frontend [`src/app/features/user-area/checkout/checkout-success/checkout-success.component.ts`][f-success] | Modified | Signals/route/service/subscription, refresh and lifecycle | [Reference](#status-component-and-reload-safe-routing) |
| frontend [`src/app/features/user-area/checkout/checkout-success/checkout-success.component.html`][f-success-html] | Modified | Server-derived message, manual refresh and order links | [Reference](#status-component-and-reload-safe-routing) |
| backend [`Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs`][t-sql] | Added test | SQL fixture/attributes, provider/clock/auth doubles and contract evidence | [Reference](#failure-scenarios-and-test-evidence) |
| backend [`Main/Applications/Lili.Shop.Tests/Services/UnsafeCheckoutRegressionA4Tests.cs`][t-unsafe] | Added test | Retired endpoints and two provider-ID-only regression cases | [Reference](#failure-scenarios-and-test-evidence) |
| backend [`Main/Applications/Lili.Shop.Tests/Services/OrderMoneySnapshotA3Tests.cs`][t-money] | Modified test | Changed delayed-legacy-completion assertion retains money checks and rejects unsafe mutation | [Reference](#appendix-e-source-and-test-index) |
| frontend [`src/app/core/services/checkout.a4.spec.ts`][t-browser] | Added test | Identity/replay/owner/cancel/verified-cleanup scenarios | [Reference](#failure-scenarios-and-test-evidence) |
| frontend [`src/app/features/user-area/checkout/checkout-payment/checkout-payment.a4.spec.ts`][t-sequence] | Added test | Historical pending-preparation sequencing regression | [Reference](#read-the-rendered-button-test) |
| frontend [`src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts`][t-rendered] | Added test | Actual template and synthetic window.Stripe states | [Reference](#read-the-rendered-button-test) |
| frontend [`src/app/features/user-area/checkout/checkout-review/checkout-review.component.spec.ts`][t-review] | Modified test | No provider call when advancing review | [Reference](#review-only-advances-to-the-payment-step) |
| frontend [`src/app/features/user-area/checkout/checkout-success/checkout-success.component.spec.ts`][t-success] | Modified test | Server-only status, missing identity/reload/error cases | [Reference](#status-component-and-reload-safe-routing) |

The two additional local routing entries complete that inventory:

| Repository / exact changed source path | Change | Type/member coverage | Document section |
| --- | --- | --- | --- |
| frontend `src/app/features/user-area/checkout/checkout.routes.ts` | Modified local correction | `CHECKOUT_ROUTES`: remove obsolete state-dependent child guard; parent authentication unchanged | [Current source](#routing-correction-source-note) |
| frontend `src/app/features/user-area/checkout/checkout.routes.spec.ts` | Added local test | Production parent/lazy child routes, real Router/status service, modeled reload, authority and anonymous cases | [Evidence](#router-integration-evidence-for-the-status-route) |

The type and member tables cover the added production types, their fields and the behavior-relevant changes to existing types. Simple import, encoding and comment changes share the entry for their file. The coverage records what was implemented in the inspected version. It supplies no fulfillment consumer.

<a id="appendix-e-source-and-test-index"></a>

## Supporting sources and test evidence

The changed-file table above is the complete implementation index. These additional sources supply unchanged supporting behavior or identify local files for which a new commit link was unavailable:

| Source | Why it was read |
| --- | --- |
| Backend [`Main/LiliShop.Infrastructure/Data/DesignTimeDbContextFactory.cs`][b-factory] | API working directory, appsettings lookup and design-time SQL configuration. |
| Backend [`Main/LiliShop.Infrastructure/Data/Config/OrderConfiguration.cs`][b-order-config] | Retained order money precision, check constraint, address and item mapping. |
| Backend [`Main/LiliShop.Application/Common/Helpers/VariantSnapshotBuilder.cs`][b-builder] | Saved localized variant description/attributes used when quoting. |
| Backend [`Main/LiliShop.API/Controllers/BaseApiController.cs`][b-base-controller] | Inherited route and existing controller/model-validation context. |
| Frontend [`src/app/features/user-area/checkout/checkout.component.ts`][f-parent] | Parent signal form shape and child inputs. |
| Frontend `src/app/features/user-area/checkout/checkout.routes.ts` and `checkout.routes.spec.ts` | Current local correction, already indexed in the coverage matrix and [source note](#routing-correction-source-note); no new commit permalink yet. |
| Frontend [`src/app/core/guards/success.guard.ts`][f-guard] | Retained legacy helper; no longer registered on the corrected status route. |
| Frontend [`src/app/core/services/basket.service.ts`][f-basket] | Existing basket deletion, local cleanup and cross-tab limits. |
| Frontend [`src/app/core/helpers/stripe-utils.ts`][f-stripe] | `window.Stripe` prerequisite and rendered-test double boundary. |

The SQL fixture's `A4SqlFactAttribute` and `A4SqlTheoryAttribute` select the dedicated database tests. `TestClock` controls elapsed business time. `ProviderDouble` simulates provider identity and faults. `A4AuthHandler` authenticates local HTTP tests. The browser test's `TextFieldStub` substitutes for the shared input while leaving the real payment template in place. These types do not belong to shipping code or an operator tool.

`OrderMoneySnapshotA3Tests.DelayedLegacyCompletionStopsBeforeStatusAndFulfillmentButCapturedOrderKeepsItsMoney` changed its expectation when provider-ID-only completion was removed. It still checks that existing order money is preserved. Count it as the historical regression it is. It provides no independent successful provider integration. [Money-snapshot test source][t-money]

### Machine-local validation artifacts

The article drew on `A4_DESIGN.md`, `A4_IMPLEMENTATION_REPORT.md`, implementation patches and `A4_artifacts/`. The implementation report describes a recorded run. The article separately checked code, migrations, tests and fingerprints. The following paths identify retained local evidence and do not imply that these files are published in the article repository.

| Relative retained artifact | Evidence used |
| --- | --- |
| `A4_artifacts/final-source-audit.json` | Original validated source fingerprints compared with the currently documented files. |
| `A4_artifacts/validation-summary.json` | Recorded totals, provider-network exclusion and environment cleanup. |
| `A4_artifacts/logs/backend-release-validation.log`, `release-validation/backend-release-validation.trx`, corresponding `.result.json` | Backend 411/411, zero skips, command/times. |
| `A4_artifacts/logs/frontend-release-validation.log`, corresponding `.result.json` | Frontend 281/281 and 65 files. |
| `A4_artifacts/logs/frontend-production-build.log` | Production bundle succeeded; no provider or router integration proof. |
| `A4_artifacts/logs/newman-safe-final-summary.json` | 26 requests/105 assertions, safe flags and conditional coverage limit. |
| `A4_artifacts/logs/sql-migrate-Upgrade-A3.log`, `sql-migrate-Upgrade-A4.log`, `sql-verify-upgrade.log`, `sql-migrate-Fresh-A4.log`, `sql-migrate-Races-A4.log` | Actual SQL migration paths and historical-record preservation. |
| `A4_artifacts/logs/migration-model-check.log`, `sql-final-schema-controls.log`, `sql-close-test-admission.log` | Model consistency, inspected schema and closed test admission. |
| `A4_artifacts/helpers/vitest.config.mjs`, `runtime_services.py` | Recorded runner workaround and isolated API/Redis/signing prerequisites. These helpers are not part of the product API. |

The separate route-correction report retained `router-before-final-fixture.log`, `router-after-final-fixture.log`, `checkout-related.log` and `frontend-production-build.log` with command, time and exit details, plus the patch and before/after hashes. Those logs are outside the original 411/281 totals.

### Framework and provider references

The Stripe references explain key retention, delivery semantics and currency units. Microsoft's references explain SQL lock hints and the need for an explicit EF transaction around conditional bulk updates. Angular's reference explains the testing API used by the local route fixture. The pinned application files determine LiliShop's behavior. [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests) · [Stripe webhooks](https://docs.stripe.com/webhooks) · [Stripe currency units](https://docs.stripe.com/currencies) · [EF updates and transaction boundaries](https://learn.microsoft.com/en-us/ef/core/saving/execute-insert-update-delete) · [SQL Server locking hints](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table) · [Angular routing tests](https://angular.dev/guide/routing/testing)

### How far the article's evidence reaches

The original author checked the paths and available commit links, source excerpts, fields, keys, indexes, Markdown fences, anchors, JSON examples, example totals and diagram relationships. For the uncommitted route and test they used exact paths and byte hashes. They structurally reviewed the Mermaid diagrams but had no installed renderer available for a visual check. The later route tests, checkout-related frontend tests and production build were run as reported. The earlier full suites were not rerun for that correction. It involved no migration/reset, background job or provider operation.

The outstanding limits for this version are real Stripe sandbox delivery and SCA, production capacity, a safe fulfillment consumer, and an actual browser-to-provider end-to-end run of the corrected route. Later evidence belongs to the companion article and its own source version.

[b-records]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Domain/Entities/Checkout/CheckoutRecords.cs
[b-protocol]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs
[b-service]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs
[b-provider]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/StripeCheckoutProvider.cs
[b-inbox]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs
[b-maintenance]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Checkout/CheckoutMaintenance.cs
[b-controller]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Controllers/CheckoutController.cs
[b-config]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Config/CheckoutConfiguration.cs
[b-migration]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Migrations/20261023053141_A4_DurableCheckout.cs
[b-designer]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Migrations/20261023053141_A4_DurableCheckout.Designer.cs
[b-snapshot]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Migrations/ShopDbContextModelSnapshot.cs
[b-db]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/ShopDbContext.cs
[b-order]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Domain/Entities/OrderAggregate/Order.cs
[b-hold]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Domain/Entities/InventoryReservation.cs
[b-hold-config]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Config/InventoryReservationConfiguration.cs
[b-basket]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Controllers/BasketController.cs
[b-orders]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Controllers/OrdersController.cs
[b-payments]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Controllers/PaymentsController.cs
[b-di]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Extensions/ApplicationServiceExtensions.cs
[b-program]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Program.cs
[b-inventory]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Services/InventoryService.cs
[b-invoice]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Services/InvoiceService.cs
[b-legacy-payment]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Services/PaymentService.cs
[b-factory]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/DesignTimeDbContextFactory.cs
[b-order-config]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Infrastructure/Data/Config/OrderConfiguration.cs
[b-builder]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.Application/Common/Helpers/VariantSnapshotBuilder.cs
[b-base-controller]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/LiliShop.API/Controllers/BaseApiController.cs
[f-model]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/shared/models/checkout.ts
[f-service]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/services/checkout.service.ts
[f-payment]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.ts
[f-payment-html]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.html
[f-review]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-review/checkout-review.component.ts
[f-success]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-success/checkout-success.component.ts
[f-success-html]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-success/checkout-success.component.html
[f-routes]: #routing-correction-source-note
[f-guard]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/guards/success.guard.ts
[f-basket]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/services/basket.service.ts
[f-parent]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout.component.ts
[f-stripe]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/helpers/stripe-utils.ts
[t-sql]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs
[t-unsafe]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/UnsafeCheckoutRegressionA4Tests.cs
[t-money]: https://github.com/jahanalem/LiliShop-backend-dotnet/blob/5d463095031b0164710e8e0167a238d070993fca/Main/Applications/Lili.Shop.Tests/Services/OrderMoneySnapshotA3Tests.cs
[t-browser]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/core/services/checkout.a4.spec.ts
[t-sequence]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-payment/checkout-payment.a4.spec.ts
[t-rendered]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts
[t-review]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-review/checkout-review.component.spec.ts
[t-success]: https://github.com/jahanalem/LiliShop-frontend-angular/blob/2f1d07ccda915567a59f0657f9d15741d2cb18e4/src/app/features/user-area/checkout/checkout-success/checkout-success.component.spec.ts

<a id="field-lifecycle"></a>
# Appendix B · Field lifecycle reference

Suppose you find `AmountMinor=6500` on a payment attempt, but `VerifiedAt` is null. Has the customer paid? SQL can already tell you the agreed price. It cannot yet tell you that LiliShop verified a payment. Those two fields get their values in different transactions, sometimes minutes apart.

### Follow order 123 one commit at a time

The customer buys two units at 30 EUR each and chooses 5 EUR shipping. Read each row as the answer to one question: **If the app stopped here, what would the next instance find in SQL?**

| Transaction that just committed | What SQL now holds for this purchase |
|---|---|
| **1. Save the purchase** · `StartAsync` | `CheckoutSessions` holds the buyer, request key, request hash, priced purchase and its hash. The session is `Preparing`, expires in 20 minutes and has no `OrderId` yet. In the same commit, `CheckoutPaymentAttempts` gets its own ID, the checkout link, `AmountMinor=6500`, `Currency="eur"`, account, mode and stable `ProviderKey`. `PaymentIntentId` and `VerifiedAt` are null. |
| **2. Claim preparation** · `PrepareAsync` | The attempt gets a new `LeaseToken` and a two-minute `LeaseUntil`. Before the first create call, it also gets `FirstCreateAt` and a `CreateDeadline` 23 hours later. The SQL lock ends at commit. A crash here can leave all four fields populated even if Stripe never received a request. |
| **3. Save the Stripe ID** · `PrepareAsync` | After the network call, the worker checks its token, deadline and the returned payment facts. It saves the real `PaymentIntentId`, here `pi_example65`. The lease stays on the attempt. The order can still be missing. |
| **4. Reserve stock and create the order** · `PrepareAsync` | The worker checks the lease again. It reserves both units, links the holds and order to the attempt, and creates pending order `123` with `PaymentFlowVersion=1`. The session gets `OrderId=123` and becomes `Ready`. This commit clears the preparation lease and the session’s review reason. If reserving a line fails, the stock and order writes roll back together. The Stripe ID from step 3 survives. |
| **5. Store Stripe’s receipt** · `ReceiveAsync` | For an ordinary signed success event, `PaymentInbox` gets the event ID, account, type, API version, mode, `ReceivedAt`, raw-text hash and selected payment facts. Its state is `Pending` and `DeliveryAttempts=0`. The endpoint can now return HTTP 200. Order `123` can still be `Pending`. |
| **6. Claim the receipt** · `ClaimAsync` | The inbox row becomes `Processing`. It gets its own `LeaseToken` and `LeaseUntil`, and `DeliveryAttempts` rises to 1. A later reclaim replaces this token and increments the count again. The count measures worker claims, even if Stripe sent just one HTTP request. |
| **7. Record verified money** · `ApplyAsync` | Once the worker matches the 6500 cents requested and received, the currency, account, mode, metadata, saved order and active holds, it sets `VerifiedAt`, `VerifiedEventId` and `VerifiedFactsHash` on the attempt. The session becomes `PaymentVerified`, the order becomes `PaymentReceived`, and one `BlockedAwaitingA5` handoff links the attempt and order. All of these writes commit together. The inbox row can still be `Processing`. |
| **8. Acknowledge the receipt** · `AcknowledgeAsync` | For this success, the worker sets the inbox state to `Completed`, writes `CompletedAt` and clears the inbox lease. The two units remain reserved. The handoff still awaits a fulfillment worker. |

Between steps 4 and 5, the customer’s browser can receive a client secret and confirm the payment with Stripe. You will find no client-secret column to inspect afterward. To check the outcome, follow the order’s `CheckoutAttemptId` to the attempt and look for the evidence written at step 7.

### Three timestamps that answer different questions

| Field | Question it answers |
|---|---|
| `PaymentInbox.ReceivedAt` | When did LiliShop receive the signed event it saved? |
| `CheckoutPaymentAttempts.VerifiedAt` | When did LiliShop verify that the money belonged to this purchase? |
| `PaymentInbox.CompletedAt` | When did a worker finish classifying this receipt? A matching decline can have a completion time too. |

If `VerifiedAt` has a value but `CompletedAt` is null, check the inbox state. A worker may have stopped between steps 7 and 8. After its lease expires, another worker can check the saved facts and handoff, then acknowledge the receipt. The order keeps its original verification evidence.

### Where controls and older orders fit

The migration `20261023053141_A4_DurableCheckout` creates the shared `CheckoutControls` row before any customer starts a purchase. It begins with `Id=1`, `NewFlowEnabled=false`, `StartsPaused=true` and `Revision=0`. An admin change or verifier pause updates that row and inserts a `CheckoutControlAudits` row in the same transaction. The control row answers “What is allowed now?” The audit row preserves who made that change, when and why.

For an older order, `Orders.PaymentFlowVersion=0` and a null `Orders.CheckoutAttemptId` are expected. Older reservations also keep a null `InventoryReservations.CheckoutAttemptId`. For order `123`, both the order and its holds get their attempt links in step 4. Releasing an unverified hold later changes its status to `Released` and keeps that link, so you can still trace which purchase reserved the units.

The seven tables that follow in the file give the first write, later changes and clearing rules for all 62 fields in the six new tables and all three columns added to existing tables.

Read the first-write column as **the first transaction that makes the meaningful value durable**. A nullable field can exist with `NULL` from the moment the row is inserted. “Fixed” below means fixed on LiliShop's guarded write paths. The [SQL dictionary](#appendix-c-complete-database-reference) gives each field's exact CLR type, SQL type, length, nullability and initializer, including cases where SQL itself allows more than the service does.

### CheckoutSessions · The purchase agreement

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | Start generates the checkout GUID. | Fixed. | Which saved purchase to resume, inspect or confirm. |
| `OwnerId` | Start copies the numeric authenticated owner. | Fixed. | Which buyer may use this checkout, and whose request-key namespace applies. |
| `BuyerEmail` | New start reads the verified, nonblank email from the user row. | Fixed. | Which buyer email the order must still carry. |
| `RequestKey` | Start saves the GUID supplied by the browser. | Fixed. | Whether two requests by this owner mean one logical start. |
| `RequestHash` | Start saves the hash computed from the normalized request before the SQL transaction. | Fixed. | Whether a replay changed the address, delivery, basket reference or lines. |
| `PurchaseJson` | Start serializes the server-priced `PurchaseSnapshot`. | Fixed. | The original price, address, lines, shipping and currency if the catalog changes. |
| `PurchaseHash` | Start hashes the exact `PurchaseJson` string. | Fixed. Binding recomputes it. | Whether the saved purchase matches the fingerprint also attached to the Stripe object. |
| `FlowVersion` | Start inserts the entity with version 1. | Fixed. SQL requires 1. | Which checkout rules apply. |
| `CreatedAt` | Start uses the injected UTC clock. | Fixed. | When this checkout was created and how to order recent review samples. |
| `ExpiresAt` | Start fixes the local expiry at `Now.AddMinutes(20)`. | Fixed. Holds copy it. | The deadline shared by readiness, confirmation, first verification and reservations. |
| `State` | Start inserts `Preparing`. | Readiness sets `Ready`. Apply can set `PaymentVerified`. Review, expiry and cancellation use the state rules in section 3. | Which operations are safe now. `Verifying` appears only in a response. |
| `ReviewReason` | Initially null. Preparation may record uncertainty, stock failure, a deadline or mismatch. Confirmation/apply may record a mismatch. | Successful readiness or first verification clears it. Review can add a reason even to a verified session. Cancellation/expiry alone do not guarantee it is cleared. | Why a checkout stalled, or why a paid checkout needs attention. |
| `OrderId` | Initially null. Readiness obtains an order ID on its first save, links it on its second, and commits both. | The service keeps the saved link. Binding checks it again. | Which order and items must agree with this purchase. |

### CheckoutPaymentAttempts · Expected money, temporary claim and verification

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | Start generates the attempt GUID. | Fixed. | Which attempt to name in provider metadata, claims and handoff. |
| `CheckoutId` | Start links the new attempt to the session. | Fixed and unique. | Which one checkout owns this attempt. |
| `AmountMinor` | Start converts the snapshot total, here 65 EUR to 6500 cents. | Fixed. | How much Stripe must request and, for success, receive. |
| `Currency` | Start copies the normalized purchase currency, here `eur`. | Fixed. | Which currency gives those 6500 units their meaning. |
| `ProviderAccount` | Start copies the configured expected direct account. | Fixed. | Which account is allowed to supply the payment. |
| `LiveMode` | Start copies the expected account mode. | Fixed. | Whether a test/live observation belongs to this attempt. |
| `ProviderKey` | Start derives and stores `checkout-v1:<attempt-guid>:create`. | Fixed. Preparation reads it on retry. | Which Stripe create operation to repeat after an uncertain response. |
| `PaymentIntentId` | Null until association commits a checked real `pi_` ID. | Set once. Later calls retrieve the known object. | Which remote object to use when the order save or HTTP response fails. |
| `FirstCreateAt` | Null until the claim preceding the first unknown-ID create. | Set once. | That creation may already have been attempted, even if no reply came back. |
| `CreateDeadline` | That same claim saves `Now.AddHours(23)`. | Set once. | When repeating an unknown create must stop. |
| `LeaseToken` | Null until preparation claims the row with a new GUID. | Reclaim replaces it. Readiness, handled matching-token failures or cancellation can clear it. A crash can leave it on the row. | Whether this specific worker can still publish either preparation result. |
| `LeaseUntil` | Same claim writes `Now.AddMinutes(2)`. | Replaced on reclaim or cleared with the token. Expiry of the time alone does not erase it. | When the worker loses permission even if the token still matches. |
| `VerifiedAt` | Null until the first successful financial apply. | Set once. | That verification committed and subsequent release paths must preserve the holds. |
| `VerifiedEventId` | The same apply copies the inbox event ID. | Set once, even if another success event arrives. | Which receipt first verified this attempt. |
| `VerifiedFactsHash` | The same apply hashes the curated successful facts. | Set once. | Whether a later success reports the same facts, even under a different event ID. |

### PaymentInbox · Receipt evidence and work progress

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | SQL assigns an identity when intake inserts the receipt. | Fixed. | The local work ID and oldest-eligible claim order. |
| `ProviderAccount` | Intake uses the explicit signed account or the configured direct-account fallback. | Fixed. | The account namespace of the event ID. |
| `EventId` | Intake saves the signed event ID. | Fixed. | Whether the same account has delivered this event before. |
| `EventType` | Intake copies the event type, using an empty string if absent. | Fixed. | Whether this is a supported financial event or an ignored type. |
| `ApiVersion` | Intake copies the signed API version, using an empty string if absent. | Fixed. | Whether the event matches the SDK's expected version. |
| `LiveMode` | Intake copies the signed envelope's mode. | Fixed. | Whether test/live context agrees with settings and the attempt. |
| `ReceivedAt` | Intake records the local receive time. | Fixed. | How long accepted evidence has been waiting. It does not sequence remote financial events. |
| `PayloadHash` | Intake hashes the exact raw text. | Fixed, including on conflict. | Whether redelivery under the same ID changed the original signed text. |
| `FactsJson` | Intake serializes curated facts, or stores the literal JSON text `null`. | Fixed. A later payload conflict preserves the original facts. | What the worker can verify without storing sensitive raw data. |
| `State` | Intake inserts `Pending` or immediate `Review`. | Claim/reclaim sets `Processing`. Ack sets `Completed`, `Ignored` or `Review`. Conflicting intake can set an existing row to `Review`. | Whether to claim, reclaim, inspect or leave the receipt alone. |
| `Reason` | Initially null on ordinary intake. An immediate review sets a reason. | Conflicting intake or apply can set a classification. Ack reads it to select the final state. | What caused review or why the event was ignored. |
| `LeaseToken` | Null until a worker claim writes a GUID. | Replaced on reclaim, cleared on successful ack. A conflicting intake does not itself clear stored claim fields. | Whether the worker owns this receipt at apply and ack. |
| `LeaseUntil` | Same claim writes a two-minute deadline. | Replaced on reclaim, cleared on successful ack. | When a `Processing` row becomes eligible again. |
| `DeliveryAttempts` | Intake inserts its initial value, 0. | Increments once on each local claim, including reclaims. | How often LiliShop claimed the row. It does not count HTTP redeliveries. |
| `CompletedAt` | Initially null. A valid worker ack supplies the local time. | A direct intake review can leave it null. A conflict after completion can leave the older timestamp in place. | When a worker last finished classifying the row. It is not a payment timestamp. |

### FulfillmentHandoffs · Six fields written in the financial commit

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | Apply generates a handoff GUID. | Fixed. | Which recorded instruction this is. |
| `AttemptId` | Apply links the verified attempt. | Fixed and unique. | That this attempt generated at most one instruction. |
| `OrderId` | Apply links the paid order. | Fixed and unique. | That this order has at most one instruction. |
| `Kind` | Apply inserts the initialized `FulfillVerifiedPaymentV1` value. | Fixed. | Which versioned instruction a future consumer would interpret. |
| `State` | The row starts `BlockedAwaitingA5`. | Fixed in this implementation. | Why operations cannot count the handoff as completed fulfillment. |
| `CreatedAt` | Apply records local time when it constructs the row. | Fixed. | How long this verified purchase has been awaiting downstream work. |

### CheckoutControls · Current policy

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | Migration seeds 1. | Fixed singleton key. | Which authoritative row the protocol locks. |
| `NewFlowEnabled` | Seed false. | Admin control update can set either value. Verifier pause preserves this flag. | Whether rollout permits the new flow. |
| `StartsPaused` | Seed true. | Admin can change it. Automatic pause sets it true. | Whether browsers must stop starting, resuming or obtaining a fresh secret. |
| `Revision` | Seed 0. | Each admin update or verifier pause increments it. | Whether an admin acted on the version they read. |
| `ChangedBy` | Seed `migration`. | Admin update stores the actor ID as text. Verifier pause stores `payment-verifier`. | Who made the latest change. |
| `ChangedAt` | Seed `2026-10-23T00:00:00+00:00`. | Each change stores its local UTC time. | When the current settings took effect. |

### CheckoutControlAudits · History

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Id` | SQL assigns an identity on each audit insert. | Fixed. | The order of audit entries. |
| `Revision` | Admin change or verifier pause copies the new revision. | Fixed and unique. | Which exact control revision this history describes. |
| `NewFlowEnabled` | Same transaction copies the resulting flag. | Fixed. | Whether the new flow was enabled at that point. |
| `StartsPaused` | Same transaction copies the resulting flag. | Fixed. | Whether starts were paused at that point. |
| `Actor` | Same transaction copies the admin actor or `payment-verifier`. | Fixed. | Who took the action, even after later changes. |
| `Reason` | Same transaction writes the trimmed human reason or verifier reason. | Fixed. | Why the flag change occurred. |
| `ChangedAt` | Same transaction copies the control change time. | Fixed. | When this historical change happened. |

### Existing columns added by this migration

| Field | First meaningful write | Later change or clearing | What the field lets you establish |
|---|---|---|---|
| `Orders.PaymentFlowVersion` | Migration makes existing rows version 0. SQL defaults old-style inserts to 0. Readiness creates a new-flow order with 1. | Guarded against tracked updates. | Which payment, deduction and invoice rules apply. |
| `Orders.CheckoutAttemptId` | Existing orders remain null. Readiness saves the real attempt ID on a new order. | Guarded against tracked updates. Nonnull links are unique. | Which financial attempt supports order `123`. |
| `InventoryReservations.CheckoutAttemptId` | Existing holds remain null. Readiness sets the attempt ID for each new hold. | Release changes hold `Status` to `Released` and keeps the link. This column has no separate tracked-immutability switch. | Which holds belong to this purchase and which the legacy workers can touch. |

---

## Change log

1. **Merge point.** In “Evidence for individual failure scenarios,” the continuation completes the row “Verified cleanup preserves changed baskets or failed-delete identity” immediately after the opening backtick in its second column.
2. **One-page opener.** “If you only read one page” follows the document title and precedes section 1.
3. **Field lifecycle.** The full reference is in [Appendix B](#field-lifecycle), the last appendix in the document body. Section 10 links directly to its `field-lifecycle` anchor.
4. **Repeated explanations replaced by cross-references.**

   | Topic | Sections using a cross-reference | Full explanation |
   |---|---|---|
   | Webhook HTTP 200 | 1, 2.4, 3, 5.10, 5.11, 5.12, 9.4 | 6.3 and 8.1 |
   | Client secret and proof of payment | 2.3, 5.5, 5.9, 8.2, 9.2 | 5.8 |
   | Verified payment and blocked fulfillment | 2.5, 5.12, 8.2, 9.4 | 6.6 and 7 |
   | SQL lock and saved lease | 5.4, 5.6, 8.2, 9.3 | 6.2 and 6.5 |
   | IdempotencyKey and the stored ProviderKey | 3, 8.2, 9.1 | 5.6 and 6.1 |

5. **Anchors.** The lifecycle heading keeps `field-lifecycle`. The [types and members reference](#appendix-f-types-and-members) now uses `appendix-f-types-and-members` throughout. The status-route reference keeps its single `status-component-and-reload-safe-routing` anchor, with all three coverage-matrix links pointing to it.



