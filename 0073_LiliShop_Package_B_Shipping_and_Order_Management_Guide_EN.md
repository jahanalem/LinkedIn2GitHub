# LiliShop Package B — Shipping and order management

**Technical and educational guide** · English · 20 December 2026

**Code reviewed** · Backend [9e7d871](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/9e7d87100707d56ec56984e303cb641406e723a6) · Angular [821aa19](https://github.com/jahanalem/LiliShop-frontend-angular/commit/821aa195857316afc52c2c6880981288ad353848)

**Scope** · B0, B1, B2, B4 and both follow-ups. The agreed increment is complete. B3 is deliberately deferred.

**Evidence** · Committed source, migration history, tests and dated local validation records. The guide describes the software at these revisions. It makes no claim about the current state of a running shop.

## Contents

- [1 Executive summary](#1-executive-summary)
- [2 Audience and prerequisites](#2-audience-and-prerequisites)
- [3 Business context and objectives](#3-business-context-and-objectives)
- [4 The journey and system boundaries](#4-the-journey-and-system-boundaries)
- [5 Implementation stages and functional requirements](#5-implementation-stages-and-functional-requirements)
- [6 Business rules and technical safeguards](#6-business-rules-and-technical-safeguards)
- [7 Database design and migration inventory](#7-database-design-and-migration-inventory)
- [8 Algorithms and workflow diagrams](#8-algorithms-and-workflow-diagrams)
- [9 HTTP API contracts and examples](#9-http-api-contracts-and-examples)
- [10 Reading the backend code](#10-reading-the-backend-code)
- [11 Angular workflows](#11-angular-workflows)
- [12 Eight end-to-end examples](#12-eight-end-to-end-examples)
- [13 Security, failure handling and maintenance](#13-security-failure-handling-and-maintenance)
- [14 Testing and verification](#14-testing-and-verification)
- [15 Configuration and deployment](#15-configuration-and-deployment)
- [16 Maintenance and future development](#16-maintenance-and-future-development)
- [17 Glossary and completion matrix](#17-glossary-and-completion-matrix)
- [18 References and source map](#18-references-and-source-map)

## 1 Executive summary

A customer wants to know the full cost before paying. An administrator wants to know which items can safely leave the shop. These questions concern the same order, but the answers come from different evidence.

LiliShop offers **Standard Delivery** for eligible German addresses. The server checks each sellable version of a product, its available stock, its measured weight and the merchant's approval for the standard box. It offers a price for a limited time. When the customer submits the order, the server checks the offer again and saves the agreed purchase. A later change to a product or rate leaves that purchase intact.

The payment provider can report success before the shop can prove which purchase it belongs to. LiliShop checks that evidence, processes the stock and creates the invoice before an operator can prepare parcels. A SuperAdmin can split the units, record the actual weight of each box and confirm physical handover. Customers can see which items have left. Final delivery remains outside this workflow.

One way to learn the system is to follow one purchase twice. First read [the journey](#4-the-journey-and-system-boundaries) as a customer. Then follow [the examples](#12-eight-end-to-end-examples) as the operator who needs to explain a price, a rejected order or a partially dispatched shipment.

## 2 Audience and prerequisites

This guide is for a developer joining the shop, a reviewer tracing a release or a technical operator preparing a sandbox. You need basic knowledge of HTTP requests, C#, TypeScript and relational tables. Familiarity with asynchronous jobs helps. You can read the examples without installing anything.

The code uses ASP.NET Core and Entity Framework Core (EF Core) on .NET 10, SQL Server and Angular 22. EF Core translates application data operations into database commands. A **migration** is a versioned change to the database structure. SQL Server stores rows in tables. A transaction lets the application save several changes together or undo them all. A concurrency check detects competing changes to the same data. A **sandbox** is an isolated test environment. All example addresses, identifiers, weights and commercial terms below are illustrative. No example authorizes a purchase, stock movement or configuration change.

A few words have specific meanings here.

- A **variant** is an actual item the shop sells, such as a coat in a particular size and colour. Its SKU is the shop's code for that item.
- A **quote** is a temporary delivery offer for a particular customer and basket. A **snapshot** is the saved copy of the purchase facts used after acceptance.
- A **shipment** in the code represents one parcel. Its contents can include part of an order line. The order can therefore have several parcels.

## 3 Business context and objectives

Imagine a light but bulky coat. It weighs 600 g, yet it may fill a whole box. A second coat may be in stock and still be unsuitable for the same parcel. A price list alone cannot answer whether the shop can send this basket. The shop also needs to remember the agreed delivery cost if prices change tomorrow.

Now imagine three purchased units on one invoice. Two leave today and one tomorrow. A single order flag loses either the remaining unit or the evidence for the first handover. Changing the payment status to show shipping progress would also make the financial record misleading.

### 3.1 Before and after

| Question | Before Package B | At the reviewed revisions |
| --- | --- | --- |
| What can we send? | The catalog had a weight field. The editor did not reliably round-trip it. The address lacked a country code. | An editor preserves grams and records physical approval. A shipping address must qualify for DE delivery. |
| How much will it cost? | Checkout offered configured delivery methods such as UPS1, UPS2, UPS3 and FREE. The selected method supplied a price. | A server offer covers the actual basket. A delivery method still identifies the service on an order. |
| What happens after a timeout? | Package A already saved checkout and payment identities and could recover an accepted request. | The identity also protects the quoted terms. A pending success can block a repeat purchase. |
| Which units can leave? | Financial and stock processing existed. There was no B2 parcel ledger. | Operators see balances by order line, actual packing and handover evidence. |
| What can the buyer see? | Order and payment information alone could not explain a split shipment. | The owner sees trustworthy dispatch progress and contents, with tracking text when supplied. |

For the starting point compare [ProductVariant.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/10f98ab0f5c158dcb8653e6a7c4b943b339fc868/Main/LiliShop.Domain/Entities/ProductVariant.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/10f98ab0f5c158dcb8653e6a7c4b943b339fc868/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) and [checkout-delivery.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/32140a5992cd38c028d8ac3e5e9354f162832e4a/src/app/features/user-area/checkout/checkout-delivery/checkout-delivery.component.html). The [B0 review](#18-references-and-source-map) separates the **price paid by the customer** from a possible future **cost charged by a carrier**. Only the first enters the current calculation. A carrier quote, contract or label is unnecessary for a merchant-defined flat rate.

## 4 The journey and system boundaries

### 4.1 From basket to handover

```mermaid
flowchart TD
    A[Customer builds a basket]:::blue --> B[Check address and quote Standard Delivery]:::purple
    B --> C{Offer accepted and still valid?}:::orange
    C -->|No| D[Correct details or obtain new offer]:::red
    C -->|Yes| E[Save purchase and prepare Stripe payment]:::purple
    E --> F[Customer confirms payment]:::blue
    F --> G{Payment verified by shop?}:::orange
    G -->|Uncertain| H[Wait or review payment evidence]:::red
    G -->|Yes| I[Process inventory and create invoice]:::purple
    I --> J[Allocate eligible units to parcels]:::purple
    J --> K[Confirm packing and actual weight]:::purple
    K --> L[Hand to carrier and record dispatch]:::green
    L --> M[Customer sees dispatched units]:::blue
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

Read down the successful path. Each decision can stop the next action. An offer reserves no stock. A paid order can still need stock processing. The last event in the shop is a handover recorded by an operator.

In the flowcharts, blue represents customer or browser actions, purple application work, orange a decision, green a successful result, red a block or review and grey stored evidence. Labels also describe each outcome without colour.

### 4.2 What each milestone proves

| Milestone | Evidence gained | Question still open |
| --- | --- | --- |
| Offer | A price and box limits were valid at a particular time. | Will the basket still qualify on submission? |
| Accepted checkout | The shop saved one purchase with exact amounts. | Will the provider accept the payment? |
| Payment verification | A matching successful payment passed the shop's checks. | Have stock and invoice processing completed? |
| Inventory processing | Reserved units were accounted for against the purchased lines. | Is a valid invoice and complete processing record available? |
| Invoice | The shop has a financial document for this order. | Which parcel will contain each unit? |
| Allocation | Specific units belong to a draft or later parcel. | Was the box packed within its limit? |
| Packing | An operator recorded the actual packed weight. | Has the carrier physically taken it? |
| Dispatch | The operator confirmed handover and identified the carrier. | Did the recipient receive the parcel? |

Package A supplies the durable part of checkout. **Durable** means that the shop can find the same purchase after a browser closes or a network response is lost. A **PaymentIntent** is Stripe's record of a payment in progress. A **webhook** is a server message from Stripe. A background worker checks it against the saved payment attempt. Verification creates a **fulfillment handoff**, the instruction to process that paid purchase. Package A's fulfillment here covers stock and invoicing. B2 handles the physical work later. Email delivery has its own recovery path.

### 4.3 High-level architecture

```mermaid
flowchart TD
    U[Angular checkout and My Orders]:::blue --> API[ASP.NET Core controllers]:::purple
    O[Angular Purchase Operations]:::blue --> API
    API --> P{Identity and access policy}:::orange
    P --> C[Quote and checkout services]:::purple
    P --> S[Queue and shipment services]:::purple
    C --> D[Domain money and parcel rules]:::purple
    C --> DB[(EF Core and SQL Server)]:::grey
    S --> DB
    C --> T[Stripe provider]:::purple
    U -->|Card confirmation| T
    T -->|Signed event| W[Webhook and payment inbox]:::purple
    W --> DB
    DB --> J[Verification and fulfillment workers]:::purple
    J --> DB
    J --> E[Invoice and separate email processing]:::green
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

The browser asks for decisions and displays results. The API authenticates users, accepts structured requests and returns safe responses. A **DTO** is the data shape used at such a boundary. The application project defines contracts and helpers. The domain holds entities and rules that can run without a network. Many workflows live in the infrastructure project because they coordinate SQL transactions, external payment calls and jobs. SQL Server enforces keys and constraints across all running API instances.

The checkout identity is a server-recognized request key. It allows **idempotent** retries, where repeating the same request has the same business effect as completing it once. The payment inbox is the database record of provider messages awaiting or recording a decision. A **revision** is a version used to detect changes. A shipping rate revision identifies a set of terms. A parcel revision identifies a step in its history.

The webhook has its own trust boundary. Stripe authenticates the event through a signature over the raw body. An administrator's browser cannot supply that evidence. The queue reads what the workers committed. It cannot grant financial approval.

### 4.4 Customer checkout sequence

```mermaid
sequenceDiagram
    actor Buyer
    participant UI as Angular
    participant API as Shop API
    participant DB as SQL Server
    participant Stripe
    Buyer->>UI: Enter address
    UI->>API: Request delivery
    API->>DB: Save offer
    API-->>UI: Price and expiry
    Buyer->>UI: Accept and review
    Buyer->>UI: Submit order
    UI->>API: Submit terms
    API->>DB: Claim and save
    API->>Stripe: Prepare payment
    API->>DB: Order and holds
    API-->>UI: State and totals
    UI->>API: Get confirmation
    UI->>Stripe: Confirm with Elements
    Stripe-->>API: Signed event
    UI->>API: Read checkout status
    API-->>UI: Current status
```

The buyer's click on **Accept shipping cost** selects the displayed terms in Angular. The database claim happens later, on a successful new checkout start. Stripe Elements hosts the card fields. The final status read can arrive before the event worker finishes. A browser success screen must allow for that delay.

## 5 Implementation stages and functional requirements

Jump to [B0](#51-b0--architecture-review), [B1.1](#52-b11--variant-weight-preservation-and-editing), [B1.2](#53-b12--delivery-country-support), [B1.3](#54-b13--standard-parcel-calculation), [B1.4](#55-b14--persisted-shipping-quotes), [B1.5](#56-b15--secure-acceptance-and-durable-checkout), [B2.1](#57-b21--draft-parcel-allocation), [B2.2](#58-b22--administrative-dispatch-queue), [B2.3](#59-b23--simplified-creation-and-packing-confirmation), [B2.4](#510-b24--manual-dispatch-and-order-shipping-status), [B3](#511-b3--carrier-integration-deliberately-postponed), [B4](#512-b4--customer-visibility-and-checkout-cleanup), [Post-B4](#513-post-b4--stripe-compatibility-and-unresolved-payments), [Post-B4.2](#514-post-b42--database-driven-packing-eligibility) or [deployment](#515-deployment--separate-switches-for-separate-risks).

Each entry gives the business reason, the design and a small case to check. The identifiers refer to [the rules](#6-business-rules-and-technical-safeguards). The linked algorithms give the exact decision order. [Schema](#7-database-design-and-migration-inventory), [API](#9-http-api-contracts-and-examples), [Angular](#11-angular-workflows) and [test evidence](#14-testing-and-verification) supply the shared implementation detail. The [commit map](#18-references-and-source-map) preserves the order of changes.

### 5.1 B0 — Architecture review

The old price selector made it easy to add another method, yet it could offer the same terms for an empty box and an oversized basket. The team needed a domestic service, a purchase record that would survive changes and a way to send parts of an order. B0 reviewed the existing financial boundaries first. It proposed a staged approach with a single warehouse assumption, separate offer and acceptance, then operational parcels. It introduced no runtime service or table. Check the original review against the later migrations. A proposed carrier label or zone in the review alone supplies no capability.

### 5.2 B1.1 — Variant weight preservation and editing

A price correction on a batch of variants could lose the weight needed for later calculation. The requirement was to keep an untouched second SKU intact, while allowing an explicit clear. The editor carries grams through loading, validation and serialization. The update DTO records whether the field was supplied. The service reuses the existing nullable weight column and leaves inventory corrections on their existing path. Under V01–V02 a 480 g row remains 480 g after a price-only edit. Test both rows and an intentional clear in the [editor and service tests](#14-testing-and-verification).

### 5.3 B1.2 — Delivery country support

A postal code alone did not identify a country. Defaulting all old addresses to Germany would create a false history. B1.2 added optional codes to the account address and the order's own address. The forms can carry a supplied country. The serializer preserves old country-less purchase identities. Under D01–D03, a lower-case `de` with surrounding spaces becomes `DE` while an old order still has an unknown country. [Algorithm 1](#81-algorithm-1--country-and-address) separates storing an address from qualifying for shipping. Check the country, account update and old hash tests.

### 5.4 B1.3 — Standard parcel calculation

Previously a method price said nothing about fit. The shop needed a predictable price for one eligible parcel, including its packaging, with no external service dependency. The calculator takes the time, merchandise, items and rules as inputs. B1 originally used explicitly approved IDs for fit. The [current profile](#514-post-b42--database-driven-packing-eligibility) replaced that input for new sales. No table or browser purchase flow changed at this step. Under R01–R08, 2,900 g of goods plus a 100 g box meets a 3,000 g ceiling exactly. Test one gram more, time boundaries and competing rules using [algorithms 3–6](#83-algorithm-3--eligibility).

### 5.5 B1.4 — Persisted shipping quotes

An on-screen estimate could become stale while a customer read the review page. The API began saving offers with an owner, expiry and a fingerprint, a compact value calculated from the evidence. Angular could show a preview and ask for validation again. The new `ShippingQuotes` table contained offers only at this stage. Under Q01–Q05 a second buyer cannot reuse the first buyer's quote. Change a quantity and verify that [revalidation](#89-algorithm-9--revalidate-an-unaccepted-offer) rejects the old terms. B1.4 alone did not change the payment amount.

### 5.6 B1.5 — Secure acceptance and durable checkout

Showing a quote alongside a method price left two possible totals. The new path carries one choice through Delivery, Review, Payment, order and invoice. The server assigns a draft request key, binds the method and claims an offer in the same transaction that records the purchase. Nullable references preserve earlier sessions. Under Q06–Q09 and P01–P04, a lost response followed by a retry returns the original purchase even after offer expiry. Check [algorithm 10](#810-algorithm-10--atomic-quote-acceptance) with concurrent starts and one changed amount. B4 later closed the old path for new orders.

### 5.7 B2.1 — Draft parcel allocation

Stock deduction could prove a paid unit was accounted for, yet two operators could still try to put it in different boxes. B2.1 added shipments, contents and an action history linked to completed work. The SuperAdmin order panel can allocate a subset or void a draft. Under L01–L07 the first allocation of two out of three leaves one. An older view cannot claim two more. Check [algorithms 12–13](#812-algorithm-12--remaining-quantities) with simultaneous commands, a retry and a void.

### 5.8 B2.2 — Administrative dispatch queue

Opening every checkout to find work was slow and hid incomplete records. The queue computes readiness from the same evidence used for writes. Search, filters and a page cursor let an operator find one partially allocated order and open its parcels. No second status table needs synchronizing. Under L01 and L08, a fully allocated draft order can still have zero units dispatched. Check sparse pages, ordering and access in the queue tests.

### 5.9 B2.3 — Simplified creation and packing confirmation

Most eligible baskets fit one standard parcel. Entering all quantities by hand added mistakes, and a draft alone recorded no physical check. One command now allocates all remaining eligible units. A separate command records measured grams and optional packaging on an action. Under K01–K04 a 3,001 g result fails a 3,000 g limit. The draft stays available for investigation. The operator can void a draft and plan smaller parcels manually. Check [packing](#814-algorithm-14--confirm-packing) with missing historical rules and duplicate confirmation.

### 5.10 B2.4 — Manual dispatch and order shipping status

A packed box can wait overnight. Buyers need a dependable distinction between that box and one already handed over. A SuperAdmin confirms handover, names the carrier and may record a tracking number. The new action fields preserve who recorded it and when. Under H01–H05 one of three units dispatched means partial progress. A later issue adds evidence while keeping the handover. Check [dispatch](#815-algorithm-15--manual-dispatch) and progress with two parcels and a repeated command.

### 5.11 B3 — Carrier integration deliberately postponed

Manual handover meets the current need. Carrier contracts, credentials, labels and tracking updates would introduce outside systems and failures that require separate decisions. The implementation stops at recording carrier and optional tracking text. There is no B3 migration, label request or delivery event to test. Check H01–H05 and the customer projection to see the boundary. [Future work](#16-maintenance-and-future-development) explains what would need to change.

### 5.12 B4 — Customer visibility and checkout cleanup

A new buyer could see legacy options, and a returning buyer could see a paid order without knowing what had left. B4 made the quote the only new purchase path and projected safe dispatch information into existing owner reads. A **projection** selects the facts suitable for one audience. No new table was needed. Under P01 and U01–U04 a missing rule blocks Review, while an old order remains readable. Check [algorithm 17](#817-algorithm-17--customer-shipment-projection), a foreign order ID and the checkout component tests.

### 5.13 Post-B4 — Stripe compatibility and unresolved payments

A validly signed success could use an event format the installed library rejected. A saved checkout could also leave a buyer stuck between a warning and a disabled Review action. Aligning the library and event version addressed the format. The status view and overlap checks protect a reviewed payment while allowing a separate eligible purchase after admission reopens. They reuse inbox, order and session evidence. Under P05–P09 the original items remain protected across basket IDs. Test [algorithm 11](#811-algorithm-11--protect-an-unresolved-payment) with a late success and different items. [The incident notes](#154-the-sandbox-version-incident-and-safe-reopening) distinguish prevention from resolution.

### 5.14 Post-B4.2 — Database-driven packing eligibility

Copying variant IDs into settings required a deployment change for every new SKU. The same number could refer to a different item in another database. One nullable profile code now records explicit approval in the catalog. A saved row version lets the server detect a stale edit. Old ID rules remain available to prove earlier purchases. An optional threshold can be omitted for a flat rate. The editor and customer wording changed in both languages. Under V03–V06 and Q09, test a new 500 g variant before and after approval, then change its weight and verify [historical packing](#818-algorithm-18--verify-historical-shipping-rules).

### 5.15 Deployment — Separate switches for separate risks

A valid price does not establish that a payment environment is safe. Local and hosted sandboxes have separate identity checks. Settings control offers, while an audited database control governs new starts. A slot can have correct rates and still be paused. Under P01 and P08 compare both status reads, inspect the destination version and test a rejected basket before any approved reopening. [The deployment procedure](#15-configuration-and-deployment) also covers migrations and rollback.

## 6 Business rules and technical safeguards

The 56 rules below group decisions by the person or system that makes them. The middle column of each table states the shop's rule and its purpose. The last column describes what the software does if the condition fails. File links above a group identify its enforcement points. The [traceability table](#142-rule-to-test-traceability) links the same identifiers to tests.

### 6.1 Catalog and physical fit

Enforcement runs through [ProductVariantToUpdateDto.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Products/ProductVariantToUpdateDto.cs), [ProductVariantService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/ProductVariantService.cs), [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs) and [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| V01 | One sellable variant carries its own weight. Measure whole grams so size differences remain visible. | A supplied non-null weight must be a positive integer. An unknown weight may be stored but blocks approval and shipping. |
| V02 | Editing another field must preserve the previous measurement. | Omission keeps the value. Explicit null clears it. The batch validates supplied weights. Stock on an existing row follows inventory operations. |
| V03 | Only active products and active variants qualify for a new offer. A price must be valid money and inventory must be tracked. | Query active choices for the given product. Reject a missing, ambiguous or untracked choice and an invalid server price. |
| V04 | Stock promised elsewhere cannot be offered twice. | Compare on-hand minus reserved with the combined requested quantity. Reject shortage. A later reservation has its own conditional update. |
| V05 | The merchant must confirm physical fit in every allowed combination. A light object can be too large. | Only an active, positively weighted variant can receive `standard-v1`. A missing or mismatched code blocks the offer. New and migrated rows start without approval. |
| V06 | Material changes need a new fit decision. A price edit alone gives no new information about fit. | Changing weight, SKU beyond a case-only change or defining attribute selections, or deactivating the variant, clears approval unless a valid explicit approval applies. Explicit null revokes. A stale version or missing required version on a persisted approval edit causes a conflict. Reload and reassess. |

The editor records a merchant decision. It does not measure dimensions. A profile identifies a shared packing promise. Changing the box or increasing the permitted combinations requires a fresh physical assessment even if all the weights still fit.

### 6.2 Destination

See [DeliveryCountryCode.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Common/Helpers/DeliveryCountryCode.cs), [ApplicationUserService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/ApplicationUserService.cs), [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs) and [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| D01 | Preserve unknown historical countries. A saved address can outlive the account's current address. | Nullable columns, omission-aware account updates and omission of absent country data in the old serialized shape protect earlier purchases. Explicit null can clear the account code. |
| D02 | Use recognized ISO 3166-1 alpha-2 codes. Limit today's service to Germany. | Trim and uppercase two ASCII letters and check the supported code list. Invalid input fails validation. An absent country fails a new quote. A valid foreign code is unsupported for this service. |
| D03 | Standard home delivery needs a usable street address. | Require names, street, city, state and postal code. Reject control characters, invalid German postal format, streets without the expected number or recognized pickup prefixes. This syntax check cannot prove the address exists. |

### 6.3 Service and price

See [ShippingRateRule.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/ShippingRateRule.cs), [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs), [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs). The figures in this guide are **synthetic sandbox examples**. €6.25, €100, 100 g, 3,000 g and three units are configurable. They have no universal commercial meaning.

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| R01 | This service prices German domestic orders in EUR only. | Normalize service and currency. Reject another service or destination. Invalid seller currency disables offers. |
| R02 | Sum current variant unit prices times quantities. A customer cannot set the subtotal. | Require valid nonnegative money in whole cents. Reject fractional cents and out-of-range values. The quoted payment total must be €0.50 through €999,999.99 inclusive. |
| R03 | Use one unambiguous active revision at the evaluation time. | Require a nonblank revision, valid start and later end. Start is inclusive, end exclusive. Reject overlaps, duplicate trimmed revisions, invalid entries or a gap at the current time. |
| R04 | The flat rate is mandatory. A deliberate zero rate is valid. | A missing or invalid rate fails configuration validation. The caller cannot interpret failure as zero. |
| R05 | Compare the merchandise subtotal with an optional free threshold before adding shipping. | At or above the threshold charge zero. Omission keeps the flat rate. Zero qualifies every otherwise eligible basket. Invalid threshold blocks calculation. |
| R06 | Include the box once. Weight and item count both limit one parcel. | Require positive packaging grams, a higher maximum and positive maximum units. Reject a count or gross weight above its limit. Equality is allowed. |
| R07 | Current rules require the supported profile. An old list cannot authorize a new purchase. | Reject an active rule containing a variant ID list, including a list mixed with a profile. Archived rules never enter new price selection. |
| R08 | A rate must be reproducible years later. | Keep trimmed revisions unique across active and archived settings. Active revisions over 100 characters or collisions with the archive disable new offers. Ambiguous historical matches block proof for the affected purchase. |

### 6.4 Offers and accepted purchases

See [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs), [ShippingQuoteConfiguration.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Config/ShippingQuoteConfiguration.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) and [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| Q01 | Only the authenticated owner can use an offer. | The API derives the owner. Foreign and missing IDs give the same missing-offer result. |
| Q02 | A new quoted checkout needs a stable basket identity. | Require a nonblank basket ID of at most 100 characters in required mode. Trim it and serialize draft key issuance with starts. Multiple offers can share a draft key. |
| Q03 | Equivalent requests must have one clear meaning. | Validate line bounds, combine duplicates, resolve actual variants and sort. Check stock after combining. Ambiguity or excessive quantity stops the offer. |
| Q04 | Set a short, bounded decision time. | Lifetime is 1–60 minutes, default 10, capped at rule end. At expiry the offer is unusable for a new purchase. Rechecking cannot extend it. |
| Q05 | Bind the delivery to its actual destination, contents and terms. | Recompute with current catalog, stock, approval and settings. Compare the fingerprint and stored fields. A changed price, weight, normalized address or quantity invalidates the offer. Stock may change if enough remains. |
| Q06 | One accepted offer belongs to at most one checkout. | Lock, recheck, conditionally claim a still-open row and link it uniquely. Concurrent losers cannot create another purchase. |
| Q07 | A retry must identify the same purchase. | Match owner, request key and normalized request hash before applying new-offer checks. Return the saved purchase after expiry. Reject a reused key with different terms. |
| Q08 | Keep the exact accepted shipping amount. | Save the purchase, quote evidence and attempt together. Use the amount on the snapshot for the order, provider and invoice. A disagreement blocks progression. |
| Q09 | Today's catalog must never rewrite yesterday's shipping evidence. | Recreate the historical binding with saved lines, destination and the exact rate revision. Missing or changed evidence blocks assisted creation and packing for quoted orders. |

### 6.5 Checkout and payment

Enforcement includes [CheckoutEnvironment.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutEnvironment.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs), [StripeCheckoutProvider.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/StripeCheckoutProvider.cs), [CheckoutInboxService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs), [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and [FulfillmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentService.cs).

| ID | Origin and purpose | Enforcement and failure |
| --- | --- | --- |
| P01 | B1/B4. New purchases require an accepted quote. | Required mode, enabled offers, existing mapped method and a valid rate are separate conditions. An unavailable path blocks new purchases. The original checkout contract is for existing requests. |
| P02 | A, extended by B1.5. One purchase has a durable financial identity. | Save immutable amounts and purchase hash. Match account, test/live mode, provider intent, checkout, attempt and metadata. Reject inconsistent association. |
| P03 | A. A timeout cannot justify a second charge. | A time-limited worker claim, called a lease, and a stable provider idempotency key protect preparation. Resolve or resume the same identity. Uncertain provider outcomes may require review. |
| P04 | A. A browser result alone cannot verify money. | Require signed evidence, matching provider success, expected and received amounts, currency, order and valid reservation evidence. Conflicts prevent normal verification and handoff. |
| P05 | A and Post-B4. A genuine message can still use an incompatible schema. | Verify the raw signature first. Reject an invalid signature. Quarantine an unsupported signed event version for review and protect starts. Align the SDK and sender. |
| P06 | A. Webhook delivery may repeat. | Persist inbox identity and content evidence. An identical delivery does not repeat the effects. A conflicting delivery for the same identity requires review. |
| P07 | Post-B4. An unresolved successful payment must stay visible. | Check matching open success receipts as well as session state. Show verification or review even after local expiry. Protect matching items and retain the original purchase. |
| P08 | A and Post-B4. Prevent new charges during unsafe operation. | Check the environment, verified buyer requirements and SQL admission flags. A pause blocks new starts. A SuperAdmin change requires a reason and the current control revision. |
| P09 | Post-B4. A genuinely different purchase may proceed when safe. | Refresh the old status and admission. Obtain a fresh offer for disjoint variants. The server checks overlap across baskets at issuance and acceptance. A new basket ID alone is insufficient. |

### 6.6 Allocation and queue

See [ShipmentEligibility.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentEligibility.cs), [FulfillmentEvidence.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentEvidence.cs), [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs), [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs) and [DispatchQueueReader.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/DispatchQueueReader.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| L01 | Only proven paid and processed purchases enter preparation. | Require verified checkout, handoff, acknowledged payment receipt, no open related payment work, completed fulfillment and matching stock and invoice evidence. An email delay alone does not disqualify an order. |
| L02 | Each parcel belongs to one eligible purchase and service. | Validate DE, EUR and a service. Check the order line against its handoff. Reject foreign, missing or conflicting evidence. |
| L03 | Only positive whole units can be assigned. | Require 1–100 distinct positive order-line IDs with positive quantities for manual creation. Reject duplicates, invalid lines and empty commands. |
| L04 | Never assign a unit twice or beyond the fulfilled amount. | Bound each line by the smaller of purchased and fulfilled. Count every non-void parcel, including dispatched ones. Reject excess or inconsistent balances. |
| L05 | Multiple parcels are allowed. A void releases only the draft allocation. | Allocate an explicit subset or all remaining eligible units. Void only a draft with a reason. No command here deducts or restores stock. |
| L06 | Operators must see and act on the same plan. | Lock and compare the expected order-plan revision. Stale competing edits fail. Refresh before deciding again. |
| L07 | A lost command response must be safe to repeat and investigate. | Actor and command ID identify an action. Replay identical normalized input. Reject different input with that key. Append the action, reason and both revisions together with the change. |
| L08 | Queue readiness must reflect current evidence. | Derive states from the plan. Show attention for blocked orders, preserve physical progress and withhold misleading available totals. An allocated unit has no implied handover. |

### 6.7 Packing and dispatch

See [Shipment.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/Shipping/Shipment.cs), [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs), [ShipmentConfiguration.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Config/ShipmentConfiguration.cs) and [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| K01 | The simple action creates one draft of the remaining eligible goods. | Refuse an empty balance, too many lines or unprovable quoted limits. Allow manual allocation where the base plan permits. Never split automatically. |
| K02 | Confirm only an eligible, nonempty draft with the correct service. | Require positive measured gross grams. Optional packaging description has a 120-character limit. Reject invalid text and weight. |
| K03 | The accepted packing contract sets the quoted weight ceiling. | Require matching historical evidence and actual grams at or below the saved rule's maximum. For an eligible older unquoted purchase no quote-derived ceiling exists. |
| K04 | Protect confirmed contents and measurements. | Save the actor, time, grams and packaging on the Packed action. No ordinary edit, void or second packing transition exists after packing. |
| H01 | Confirm physical handover of a packed parcel only. | Require explicit confirmation, carrier up to 100 characters and optional tracking up to 120. Reject control characters, a missing carrier or the wrong state. |
| H02 | Keep the original dispatch facts. | The server timestamps the action and records the actor. A repeated identical command returns its receipt. A fresh dispatch on that parcel fails. |
| H03 | Count units handed over against all purchased units. | Zero, a positive subset and all units yield the three progress states. An awaiting-handover indication needs an eligible packed parcel. |
| H04 | An incorrect record needs a visible exception. | Allow one reasoned issue against the original dispatch, including during a subsequent eligibility block when the required evidence exists. Keep the parcel dispatched. No overwrite or automatic correction follows. |
| H05 | The shop knows only what the operator recorded. | Display dispatch time, carrier and supplied tracking text. There is no receipt or delivery confirmation state. |

### 6.8 Access and privacy

See [ProductVariantsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ProductVariantsController.cs), [ShipmentsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ShipmentsController.cs), [OperationsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/OperationsController.cs), [OrderService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/OrderService.cs) and [CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs).

| ID | Rule and reason | Enforcement and failure |
| --- | --- | --- |
| U01 | Only trusted editors grant packing approval. | Administrator or SuperAdmin policy on variant writes. Public catalog reads cannot grant approval. |
| U02 | Operational evidence and shipment commands are privileged. | Require SuperAdmin on queue, parcel and purchase operations. Derive actor from authentication. A hidden menu alone offers no protection. |
| U03 | Buyers can read only their own purchases. | Scope order reads, checkout lookup and the shipment join to the authenticated customer. Reject or withhold foreign resources. |
| U04 | Disclose only dependable customer facts. | Exclude drafts, packaging, operator identity and internal reasons. Withhold the shipping projection for disputed or inconsistent dispatch evidence. Historical records can lack this section. |

## 7 Database design and migration inventory

The database answers three long-lived questions. Which offer became a purchase? Which paid lines were processed? Which parcel used those lines? Read the diagrams from parent to dependent. `||` means exactly one, `o|` or `|o` means zero or one and `o{` means zero or many. PK identifies a row, FK points to another table and UK marks a unique value. A composite key uses several values together. The diagrams show selected keys. The tables below describe all Package B additions.

### 7.1 Migration order

| EF Core migration | Affected objects and reason |
| --- | --- |
| [20261217144645_B12DeliveryCountryCodes.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261217144645_B12DeliveryCountryCodes.cs) | Adds nullable country codes to account and saved delivery addresses. |
| [20261217162433_B14ShippingQuotes.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261217162433_B14ShippingQuotes.cs) | Creates the offer table, ownership relationship and owner and expiry indexes. |
| [20261217173645_B15AcceptedShippingQuotes.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261217173645_B15AcceptedShippingQuotes.cs) | Adds three offer fields, the draft lookup and a unique optional quote link from checkout. |
| [20261217223030_B21ParcelAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261217223030_B21ParcelAllocation.cs) | Adds a fulfillment-line alternate key and creates shipments, shipment items and actions with their keys, checks and indexes. |
| [20261218125813_B23PackingConfirmation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261218125813_B23PackingConfirmation.cs) | Adds measured grams and packaging to actions. Replaces state and command checks to permit packing. |
| [20261218132748_B24ManualDispatch.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261218132748_B24ManualDispatch.cs) | Adds carrier and tracking to actions. Replaces state and command checks to permit dispatch and issue reporting. |
| [20261220113548_PostB42VariantPackingProfile.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/20261220113548_PostB42VariantPackingProfile.cs) | Adds a nullable profile to variants. Leaves every prior variant unapproved by default. |

These seven migrations introduce **four tables**. None of the Package B columns listed below has a SQL default constraint. Required fields come from the writer. New nullable fields can remain SQL `NULL` on older rows. Constraint changes at B2.3 and B2.4 preserve earlier legal rows. The final model is in [ShopDbContextModelSnapshot.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Migrations/ShopDbContextModelSnapshot.cs). A default in C# or JSON is a different mechanism from a database default.

### 7.2 Catalog and customer addresses

```mermaid
erDiagram
    Products ||--o{ ProductVariants : defines
    ProductVariants ||--o| InventoryItems : tracks
    AspNetUsers ||--o| Address : saves
    AspNetUsers ||--o{ ShippingQuotes : owns
    Products {
        int Id PK
    }
    ProductVariants {
        int Id PK
        int ProductId FK
        int WeightGrams "nullable"
        string PackingProfileCode "nullable"
    }
    InventoryItems {
        int Id PK
        int ProductVariantId FK, UK
    }
    AspNetUsers {
        int Id PK
    }
    Address {
        int Id PK
        int ApplicationUserId FK, UK
        string CountryCode "nullable"
    }
    ShippingQuotes {
        guid Id PK
        int OwnerId FK
    }
```

A product can have many variants. Each variant can have one inventory row. An account can save one address and own many offers. The offer does not point to that editable address. It carries a country and a fingerprint that covers the supplied address. This lets a customer move house without changing an old order.

| Existing table | Added field or constraint | Nullability and meaning |
| --- | --- | --- |
| `Address` | `CountryCode varchar(2)` | Nullable. Current account country. |
| `Orders` | `ShipToAddress_CountryCode varchar(2)` | Nullable. Part of the address stored in the order row. No FK to `Address`. |
| `ProductVariants` | `PackingProfileCode nvarchar(32)` | Nullable. No reference table, automatic approval or backfill. The service validates the recognized code. |
| `CheckoutSessions` | `ShippingQuoteId uniqueidentifier` | Nullable FK to `ShippingQuotes.Id` with restricted delete. Unique filtered `IX_CheckoutSessions_ShippingQuoteId` for non-null values. |
| `FulfillmentLines` | `AK_FulfillmentLines_OrderItemId_HandoffId` | Unique alternate key over two existing required columns for the composite contents FK. |

`ProductVariants.WeightGrams` already existed as a nullable integer. Product ID, SKU, price, inventory counters and the variant concurrency token also predate the final approval change. Package A already held request and purchase hashes, saved purchase JSON, provider association, order money snapshots, stock reservations, fulfillment and invoice records. There is no new price column on `Products` and no shipping-rate table.

### 7.3 Offers, sessions and orders

```mermaid
erDiagram
    ShippingQuotes |o--o| CheckoutSessions : accepted_for
    CheckoutSessions ||--o| CheckoutPaymentAttempts : prepares
    Orders |o--o| CheckoutSessions : linked_from_session
    CheckoutPaymentAttempts |o--o| Orders : referenced_by_order
    DeliveryMethods ||--o{ Orders : identifies
    Orders |o--o{ OrderItems : contains
    ProductVariants |o--o{ OrderItems : referenced_by_line
    ShippingQuotes {
        guid Id PK
        int DeliveryMethodId "nullable logical ID"
    }
    CheckoutSessions {
        guid Id PK
        int OwnerId
        guid RequestKey
        guid ShippingQuoteId FK, UK "nullable"
        int OrderId FK, UK "nullable"
    }
    CheckoutPaymentAttempts {
        guid Id PK
        guid CheckoutId FK, UK
    }
    Orders {
        int Id PK
        guid CheckoutAttemptId FK, UK "nullable"
        int DeliveryMethodId FK
    }
    OrderItems {
        int Id PK
        int OrderId FK "nullable"
        int ProductVariantId FK "nullable"
    }
    ProductVariants {
        int Id PK
    }
    DeliveryMethods {
        int Id PK
    }
```

An unused offer has no session. An older session can have no offer. A new accepted checkout has an attempt before it necessarily has an order. The order and session links are separate optional unique relationships. The owner on the session is checked by the application. The quote has a real user FK. The quote's method ID is validated in code, while the order has the actual delivery-method FK. EF permits nullable order and variant links on order items. New checkout validates a much tighter purchase shape.

The unique `(OwnerId, RequestKey)` session index protects the purchase identity. Attempts have a unique checkout link, unique provider key and a unique provider-account, mode and non-null intent combination. These older constraints work together with the new unique quote link.

**ShippingQuotes** persists the original offer and its possible acceptance. See [ShippingQuote.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/ShippingQuote.cs) and [ShippingQuoteConfiguration.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Config/ShippingQuoteConfiguration.cs).

| Column | SQL Server type | Required | Meaning |
| --- | --- | --- | --- |
| `Id` | `uniqueidentifier` | Yes | PK generated for an offer. |
| `OwnerId` | `int` | Yes | FK to `AspNetUsers.Id` with cascade delete on that relationship. A linked checkout restricts deletion of its quote. |
| `BasketId` | `nvarchar(100)` | No | Basket identity. Required by the purchase-capable path. |
| `CountryCode` | `varchar(2)` | Yes | Normalized destination. |
| `Service` | `varchar(32)` | Yes | Service code, currently `standard`. |
| `RuleVersion` | `nvarchar(100)` | Yes | Exact trimmed rate revision. |
| `BindingHash` | `varchar(64)` | Yes | Digest of normalized purchase and rate inputs. |
| `LinesJson` | `nvarchar(max)` | Yes | Sorted products, variants, quantities, minor unit prices and unit weights. No line FKs to mutable catalog rows. |
| `Currency` | `varchar(3)` | Yes | Currency code. |
| `PackedWeightGrams` | `int` | Yes | Calculated whole-basket weight including packaging. |
| `Subtotal`, `Shipping`, `Total` | `decimal(18,2)` each | Yes | Merchandise, customer shipping cost and sum. |
| `CreatedAt`, `ExpiresAt` | `datetimeoffset` each | Yes | Offer interval. |
| `AcceptedAt` | `datetimeoffset` | No | Time of the one successful claim. |
| `DeliveryMethodId` | `int` | No | Mapped method for checkout-capable offers. |
| `DraftRequestKey` | `uniqueidentifier` | No | Shared purchase identity before acceptance. |

`IX_ShippingQuotes_OwnerId` and `IX_ShippingQuotes_ExpiresAt` support lookup. `IX_ShippingQuotes_OwnerId_BasketId_DraftRequestKey` covers rows where the key is present. It is intentionally nonunique. New offers can coexist. Only one session may use an owner/key. The offer table has no additional business check constraint. Service validation supplies the time, amount and profile checks. Expiry closes an offer for new use. It does not erase the evidence needed by an accepted purchase.

### 7.4 From financial evidence to fulfilled lines

```mermaid
erDiagram
    Orders ||--o| FulfillmentHandoffs : releases
    CheckoutPaymentAttempts ||--o| FulfillmentHandoffs : verifies
    FulfillmentHandoffs ||--o| FulfillmentExecutions : starts
    Orders ||--o| Invoices : documents
    Invoices |o--o| FulfillmentExecutions : completes
    FulfillmentExecutions ||--o{ FulfillmentLines : records
    OrderItems ||--o| FulfillmentLines : proves
    Orders {
        int Id PK
    }
    CheckoutPaymentAttempts {
        guid Id PK
    }
    FulfillmentHandoffs {
        guid Id PK
        int OrderId FK, UK
        guid AttemptId FK, UK
    }
    FulfillmentExecutions {
        guid HandoffId PK, FK
        int InvoiceId FK, UK "nullable"
    }
    FulfillmentLines {
        int OrderItemId PK, FK
        guid HandoffId FK
        int ProductVariantId FK
        int ReservationId FK, UK
        int DeductionId FK, UK
    }
    OrderItems {
        int Id PK
    }
    Invoices {
        int Id PK
        int OrderId FK, UK
    }
```

An order and a payment attempt each identify at most one handoff. Its execution uses the same ID as its primary key. A fulfilled line references the **execution** by `HandoffId`. It also names a variant, one inventory reservation and one deduction transaction. The unique reservation and deduction references prevent reuse by a second line. The line links point to `ProductVariants.Id`, `InventoryReservations.Id` and `InventoryTransactions.Id`. An execution can be incomplete while its invoice ID is null. B2 checks completion and the actual invoice before permitting normal operations.

### 7.5 Parcel contents and action history

```mermaid
erDiagram
    FulfillmentHandoffs ||--o{ Shipments : permits
    Shipments ||--o{ ShipmentItems : contains
    FulfillmentLines ||--o{ ShipmentItems : supplies
    Shipments ||--o{ ShipmentActions : records
    FulfillmentHandoffs {
        guid Id PK
    }
    FulfillmentLines {
        int OrderItemId PK, FK
        guid HandoffId FK
    }
    Shipments {
        guid Id PK
        guid HandoffId FK
        int Revision
    }
    ShipmentItems {
        guid ShipmentId PK, FK
        int OrderItemId PK, FK
        guid HandoffId FK
        int Quantity
    }
    ShipmentActions {
        int ActorId PK
        guid CommandId PK
        guid HandoffId FK
        guid ShipmentId FK
        long Revision
        int ShipmentRevision
    }
```

A handoff can support several boxes. One fulfilled line can contribute units to several boxes, once per box. Both composite item links include the same handoff ID. This prevents a parcel from borrowing an unrelated order's line. The action also references the parcel through its handoff. There is no direct shipment-to-order FK. The diagram shows database cardinalities. The service creates a draft with contents and its first action together.

**Shipments** holds the latest state of each parcel.

| Columns | SQL Server type | Required | Purpose |
| --- | --- | --- | --- |
| `Id` | `uniqueidentifier` | Yes | PK. |
| `HandoffId` | `uniqueidentifier` | Yes | Restricted FK to `FulfillmentHandoffs.Id`. |
| `Service` | `nvarchar(max)` | Yes | Saved service for the parcel. |
| `CreatedAt` | `datetimeoffset` | Yes | Draft creation time. |
| `State` | `nvarchar(20)` | Yes | Current physical preparation state. |
| `Revision` | `int` | Yes | Parcel version used to protect transitions. |
| `VoidedAt` | `datetimeoffset` | No | Required only when voided. |

The alternate key `(HandoffId, Id)` supports both dependent tables. `CK_Shipments_State` permits Draft at 1, Packed at 2 or Dispatched at 3 or 4 with no void time. Voided requires revision 2 and a void time. Revision 4 retains the original dispatch after an issue.

**ShipmentItems** preserves the exact contents, including after a void.

| Columns | SQL Server type | Required | Purpose |
| --- | --- | --- | --- |
| `ShipmentId` | `uniqueidentifier` | Yes | First PK part. |
| `OrderItemId` | `int` | Yes | Second PK part. |
| `HandoffId` | `uniqueidentifier` | Yes | Common parent evidence for both links. |
| `Quantity` | `int` | Yes | `CK_ShipmentItems_Quantity` requires greater than zero. |

The restricted FKs are `(HandoffId, ShipmentId) → Shipments(HandoffId, Id)` and `(OrderItemId, HandoffId) → FulfillmentLines(OrderItemId, HandoffId)`. Their indexes are `IX_ShipmentItems_HandoffId_ShipmentId` and `IX_ShipmentItems_OrderItemId_HandoffId`. A single-row check cannot count other parcels. The service checks the aggregate balance inside the locked operation.

**ShipmentActions** is the append-only application history and the receipt for each successful command.

| Columns | SQL Server type | Required | Purpose |
| --- | --- | --- | --- |
| `ActorId` | `int` | Yes | Administrator ID, first PK part. No user FK here. |
| `CommandId` | `uniqueidentifier` | Yes | Retry identity, second PK part. |
| `HandoffId`, `ShipmentId` | `uniqueidentifier` each | Yes | Restricted composite FK to `Shipments(HandoffId, Id)`. |
| `RequestHash` | `varchar(64)` | Yes | Detects changed command input. |
| `Action` | `nvarchar(20)` | Yes | Type of accepted operation. |
| `Reason` | `nvarchar(300)` | Yes | Operator reason or service-generated explanation. |
| `Revision` | `bigint` | Yes | Sequence across the whole handoff. |
| `ShipmentRevision` | `int` | Yes | Sequence within one parcel. |
| `CreatedAt` | `datetimeoffset` | Yes | Server time of the operation. |
| `PackedWeightGrams` | `int` | No | Actual gross weight on Packed. |
| `Packaging` | `nvarchar(120)` | No | Optional packaging note on Packed. |
| `Carrier` | `nvarchar(100)` | No | Required carrier on Dispatched. |
| `TrackingNumber` | `nvarchar(120)` | No | Optional tracking text on Dispatched. |

`IX_ShipmentActions_HandoffId_ShipmentId` supports the FK. Unique `IX_ShipmentActions_HandoffId_Revision` prevents two actions taking the same order-plan revision. Unique `IX_ShipmentActions_ShipmentId_ShipmentRevision` prevents duplicate parcel steps.

`CK_ShipmentActions_Command` requires a positive actor, positive plan revision and nonempty reason. Created uses parcel revision 1, Voided or Packed uses 2, Dispatched uses 3 and DispatchIssue uses 4. Packed requires positive grams. Other actions must have both packing fields null. Dispatched requires a nonempty carrier and any supplied tracking value must be nonempty. Other actions must have both dispatch fields null. These shape checks complement the transition checks in [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs) and [ShipmentConfiguration.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/Config/ShipmentConfiguration.cs). Application history is append-only by design. The checks alone do not provide a tamper-proof database.

## 8 Algorithms and workflow diagrams

All plain-text algorithm blocks in this chapter are **pseudocode**. They describe the decisions in order, without copying framework syntax. A rejection stops the operation unless an explicit retry or recovery path is shown. Assume an approved sandbox rule with the sample limits in [configuration](#151-local-development).

### 8.1 Algorithm 1 — Country and address

**Input** is an address and its intended use. **Output** is a normalized address or a validation error. Follow `TryNormalize` in [DeliveryCountryCode.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Common/Helpers/DeliveryCountryCode.cs), `NormalizeAddress` in [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs) and `NormalizeDestination` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
if account update omits country: retain stored country
if a non-null country is supplied:
    trim it, require two ASCII letters, uppercase and check the ISO list
    reject invalid input
for a purchase: trim each of the six required fields, require 1 to 200 characters
for a new standard offer:
    require a country and require DE
    require five ASCII postal digits and no controls in the other cleaned fields
    require the street pattern and reject recognized pickup addresses
return the cleaned address
```

`Musterweg 12a` with `10115` and `de` passes these shape checks. `Packstation 12` fails. The street pattern looks for a letter and a space before a trailing house number, with optional letter and range or slash suffix. The pickup check covers Packstation, Postfiliale, Postfach and Paketshop prefixes followed by whitespace, a digit or the end. A valid Austrian account address still fails this German service.

### 8.2 Algorithm 2 — Canonical basket and variant resolution

**Input** is a list of product IDs, optional variant IDs and quantities. **Output** is a stable ordered list of actual variants. Canonical means that equivalent input is expressed consistently. See `NormalizeLines` and `ResolveTrackedVariant` in [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs) and `ResolveItemsAsync` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
require 1 to 100 lines, positive IDs where present and 1 to 1000 units per line
group by product and supplied variant, sum quantities, sort by both IDs
reject any combined quantity above 1000
load active choices for active products with inventory data
for each group: require exactly one matching active choice with inventory
combine by resolved variant ID and sort by variant ID
reject any resolved quantity above 1000 and check sellability
return resolved items
```

If product 7 has just one active variant 71, one unspecified unit and one explicit unit of 71 resolve to two units. With two active choices the unspecified line is ambiguous. The 1,000 bound protects the request. The parcel rule can impose a much smaller limit.

### 8.3 Algorithm 3 — Eligibility

**Input** is resolved items, seller currency, destination, selected rule and purchase context. **Output** is permission to calculate a price or a failure. See `CheckSellable` in [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs), `EvaluateAsync` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and `Calculate` in [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs).

```text
require a supported service, DE address and EUR
for each resolved item:
    require available stock >= combined requested quantity
    require a valid server price
for a checkout-capable offer: reject overlap with protected purchases
select the effective rule
for each resolved item:
    require a positive whole weight and active variant approved for the profile
    accumulate units and gross weight, rejecting excess before pricing
```

A 200 g scarf with five on hand and four reserved qualifies for at most one unit. Without physical approval even that one fails. The API checks stock and protected purchases before asking the pure calculator to check the parcel.

```mermaid
flowchart TD
    A[Request offer]:::blue --> B{Settings and method valid?}:::orange
    B -->|No| C[Service unavailable]:::red
    B -->|Yes| D{DE address and sellable items?}:::orange
    D -->|No| E[Correct address or basket]:::red
    D -->|Yes| F{Protected purchase overlaps?}:::orange
    F -->|Yes| G[Check previous payment]:::red
    F -->|No| H{One valid rate?}:::orange
    H -->|No| C
    H -->|Yes| I{Approved fit, units and grams?}:::orange
    I -->|No| E
    I -->|Yes| J[Calculate price and save offer]:::green
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

This is the purchase-capable path. For example, an absent rate is an operator problem. Removing an overweight unit is a possible customer action. Neither failure yields an offer at zero cost.

### 8.4 Algorithm 4 — Calculated packed weight

**Input** is units, grams and selected packaging limits. **Output** is the calculated gross weight. See [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs).

```text
count = 0
gross = packaging grams
for each eligible item:
    add quantity to count
    reject if count exceeds MaxItems
    add unit grams × quantity to gross using wide integer arithmetic
    reject if gross exceeds MaxPackedWeightGrams
return gross
```

Two 650 g units and one 400 g unit give `2 × 650 + 400 + 100 = 1,800 g`. Four 100 g units fail the three-unit rule even though they are light. Packing later uses a scale reading for each actual parcel.

### 8.5 Algorithm 5 — Applicable rate

**Input** is the approved schedule and evaluation time. **Output** is a single rate or a configuration error. See `HasValidSettings` and `Calculate` in [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs) and the additional settings checks in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
reject missing rules, malformed entries and active revisions reused in the archive
sort the approved rules by start time
for each rule:
    validate revision, window, amounts, supported profile and limits
    reject a duplicate trimmed revision or overlap with the previous window
    if start <= now < end: select this rule
if no rule applies: fail
return the selected rule
```

A rate ending at 12:00 UTC and its successor starting at 12:00 can touch. At exactly noon the successor applies. Starting the successor at 11:59 makes the schedule ambiguous and blocks calculation. A future invalid rule can therefore affect current offers.

### 8.6 Algorithm 6 — Threshold and total

**Input** is validated merchandise and the selected rule. **Output** is shipping and total in EUR. See [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs) and `Minor` in [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs).

```text
subtotal = sum(server unit price × quantity)
require valid money for subtotal, rate and any threshold
shipping = flat rate
if threshold exists and subtotal >= threshold: shipping = 0
total = subtotal + shipping
require valid total and, for purchase-capable offers, supported payment range
return shipping and total
```

€99.99 costs €106.24 including delivery. At €100.00 the total is €100.00. The shop compares EUR amounts exactly. It rejects a sub-cent amount instead of rounding it into eligibility. Convert the final accepted €79.25 to 7,925 cents for the provider.

### 8.7 Algorithm 7 — Create an offer

**Input** is owner and quote request. **Output** is a saved offer, never a payment. See `CreateAsync`, `SaveOfferAsync` and `EvaluateAsync` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
if quotes are required:
    require basket identity and acquire the shared checkout control lock
    find a usable previous draft key for owner and basket or create one
    exclude cancelled sessions and reviewed purchases with an order from key reuse
    reject an already-started identity still occupying the key
validate settings, service, address, lines, stock and any protected purchases
select rate at the current time, calculate weights, amounts and method mapping
created = now
expires = earlier of created + lifetime and selected rate end
build sorted line evidence and binding, store a new offer and commit
return offer view with key, method and lines in required mode
```

Two tabs can get two different offers for the same basket and draft key. An offer at 11:57 with a ten-minute lifetime and a noon rule end expires at noon. Preview mode can save an offer without a key, mapped method or returned checkout lines. B4 cannot turn such a preview into a new purchase.

### 8.8 Algorithm 8 — Fingerprint the offer

**Input** is the normalized evidence and rate. **Output** is a 64-character hexadecimal SHA-256 digest. The digest lets the service compare a reconstructed set of inputs with the original. Authorization still depends on the authenticated owner. See `QuoteBinding` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and `Hash` in [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs).

```text
fit = profile object for a profile rule, otherwise sorted distinct legacy IDs
serialize a fixed shape in order:
    owner, basket, normalized address, standard service, sorted lines, currency
    revision, shipping cents, UTC rate window, rate cents, threshold cents or null
    packaging grams, weight ceiling, unit limit and fit evidence
binding = hash of serialized UTF-8 bytes
if a draft key exists:
    binding = hash of JSON containing offer ID, key, method, created, expiry, binding
return binding
```

Changing a flat rate from €6.25 to €6.50 changes the evidence even for an order that qualified for free delivery. The legacy ID representation stays intact. Serializing those IDs as a profile object would break old proofs. This digest, the checkout request hash and the frozen purchase hash serve three different comparisons.

### 8.9 Algorithm 9 — Revalidate an unaccepted offer

**Input** is an owned quote and current request. **Output** is the same offer or a specific rejection. See `ValidateAsync`, `LockForCheckoutAsync` and `RevalidateAsync` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
look up the offer for this owner or report missing
reject consumed identity as applicable
at acceptance also compare request key, delivery method and all submitted terms
reject if current time >= expiry
evaluate again using current eligibility and rate, retaining original ID and creation time
on changed purchase or invalid contents: check expiry again, otherwise report outdated
propagate configuration failures
check expiry after evaluation and compare binding, lines, weight, method,
    destination, basket, currency, service, revision, amounts and expiry
reject any difference, otherwise return the original evidence
```

If the buyer moves from `Musterweg 12` to `Musterweg 14` the price could remain €6.25. The binding changes. Obtain another offer. A preflight validation is advisory because conditions can change before submission.

### 8.10 Algorithm 10 — Atomic quote acceptance

**Input** is authenticated owner, normalized purchase and displayed quote terms. **Output** is the original checkout on a matching retry or one newly accepted purchase. **Atomic** means that the database commits all the related changes together or rolls them all back. See `StartCoreAsync` in [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) and `ClaimAsync` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs).

```text
normalize purchase, validate displayed terms, hash quoted-v1 request with cents
begin serializable transaction and lock checkout control
if owner and request key already exist:
    reject different request hash
    use existing checkout without repricing or requiring a fresh offer
else:
    require admission, quoted mode and a verified buyer
    lock owned quote and revalidate it against purchase and submitted terms
    reconstruct purchase from server data and freeze shipping evidence
    claim exactly one matching unaccepted offer still valid at acceptance time
    save session, purchase JSON and hash, quote link and payment attempt
commit before calling Stripe
return existing status where required or continue guarded payment preparation
```

A quote expires at 10:10. Submission commits at 10:09 and the browser loses the response. A matching request at 10:11 can recover that purchase. Changing its total or offer ID is a conflict. The checkout has its own 20-minute deadline from acceptance. Replaying a request cannot renew it.

```mermaid
sequenceDiagram
    participant UI as Angular
    participant C as Checkout
    participant Q as Offers
    participant DB as SQL Server
    participant P as Provider
    UI->>C: Purchase and key
    C->>DB: Lock and look up key
    alt Existing identity
        DB-->>C: Stored hash and session
        C-->>UI: Reuse or reject
    else New request
        C->>Q: Revalidate
        Q->>DB: Claim if open
        C->>DB: Commit purchase
        C->>P: Prepare under same key
        C->>DB: Save result and order
        C-->>UI: Checkout view
    end
```

The first commit makes the request recoverable before any external call. A matching retry can continue preparation under the same identity. A failed claim rolls back the transaction. An external timeout needs recovery because the database cannot roll back a remote payment call.

### 8.11 Algorithm 11 — Protect an unresolved payment

**Input** is an owner, saved checkout, payment evidence and proposed items. **Output** is a safe status and, only where permitted, a route to a separate purchase. See [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs), `ProtectedPurchases` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs), [checkout-shipping.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-shipping.ts) and [checkout.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.service.ts).

```text
refresh the owner's original checkout and inspect unverified attempts
match open success receipts by intent, provider account and live/test mode
surface review for a reviewed success and verification for work in progress
keep unresolved purchase evidence even if the local session expired
for the separate-order action require a reviewed order and different items
refresh status, admission and shipping mode, checking that saved identity is unchanged
for a fresh offer and again for acceptance:
    resolve variants and block overlap with a protected order of this owner
require distinct offer and purchase identity for the new purchase
```

A reviewed charge covered variants 11 and 12. A basket containing 12 and 23 still overlaps. Variant 23 alone can qualify after reopening. Pending verification protects items without rotating the current basket key. A mere change of address cannot bypass this check.

```mermaid
flowchart TD
    A[Open saved checkout]:::blue --> B{Latest status?}:::orange
    B -->|Verified| C[Read original order]:::green
    B -->|Ready or preparing| D[Resume matching purchase]:::purple
    B -->|Verifying| E[Wait and recheck]:::grey
    B -->|Reviewed success| F[Keep old purchase and status link]:::grey
    F --> G{Different items and starts allowed?}:::orange
    G -->|No| H[Protect charge and wait for review]:::red
    G -->|Yes| I[Obtain separate offer and recheck]:::purple
    I --> J[Buyer decides on a new purchase]:::blue
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

These are the main customer choices for a saved payment. A simple expired checkout and an expired checkout with a signed success need different handling. Cancellation is only available when the server considers it safe.

```mermaid
stateDiagram-v2
    [*] --> Preparing
    Preparing --> Ready : Order and holds saved
    Preparing --> ReviewRequired : Uncertain preparation
    Preparing --> Expired : Deadline
    Preparing --> Cancelled : Allowed cancellation
    Expired --> Cancelled : Unprotected session closed
    Ready --> PaymentVerified : Evidence accepted
    Ready --> ReviewRequired : Conflict
    Ready --> Cancelled : Allowed cancellation
    Ready --> Expired : Deadline and release
```

This diagram shows principal persisted checkout paths. The view can overlay `Verifying` or `ReviewRequired` from the inbox without changing the saved session state. A late success is no automatic transition from Expired to PaymentVerified. An approved incident procedure must address both money and released stock.

### 8.12 Algorithm 12 — Remaining quantities

**Input** is the eligible fulfilled lines and all parcel contents. **Output** is a balance per order item. See [ShipmentEligibility.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentEligibility.cs) and `Balance` in [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs).

```text
sum quantities by order item across all parcels except Voided
for each proven line:
    limit = min(purchased, fulfilled)
    used = sum for this line or zero
    reject negative or excessive used units
    available = limit - used
    remove that line from the sums
reject any leftover unknown line
return line balances
```

Three purchased and three fulfilled with one packed and one in draft leaves one available. Voiding the draft raises availability to two. The smaller-of-two bound is defensive. It does not open a partially processed financial order for shipping.

```mermaid
flowchart TD
    A[(Payment inbox and saved order)]:::grey --> B{Verified and receipt complete?}:::orange
    B -->|No| X[Block operations and review]:::red
    B -->|Yes| C{No open related evidence?}:::orange
    C -->|No| X
    C -->|Yes| D{Fulfillment, stock and invoice match?}:::orange
    D -->|No| X
    D -->|Yes| E{Destination, service and plan valid?}:::orange
    E -->|No| X
    E -->|Yes| F[Allow eligible parcel actions]:::green
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

Verification and inbox acknowledgment are separate commits. During the gap a verified order can still be blocked. A later receipt linked to the attempt or checkout can also stop new work. The queue applies these checks independently of email delivery.

### 8.13 Algorithm 13 — Create or void a parcel

**Input** is the authenticated operator, order, command identity, expected plan revision and requested change. **Output** is an action receipt or a conflict. The same command protocol applies to packing and dispatch. See [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs) and [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs).

```text
normalize command and compute a request hash for this operation and target
begin transaction and lock checkout control
if actor and command ID already exist:
    return prior action if hashes match, otherwise reject key reuse
lock order, read current plan and require expected revision and eligibility
for remaining: require packing evidence and take all positive available quantities
for manual: validate distinct requested lines and their remaining balances
for void: require an existing draft and no replacement items
create one draft with items or record the draft void
append action at next plan revision and resulting parcel revision
save and commit, return the receipt
```

At revision 0 two operators request the last unit. One commits revision 1. The other must reload. If the first response was lost, retrying that actor's exact command returns the earlier receipt even though the revision has moved.

```mermaid
flowchart TD
    A[Read eligible balances]:::purple --> B{How to allocate?}:::orange
    B -->|One parcel| C[Check packing proof and take remaining]:::purple
    B -->|Manual| D[Select positive line quantities]:::blue
    C --> E{Current revision and available units?}:::orange
    D --> E
    E -->|No| F[Reload or correct plan]:::red
    E -->|Yes| G[Save draft, contents and receipt]:::green
    G --> H[(History and updated balance)]:::grey
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

The database operation repeats the checks after the selection. Manual creation can still record a draft if the packing proof alone is unavailable. It cannot authorize packing.

### 8.14 Algorithm 14 — Confirm packing

**Input** is a draft ID, command metadata, measured grams and optional packaging. **Output** is a Packed action. See [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs) and [historical verification](#818-algorithm-18--verify-historical-shipping-rules).

```text
validate positive integer weight and packaging text
use the shared replay, lock, revision and eligibility checks
require Draft, nonempty contents and matching service
for a quoted purchase require a proved limit and measured grams <= limit
move to Packed at parcel revision 2
record grams, packaging, operator and server time in the action and commit
```

A calculated 1,800 g parcel may weigh 1,845 g on the scale. The maximum decides eligibility. The original calculated weight and shipping price remain unchanged.

```mermaid
flowchart TD
    D[Select draft and weigh box]:::blue --> A{Valid draft and plan?}:::orange
    A -->|No| X[Stop and inspect plan]:::red
    A -->|Yes| B{Quoted purchase?}:::orange
    B -->|Yes| C{Original ceiling proved?}:::orange
    C -->|No| R[Restore historical evidence]:::red
    C -->|Yes| E{Positive and within limit?}:::orange
    B -->|No| F{Positive weight?}:::orange
    E -->|Yes| P[Confirm packing once]:::green
    F -->|Yes| P
    F -->|No| X
    E -->|No| X
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

An unknown quoted ceiling fails closed. An eligible legacy purchase follows the older evidence available for that purchase. The shop does not invent a historical limit from today's rate.

### 8.15 Algorithm 15 — Manual dispatch

**Input** is the packed parcel, carrier, optional tracking, physical handover confirmation and command metadata. **Output** is a Dispatched action. See [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs) and [ShipmentDtos.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Operations/ShipmentDtos.cs).

```text
require explicit handover and valid trimmed carrier and tracking text
apply replay, lock, plan revision and evidence checks
require Packed and the packing evidence
record Dispatched at parcel revision 3 with server time and actor
append action with carrier and optional tracking, then commit
if an error is discovered later:
    submit a separate reasoned issue against the recorded dispatch
    retain Dispatched and append DispatchIssue at parcel revision 4
```

A packed box leaves with a local carrier without a tracking number. A valid carrier name and confirmed handover suffice. If the operator recorded the wrong carrier, an issue flags the original record. The API has no edit-in-place correction.

```mermaid
flowchart TD
    A[Physically hand over a packed box]:::blue --> B[Enter carrier and optional tracking]:::blue
    B --> C{Confirmed and still eligible?}:::orange
    C -->|No| D[Stop and investigate discrepancy]:::red
    C -->|Yes| E[Record dispatch once]:::green
    E --> F[(Original receipt retained)]:::grey
    F -->|Error found| G[Append reasoned issue]:::red
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

Check eligibility before physical handover. If the system then refuses the record, preserve the carrier evidence and escalate the discrepancy. A second physical handover is unsafe.

```mermaid
stateDiagram-v2
    [*] --> Draft : Created 1
    Draft --> Voided : Voided 2
    Draft --> Packed : Packed 2
    Packed --> Dispatched : Dispatched 3
    Dispatched --> Dispatched : One issue at 4
```

The numbers are parcel revisions. The self-loop is allowed once. There is no transition back to draft and no state called Delivered.

### 8.16 Algorithm 16 — Partial and full progress

**Input** is the purchased total and validated parcels. **Output** is a progress status, counts and administrative flags. See `Progress` and `DispatchStatus` in [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs).

```text
sent = sum of units in Dispatched parcels
if sent == 0: status = NotDispatched
else if sent == purchased: status = FullyDispatched
else: status = PartiallyDispatched
awaiting = eligible and at least one Packed parcel
issue = any dispatched parcel at the issue revision
return status, sent, purchased, awaiting and issue
```

With two dispatched units and one packed, an eligible order is both partially dispatched and awaiting handover. The flags describe different questions. On the operator view an issue at revision 4 retains the count of handed-over units. Customer disclosure has its own check below.

```mermaid
flowchart LR
    A[0 of 3 units]:::grey -->|Hand over first box| B[2 of 3 units]:::purple
    B -->|Hand over second box| C[3 of 3 units]:::green
    A --> D[Not dispatched]:::grey
    B --> E[Partially dispatched]:::purple
    C --> F[Fully dispatched]:::green
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef green fill:#dcfce7,stroke:#15803d,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
```

Progress measures units. Counting parcels would give the wrong fraction when the first box holds two units.

### 8.17 Algorithm 17 — Customer shipment projection

**Input** is the authenticated owner, already scoped orders and whether to include parcel details. **Output** is customer order data with an optional shipping section. See `ReadAsync` in [CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs).

```text
map ordinary order data and select durable orders
read only dispatched parcels through owner session, attempt and matching handoff
for each durable order:
    withhold shipping if revision differs from 3, receipt is missing,
        attempt differs or a dispatched parcel has no contents
    aggregate by line and withhold for unknown, nonpositive or excessive totals
    derive status from dispatched and purchased units
    for details also return the safe receipt and purchased item descriptions
return orders including those with no trusted shipping projection
```

An eligible data shape with no dispatched parcel produces Not dispatched. A historical non-durable order can have no status. If one of two dispatched parcels has an issue, the customer projection withholds the affected order's shipping information, including the other tracking number. The operator still has the full audit history.

### 8.18 Algorithm 18 — Verify historical shipping rules

**Input** is the stored quote, purchase snapshot, session and union of current and historical rules. **Output** is evidence of the original agreement and, separately, a usable packing ceiling or a block. See `MatchesAcceptedAsync`, `Freeze` and `PackingLimit` in [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and plan assembly in [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs).

```text
if purchase has no quote evidence: require absent session quote link
otherwise compare the saved quote, owner, key, acceptance time and method
require acceptance before expiry and agreement on country, money and frozen lines
for the packing decision on a quoted order:
    find exactly one original revision in current plus historical rules
    require supported profile or legacy ID evidence and valid rate amounts
    rebuild original fingerprint from saved address, lines and rule
    require matching digest, original gross weight and units within limits
    return original maximum, otherwise report unavailable packing evidence
```

A variant now weighs 700 g but the accepted line records 600 g. Historical proof uses 600 g. If an operator edits the old rate in place, the digest no longer matches. Restoring the authentic rule can restore packing proof. A catalog change alone cannot alter the accepted price. Financial recovery checks persisted purchase evidence independently of today's rate list.

## 9 HTTP API contracts and examples

In Postman, choose the method and URL shown in each HTTP block. Set bearer authorization to a private test token and select a raw JSON body where supplied. The examples use the local API origin. Use the actual IDs returned by the isolated test system. Examples illustrate contracts. They are not instructions to submit a real order.

All paths include their `/api` prefix or give an explicit group prefix. Read verbs have no request body. A missing login normally yields 401 and an insufficient role 403. Authenticated owner lookups can return 404 to avoid exposing another person's resource. Check [BaseApiController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/BaseApiController.cs), [OperationResultHandler.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Web/OperationResultHandler.cs) and [ErrorCodeToStatusMapper.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Web/ErrorHandling/ErrorCodeToStatusMapper.cs) for the general API error conventions. The checkout and shipment controllers have their own error shapes.

### 9.1 Address and catalog

| Method and route | Access, input and effect | Result and important failures |
| --- | --- | --- |
| `GET /api/account/address` | Authenticated account. Reads the current address. | Address data or no saved data. |
| `PUT /api/account/address` | Authenticated account. Full address body as below. Omit country to keep it. Explicit null clears it. | Updated address. Invalid supplied data can return 400. Does not rewrite saved orders. |
| `GET /api/productvariants/product/{productId}` | Public catalog read by integer product ID. | List of variants for the editor. Read the current row version before editing. |
| `POST /api/productvariants/product/{productId}/generate` | Administrator or SuperAdmin. `axes` holds `attributeId` and `valueIds` selections. Optional `descriptive` and `skuPattern`. | Candidate variant DTOs for editing. No automatic fit approval. |
| `PUT /api/productvariants/product/{productId}` | Same write policy. Send the batch of variant DTOs. | Updated variants. Invalid input can return 400. Stale approval returns 409. Refresh before resubmitting. |

[AccountController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/AccountController.cs), [AddressDto.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/AddressDto.cs), [ProductVariantsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ProductVariantsController.cs), [VariantGenerationRequestDto.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Products/VariantGenerationRequestDto.cs) and [ProductVariantToUpdateDto.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Products/ProductVariantToUpdateDto.cs) define these shapes. The address example is also the nested `shipToAddress` input.

```json
{
  "firstName": "Test",
  "lastName": "Buyer",
  "street": "Musterweg 12",
  "city": "Berlin",
  "state": "Berlin",
  "zipCode": "10115",
  "countryCode": "DE"
}
```

An illustrative editor row follows. Use the actual defining selections and version from the loaded product. `rowVersion` is an opaque byte sequence represented as Base64 in JSON. Do not copy this example version or omit unrelated rows from a real editor batch.

```json
[
  {
    "id": 71,
    "sku": "SAMPLE-BLUE",
    "price": 36.50,
    "isActive": true,
    "position": 0,
    "weightGrams": 650,
    "packingProfileCode": "standard-v1",
    "rowVersion": "AAAAAAAAAAE=",
    "axisValues": [{ "attributeId": 2, "valueId": 8 }]
  }
]
```

The DTO also supports `previousPrice`, `barcode`, `descriptiveValues` and `quantityOnHand`. Initial stock for a new variant and a stock adjustment on an existing variant are different operations. This is a batch update, without the shipment command replay contract.

### 9.2 Delivery offers

Source contracts are [CheckoutController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/CheckoutController.cs), [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) and [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs). Both authenticated POSTs accept the same body, with a 32 KiB request limit and the shipping quote rate policy of 30 requests per minute per remote IP. The server obtains prices, weights, currency, profile and owner. No client discount or delivery price is an input.

```http
POST http://localhost:6001/api/checkout/shipping-quotes HTTP/1.1
Authorization: Bearer <customer-test-token>
Content-Type: application/json
```

```json
{
  "basketId": "example-basket",
  "service": "standard",
  "shipToAddress": {
    "firstName": "Test", "lastName": "Buyer", "street": "Musterweg 12",
    "city": "Berlin", "state": "Berlin", "zipCode": "10115", "countryCode": "DE"
  },
  "lines": [{ "productId": 7, "productVariantId": 71, "quantity": 2 }]
}
```

A successful offer can look like this. The prices at the top use euros. The line uses cents. Notice the response line uses `variantId` while the input uses `productVariantId`.

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "service": "standard",
  "ruleVersion": "sandbox-DE-v2",
  "currency": "eur",
  "subtotal": 73.00,
  "shipping": 6.25,
  "total": 79.25,
  "expiresAt": "2026-12-21T10:10:00Z",
  "requestKey": "22222222-2222-4222-8222-222222222222",
  "deliveryMethodId": 1,
  "lines": [
    { "productId": 7, "variantId": 71, "quantity": 2, "unitPriceMinor": 3650, "weightGrams": 650 }
  ]
}
```

`POST /api/checkout/shipping-quotes/{id}/validate` takes the same request against the GUID returned above. It returns the original offer on success and neither consumes nor renews it. Angular requests offers and checks freshness locally. The server repeats validation as part of acceptance even without this separate preflight.

| HTTP result | Representative code | Client response |
| --- | --- | --- |
| 404 | `shipping_quote_not_found` | Do not assume another owner's offer exists. |
| 409 | `stock_unavailable`, `payment_under_review`, `checkout_already_started` | Correct the basket or inspect the original checkout. |
| 409 | `shipping_quote_outdated`, `shipping_quote_consumed` | Resolve a potentially accepted start first. Otherwise request fresh terms. |
| 410 | `shipping_quote_expired` | A new start needs a fresh offer. A saved purchase uses its own recovery path. |
| 422 | `invalid_shipping_quote_request`, `invalid_address`, `shipping_destination_unsupported`, `shipping_service_unsupported`, `tracked_variant_required`, `shipping_parcel_unavailable` | Correct the request or choose eligible items. |
| 503 | `shipping_quotes_unavailable` | Check enabled settings, mapped method, seller currency, schedule and profile. Keep checkout blocked. |

At revalidation, a changed basket or eligibility failure can be reported as `shipping_quote_outdated` even when initial creation would give a more specific code. Checkout errors from the controller's wrapper include `code` and `requestId`. Framework validation can fail earlier.

### 9.3 Checkout, retry and recovery

The group prefix is `/api/checkout`. The payment configuration read is anonymous. All other customer calls in this group require authentication. The server requires a confirmed email for a new purchase.

| Method and suffix | Input, result and effect |
| --- | --- |
| `GET /shipping-mode` | Returns `requiresQuote`. False leaves the current UI unavailable for new purchases. |
| `GET /availability` | Returns advisory `canStart`. It checks admission and environment separately from shipping prices. |
| `GET /payment-configuration` | Returns `publishableKey` for an allowed test environment or 503 `payment_form_unavailable`. |
| `POST /quoted` | Body below. Starts or recovers a checkout, returns `CheckoutView`. Up to 32 KiB. May prepare an external intent. |
| `POST /quoted/resolve` | Same original body and size bound. Read by purchase identity. Returns `found` and nullable `checkout` without creating an order. |
| `POST /api/checkout` and `POST /api/checkout/resolve` | Full legacy paths. The original body is the inner `purchase` object. Authenticated replay and lookup preserve old identity. No new public unquoted purchase. |
| `GET /{id}` | Owned checkout GUID. Returns current view, including protected pending or review status. |
| `POST /{id}/resume` | No body. Continue guarded preparation of this same checkout. Returns its view. |
| `POST /{id}/confirmation` | No body. Rechecks readiness, association and provider status. Returns `checkout` and nullable `clientSecret` for confirmation. Never log the secret. |
| `POST /{id}/cancel` | No body. Returns current view without cancellation for verified, reviewing, verifying or already cancelled purchases. Where allowed, releases local holds and marks the session Cancelled. It performs no refund. |

Use the exact original request for resolution. The following example could be sent to `POST /api/checkout/quoted/resolve` in a private sandbox. Changing the path to `/quoted` is a state-changing operation.

```json
{
  "purchase": {
    "requestKey": "22222222-2222-4222-8222-222222222222",
    "basketId": "example-basket",
    "deliveryMethodId": 1,
    "shipToAddress": {
      "firstName": "Test", "lastName": "Buyer", "street": "Musterweg 12",
      "city": "Berlin", "state": "Berlin", "zipCode": "10115", "countryCode": "DE"
    },
    "lines": [{ "productId": 7, "productVariantId": 71, "quantity": 2 }]
  },
  "quote": {
    "id": "11111111-1111-4111-8111-111111111111",
    "service": "standard",
    "ruleVersion": "sandbox-DE-v2",
    "currency": "eur",
    "subtotal": 73.00,
    "shipping": 6.25,
    "total": 79.25
  }
}
```

`CheckoutView` contains `id`, `attemptId`, `state`, nullable `orderId`, `expiresAt`, `subtotal`, `shipping`, `total`, `currency`, nullable `reviewReason` and an optional `shippingQuoteId`. An order ID can be absent while the checkout is preparing. The customer service compares these amounts with the saved terms before card confirmation.

Important failures include 403 `verified_buyer_required`, 404 `checkout_not_found`, 409 `request_key_conflict`, `shipping_quote_required` or `checkout_not_ready`, 422 `invalid_shipping_terms` or `amount_not_supported`, and 503 `checkout_paused` or `quoted_checkout_unavailable`. An uncertain transport failure requires lookup using the same identity. See [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) and [checkout.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.service.ts).

### 9.4 Payment events and customer orders

| Method and route | Trust boundary, input and result |
| --- | --- |
| `POST /api/payments/webhook` | Stripe signature and raw body, up to 1 MiB. No customer bearer token. A successful receipt returns HTTP 200, including a stored review. Bad signature, payload or event identity can return 400. Persistence failure can return 503 `webhook_not_persisted`. |
| `GET /api/orders` | Authenticated owner. Returns the order list with eligible status and payment lookup information. |
| `GET /api/orders/{id}` | Authenticated owner, integer ID. Order detail plus trustworthy dispatched parcels where available. |
| `GET /api/orders/{id}/invoice` and `GET /api/orders/{id}/invoice/pdf` | Owner-scoped reads of existing invoice data or the PDF. These reads do not allocate parcels. |
| `GET /api/orders/deliveryMethods` | Authenticated method list retained for compatibility. A method price cannot substitute for an accepted offer. |
| `POST /api/orders` and `POST /api/payments/{basketId}` | Retired legacy creation endpoints. Authenticated calls reaching the action receive 409 `legacy_checkout_retired`. |

See [PaymentsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/PaymentsController.cs), [OrdersController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/OrdersController.cs), [OrderToReturnDto.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/OrderToReturnDto.cs) and [CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs). The order DTO includes line snapshots, delivery method, nullable shipping price, merchandise subtotal, nullable total and currency, money snapshot state and ordinary order status. A pending purchase may expose `paymentStatusCheckoutId`. This detail fragment shows only the shipping projection.

```json
{
  "shippingStatus": "PartiallyDispatched",
  "parcels": [
    {
      "dispatchedAt": "2026-12-22T09:30:00Z",
      "carrier": "Example Parcel Service",
      "trackingNumber": null,
      "items": [
        { "productName": "Sample scarf", "sku": "SAMPLE-BLUE", "variantDescription": "Blue", "quantity": 1 }
      ]
    }
  ]
}
```

### 9.5 SuperAdmin queue and order operations

Everything in this section requires SuperAdmin. Use [OperationsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/OperationsController.cs), [OperationsDtos.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Operations/OperationsDtos.cs), [DispatchQueueDtos.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Operations/DispatchQueueDtos.cs) and [DispatchQueueReader.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/DispatchQueueReader.cs).

```http
GET http://localhost:6001/api/operations/dispatch?state=AwaitingHandover&direction=desc&pageSize=25 HTTP/1.1
Authorization: Bearer <superadmin-test-token>
```

`GET /api/operations/dispatch` reads durable orders and historical paid orders. It accepts `search` up to 80 characters for a positive order number, optionally prefixed with `#`, or a checkout GUID. Encode a literal number sign as `%23` in a URL. An unrecognized search yields no matches. Use `direction=asc` or `desc` by order ID, `pageSize` from 1 to 50, default 25, and positive `after` from the previous `nextAfter`. Start over when a filter changes.

| `state` filter | What it means |
| --- | --- |
| Empty | All candidates. |
| `ReadyForPacking` / `PartiallyAllocated` / `FullyAllocated` | Eligible with no allocation, some remaining after allocation, or no remaining units. Includes non-void allocations beyond Draft. |
| `RequiresAttention` | Availability cannot safely be given. Inspect `blockReason`. |
| `AwaitingHandover` / `DispatchIssue` | Eligible packed parcel waiting, or a recorded exception. |
| `NotDispatched` / `PartiallyDispatched` / `FullyDispatched` | Independent physical progress filter. |

The response has `data` and nullable `nextAfter`. Each row has `orderId`, `state`, `checkoutState`, `fulfillmentState`, `blockReason`, `countryCode`, `service`, `purchased`, `fulfilled`, `allocated`, nullable `available`, `draftCount`, `packedCount` and `shipping`. Shipping contains `status`, `dispatchedUnits`, `purchasedUnits`, `awaitingHandover` and `issueReported`. The reader scans batches of 15, at most 75 candidates per call. Follow a returned cursor even on a sparse page. Invalid filters return 422 `invalid_dispatch_queue_filter`.

Related read-only routes under `/api/operations` include `GET /orders/{id}` for order and money details, `GET /checkouts/{id}` for checkout evidence and `GET /inbox/{id}` for a receipt. Checkout detail can include `shippingQuote` with `countryCode`, `service`, `shipping`, `currency`, `ruleVersion` and `acceptedAt`. The timestamp is the acceptance evidence. It is not an editable price field.

`GET /api/operations/checkouts/{id}/payment-inspection` is a **sandbox-only** read for a qualifying expired unverified checkout. It retrieves and checks the associated provider payment. The result contains `checkoutId`, `orderId`, `checkedAt`, `providerStatus`, `amountReceivedMinor` and `currency`. Expect 409 for an ineligible checkout or mismatched facts and 503 if inspection is unavailable. This backend operation has no Angular admin action. It neither verifies the payment nor releases, deducts, refunds or fulfills anything.

### 9.6 SuperAdmin parcel commands

The prefix is `/api/operations/orders/{orderId}/shipments`. The order ID is an integer and the shipment ID is a GUID. See [ShipmentsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ShipmentsController.cs) and [ShipmentDtos.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/DTOs/Operations/ShipmentDtos.cs).

`GET` at the prefix returns a `ShipmentPlan` with `orderId`, `revision`, `blockReason`, `countryCode`, `service`, `emailState`, `lines`, `parcels`, `history`, `shipping`, `maxPackedWeightGrams` and `packingBlockReason`. Lines have an order-item ID, name, optional SKU and purchased, fulfilled, allocated and available counts. Parcels carry their own ID, state, revision, service, creation and optional void time and items. Read measurements and carrier details from the corresponding actions. `GetAsync` reads without taking the checkout write lock. If a newer action appears between reads it reloads once, then reports a revision conflict if the race continues.

| Plan result | What to investigate |
| --- | --- |
| `HistoricalOrder` | No durable session backs this order. A historical paid order may be visible without being actionable. |
| `PaymentUnverified` or `PaymentReview` | Check verification, handoff, acknowledgment and open receipts before any normal parcel work. |
| `ProcessingIncomplete` | Look for a completed execution at the Invoice stage, a completion time and invoice ID, with no reason or active lease fields. |
| `DestinationUnavailable` or `ServiceMissing` | Inspect the saved DE destination, EUR purchase and historical service identity. |
| `EvidenceConflict` | Compare original purchase, line effects, invoice, allocation and packing evidence. |
| `PackingProfileUnavailable` | A separate packing block. Check the original revision and binding. A valid manual draft remains possible when the base plan permits. |

All POST bodies require a new nonempty `commandId` GUID and the current nonnegative `expectedRevision` of the **plan**. Each body has a 16 KiB limit. For a retry keep both values and the payload unchanged.

| Method and suffix | Additional fields | State change |
| --- | --- | --- |
| `POST` at prefix | `reason` and `items` with unique `orderItemId` and positive `quantity` | Create a manual draft. |
| `POST /remaining` | None | One draft of all eligible remaining items. |
| `POST /{shipmentId}/void` | `reason`, no replacement items | Void a draft and free its allocations. |
| `POST /{shipmentId}/pack` | Positive `packedWeightGrams`, optional `packaging` | Confirm the draft as packed. |
| `POST /{shipmentId}/dispatch` | `carrier`, optional `trackingNumber` and `handoverConfirmed: true` | Record handover of a packed parcel. |
| `POST /{shipmentId}/dispatch-issue` | `reason` | Preserve the dispatch and append the issue. |

A reason must have 1–300 trimmed characters without control characters. The service supplies reasons for the specialized actions that do not ask for one. The following bodies illustrate a manual draft, packing and dispatch if no intervening edits occurred. Read the returned shipment ID and current revision at each step.

```json
{
  "commandId": "33333333-3333-4333-8333-333333333333",
  "expectedRevision": 0,
  "reason": "Prepare the two available units",
  "items": [{ "orderItemId": 501, "quantity": 2 }]
}
```

```json
{
  "commandId": "44444444-4444-4444-8444-444444444444",
  "expectedRevision": 1,
  "packedWeightGrams": 1420,
  "packaging": "Standard carton"
}
```

```json
{
  "commandId": "55555555-5555-4555-8555-555555555555",
  "expectedRevision": 2,
  "carrier": "Example Parcel Service",
  "trackingNumber": null,
  "handoverConfirmed": true
}
```

Success returns an action detail with `commandId`, `actorId`, `shipmentId`, `action`, `reason`, `revision`, `shipmentRevision`, `createdAt` and the applicable nullable packing or dispatch fields. Refresh the plan. A command receipt is evidence of that command, even when later actions have advanced the plan.

Expect 404 for a missing order or shipment, 409 for `shipment_command_conflict`, `shipment_revision_conflict`, `shipment_quantity_exceeded`, `shipment_blocked`, `packing_profile_unavailable`, `shipment_not_draft`, `shipment_not_packed` or `dispatch_issue_unavailable`. Invalid items, measurements, carrier or missing handover confirmation can return 422, including `packed_weight_exceeded`. A 503 `shipment_unavailable` or lost response calls for an identical retry. Do not allocate a new command ID while the first result is unknown.

### 9.7 SuperAdmin admission controls

`GET /api/checkout/control` returns the current control including revision, `newFlowEnabled` and `startsPaused`. `GET /api/checkout/audit` reads diagnostic history and counts. `PUT /api/checkout/control` writes both flags with the current revision and a trimmed 1–250 character reason. It returns updated control data and appends an audit entry. A missing reason gives 422 `control_reason_required`. A stale revision gives 409 `control_revision_conflict`. Re-read before another decision. The sample shows a **pause**, using a fictitious revision.

```json
{
  "revision": 8,
  "newFlowEnabled": true,
  "startsPaused": true,
  "reason": "Hold new starts while reviewing sandbox event versions"
}
```

## 10 Reading the backend code

The following short excerpts are copied from the pinned source with common indentation removed. Follow the links for the surrounding method and return type. The earlier pseudocode explains the larger workflow.

### 10.1 Prevent an old editor from restoring approval

In `ProductVariantService.UpsertVariantsAsync` the batch service compares a stored row with the incoming DTO. A client making an approval decision must have current evidence. A conflict returns an operation failure mapped to HTTP 409. A legacy edit can omit both new pieces of information.

[ProductVariantService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/ProductVariantService.cs#L193-L196)

```csharp
if (target.RowVersion is { Length: > 0 } current && (dto.HasPackingProfileCode || dto.RowVersion != null)
    && (dto.RowVersion == null || !current.SequenceEqual(dto.RowVersion)))
    return OperationResult.Failure<IReadOnlyList<ProductVariant>>(ErrorCode.ResourceInUse,
        "The variant changed. Reload the product before saving.");
```

The separate `HasWeightGrams` and `HasPackingProfileCode` flags allow omission and explicit clearing to have different meanings. The service compares the defining axis signature, SKU using a case-insensitive comparison and supplied weight. Changes to descriptive fields alone do not grant approval.

### 10.2 Put the price decision after eligibility

`StandardParcelShippingCalculator.Calculate` receives the validated subtotal and selected rule after the unit and weight checks. These lines choose the customer charge. A missing threshold takes the flat-rate branch. The method then validates the combined amount and returns a calculation result.

[StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs#L119-L121)

```csharp
var shippingPrice = selected.FreeShippingThreshold is decimal threshold && merchandiseSubtotal >= threshold
    ? 0m
    : flatRate;
```

### 10.3 Claim one offer inside the purchase transaction

`ShippingQuoteService.ClaimAsync` takes a locked offer and acceptance timestamp. The SQL update must change exactly one row. The failure path distinguishes an expired offer from a consumed identity. A prior read alone could leave a race between checking and writing.

[ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs#L134-L141)

```csharp
var claimed = await db.ShippingQuotes.Where(q => q.Id == quote.Id && q.OwnerId == quote.OwnerId
    && q.DraftRequestKey == quote.DraftRequestKey && q.AcceptedAt == null && q.ExpiresAt > acceptedAt)
    .ExecuteUpdateAsync(setters => setters.SetProperty(q => q.AcceptedAt, acceptedAt), ct);
if (claimed != 1)
{
    CheckExpiry(quote);
    throw new CheckoutProblem(409, "shipping_quote_consumed");
}
```

`CheckoutService.StartCoreAsync` first handles an existing owner/key. The input hash protects the accepted terms. During a pause it can return a customer view for the same quoted request without preparing a new payment.

[CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L117-L125)

```csharp
if (existing.RequestHash != inputHash)
{
    throw new CheckoutProblem(409, "request_key_conflict");
}
if (terms is not null && AdmissionFailure(control) is not null)
{
    var attempt = await db.CheckoutPaymentAttempts.SingleAsync(a => a.CheckoutId == existing.Id, ct);
    return await CustomerViewAsync(existing, attempt, ct);
}
```

### 10.4 Treat the signed event format as a separate check

`CheckoutInboxService.ReceiveAsync` takes the raw body and signature. It asks Stripe.NET to construct the event with the SDK's automatic API-version exception suppressed. Signature verification still runs. LiliShop then records a specific review reason when the sender or version is incompatible.

[CheckoutInboxService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs#L32-L33)

```csharp
var reason = account != settings.ExpectedAccountId || receipt.Livemode != settings.LiveMode ? "provider_context_mismatch"
    : receipt.ApiVersion != StripeConfiguration.ApiVersion ? "unsupported_api_version" : null;
```

Returning HTTP 200 after storing a review prevents confusing transport acknowledgment with successful financial verification. `ApplyAsync` later compares the signed facts and the stored association. A declined card can retry the same valid attempt. A stale failure cannot regress a verified payment. A successful payment that arrives without a ready, unexpired and bound purchase instead needs review.

The verification worker checks the provider's metadata and actual amounts. `CheckoutService.Matches` receives the stored session, attempt, provider facts and a flag indicating a capture. It compares identifiers, mode, currency and cents. When testing a capture, both the successful status and the received amount are mandatory. The inbox additionally requires an already associated intent. The nullable branch supports the earlier preparation step.

[CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L552-L556)

```csharp
internal static bool Matches(CheckoutSession s, CheckoutPaymentAttempt a, ProviderFacts f, bool captured) =>
    (a.PaymentIntentId is null || a.PaymentIntentId == f.PaymentIntentId) && f.Amount == a.AmountMinor
    && f.Currency == a.Currency && f.Account == a.ProviderAccount && f.LiveMode == a.LiveMode
    && f.CheckoutId == s.Id.ToString() && f.AttemptId == a.Id.ToString() && f.Version == "1" && f.PurchaseHash == s.PurchaseHash
    && (!captured || f.Status == "succeeded" && f.AmountReceived == a.AmountMinor);
```

Once all checks pass, this part of `CheckoutInboxService.ApplyAsync` records the evidence and creates a single handoff. The next worker receives the saved handoff ID. A later receipt acknowledgment can be retried separately.

[CheckoutInboxService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs#L133-L136)

```csharp
a.VerifiedAt = Now; a.VerifiedEventId = inbox.EventId; a.VerifiedFactsHash = factsHash;
s.State = "PaymentVerified"; s.ReviewReason = null; order.Status = OrderStatus.PaymentReceived;
db.FulfillmentHandoffs.Add(new FulfillmentHandoff { Id = Guid.NewGuid(), AttemptId = a.Id, OrderId = order.Id, CreatedAt = Now });
wakeFulfillment = true;
```

### 10.5 Keep a receipt before accepting a new operation

In `ShipmentService.ApplyAsync` the command handler looks up the authenticated actor's command inside the transaction. This branch handles the case where the server committed and the browser missed the response. A matching request returns the earlier action detail. A changed request cannot reuse the command.

[ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs#L102-L106)

```csharp
if (previous != null)
{
    if (previous.RequestHash != hash) throw new CheckoutProblem(409, "shipment_command_conflict");
    return Detail(previous);
}
```

After that branch a new command must pass the order lock, plan revision and eligibility checks. `ShipmentAllocation.Balance` receives fulfilled lines and parcel contents. This part takes each summed allocation out of the map and returns the safe quantities in a new line view.

[ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs#L37-L40)

```csharp
allocated.Remove(line.OrderItemId, out var used);
var limit = Math.Min(line.Purchased, line.Fulfilled);
if (used < 0 || used > limit) throw new FulfillmentConflict("shipment_balance_conflict");
balances.Add(line with { Allocated = (int)used, Available = limit - (int)used });
```

An unused map entry after the loop means an unknown line. Treating it as a harmless zero could hide cross-order allocation. The conflict blocks normal work.

### 10.6 Limit the customer view

`CustomerShipping.ReadAsync` receives scoped orders and the requesting owner. At this point it has already restricted the parcel query to dispatched rows. The loop checks each receipt and attempt before creating the customer detail.

[CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs#L46-L47)

```csharp
if (parcels.Any(p => p.Revision != Shipment.DispatchRevision || p.Receipt == null ||
    p.AttemptId != order.CheckoutAttemptId || p.Items.Length == 0)) continue;
```

A revision changed by an issue deliberately fails this check. The method still returns the order data. It withholds potentially misleading tracking information.

### 10.7 Trace the accepted amount to the invoice

Start with `CheckoutService.QuoteAsync`. The method loads the current delivery method for its identity and recomputes merchandise from active variants. When the submitted offer passes the amount checks, this branch returns the purchase snapshot.

[CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs#L241-L245)

```csharp
return new PurchaseSnapshot(1, delivery.Id, delivery.ShortName, input.ShipToAddress, merged,
    subtotal, offer.Shipping, offer.Total, currency)
{
    ShippingQuote = ShippingQuoteService.Freeze(offer)
};
```

The service freezes the quote ID, service, revision, binding, calculated packaging weight, gross grams and per-variant unit weights. The session links the quote and stores the purchase JSON. The payment attempt carries the same total in minor units. During recovery `BoundAsync` checks the purchase hash, order association, stored money, lines and holds again.

In Package A, `FulfillmentEvidence.CompletedAsync` expects a committed reservation, a matching line marker and both ledger operations, release of the reservation and deduction of stock. Releasing a reservation in this accounting pair is different from an expired unpaid hold being released without a sale.

Finally `FulfillmentEvidence.ValidateInvoice` receives the invoice and its order. Its initial check includes the order, currency, shipping gross, total gross and address. The method also checks the item-level evidence. A failed requirement raises a conflict, so parcel preparation cannot rely on a mismatched invoice.

[FulfillmentEvidence.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentEvidence.cs#L89-L93)

```csharp
Require(i.OrderId == o.Id && i.BuyerEmail == o.BuyerEmail && i.OrderDate == o.OrderDate && i.SequenceValue > 0
    && !string.IsNullOrWhiteSpace(i.InvoiceNumber) && i.Currency == o.Currency && i.ShippingGross == o.ShippingPrice
    && i.TotalGross == o.Total && i.Lines.Count == o.OrderItems.Count
    && i.BillingFirstName == a.FirstName && i.BillingLastName == a.LastName && i.BillingStreet == a.Street
    && i.BillingCity == a.City && i.BillingState == a.State && i.BillingZipCode == a.ZipCode, "invoice_snapshot_conflict");
```

## 11 Angular workflows

### 11.1 Variant editor and address

In **Admin → Products → Edit → Variants**, enter measured grams for each affected SKU. Use the clear action to remove a measurement. A blank or malformed edit is unsafe as an implicit deletion. Leave **Standard parcel approved** off until someone has tested the packing combinations. An edit that can change the fit clears the selection. Check the row again before saving. Keep the product active and ensure actual inventory is available separately.

The `save` method of `ProductVariantsEditorComponent` builds an update row from the edited form. This excerpt shows three independent decisions. Omit an unchanged measurement, include a loaded concurrency token and send a profile decision only when edited. The resulting batch goes through [product-variant.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/product-variant.service.ts).

[product-variants-editor.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/products/edit-product/product-variants-editor/product-variants-editor.component.ts#L597-L599)

```typescript
...(weightGrams === undefined ? {} : { weightGrams }),
...(row.rowVersion ? { rowVersion: row.rowVersion } : {}),
...(row.approvalEdited ? { packingProfileCode: row.packingApproved ? this.standardProfile : null } : {}),
```

See [product-variants-editor.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/products/edit-product/product-variants-editor/product-variants-editor.component.html) and [productVariant.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/shared/models/productVariant.ts) for controls and request types. An unchanged second row can therefore pass through the same save without clearing its weight. The backend still validates every supplied decision.

At `/checkout` the address step loads the account address. The country input uses the delivery-country helper. Saving an address sends a country update when that field is dirty, meaning the user edited it. This lets a legacy account keep its value on another edit. The service requires DE for a new offer even if an old address is readable without a code. See [checkout-address.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-address/checkout-address.component.html), [checkout-address.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-address/checkout-address.component.ts), [delivery-country.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/shared/models/delivery-country.ts) and [checkout.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout.component.ts).

### 11.2 Delivery and Review

`CheckoutShipping` is the shared source of the checkout selection. It restores a saved purchase before asking for today's mode. In quoted mode it waits for a visited Delivery step, basket ID, lines and a complete supported address. The request identity includes the displayed basket prices for detecting UI changes. The posted line contract itself contains IDs and quantities. A new request supersedes a stale result.

| UI state | What the customer sees or can do |
| --- | --- |
| Loading | Wait while the saved identity, mode or offer is being checked. Review is unavailable. |
| Unsupported or unavailable | Check the address and basket. Retry when appropriate. There is no fallback method or inferred free price. |
| Ready | Read Standard Delivery and cost. The UI monitors expiry in the background. A zero shipping amount is meaningful only on a valid offer. |
| Selected | **Accept shipping cost** has selected this offer. The same eligible input unlocks progression. |
| Protected items | The server found a potential repeat payment. Check the earlier purchase even if this browser has no saved checkout. |
| Expired or changed | Refresh, inspect the new price and select again. A timer helps the browser, while server time decides validity. |
| Saved | See the saved amount for that purchase, its status and relevant order link. A mismatch prevents treating the old amount as the new basket's price. |

Before showing a usable offer, Angular checks the key, method, service, currency, expiry, line match and consistency in cents. The following exact method in `CheckoutShipping` receives the user's click. It updates a local selection only for a still-current offer. No purchase request occurs here.

[checkout-shipping.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-shipping.ts#L183-L186)

```typescript
accept(): void {
  const quote = this.offer();
  if (quote && Date.parse(quote.expiresAt) > Date.now()) this.selected.set(quote);
}
```

Review matches basket rows to the offer lines and uses the quoted unit prices. The order summary uses the saved amounts only for matching saved input, otherwise the current offer. Without either, it supplies the basket subtotal with null shipping and total. This distinction prevents a missing amount from appearing as free delivery. If an offer expires during submission, the buyer needs a fresh review unless the original purchase is already recoverable. See [checkout-delivery.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-delivery/checkout-delivery.component.html), [checkout-shipping-quote.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-delivery/checkout-shipping-quote.component.html), [checkout-shipping-quote.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-delivery/checkout-shipping-quote.component.ts), [checkout-review.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-review/checkout-review.component.ts), [checkout.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout.component.html) and [order-totals.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/shared/components/order-totals/order-totals.component.ts).

### 11.3 Payment and safe return

The payment screen checks admission and loads a publishable key. These checks answer separate questions. **Check availability** retries readiness without submitting the order. The card fields can be visible but disabled while a check runs, starts are paused or the form cannot initialize. Stripe Elements has its own enabled state inside its embedded frames. A running webhook listener alone will not enable those fields.

`CheckoutPaymentComponent` compares checkout evidence with the selected terms. Pending confirmation, a mismatch, verification, review and already verified money block payment work. Expired and cancelled sessions also block submission. Confirmation uses the specific attempt. A confirmation result leads to status lookup. The server remains the source of truth.

The checkout service stores an owner-specific recovery record in browser local storage with the original normalized input, request identity and the checkout ID when known. A response can be lost before the ID reaches the browser. The service then resolves the original body. It checks the current user and saved identity again before replacing data that another tab may have changed. Treat the stored address and basket as sensitive. Do not copy browser storage into tickets.

- **Ready or Preparing** with matching input can resume. A safe cancellation closes the old local checkout. Check payment status before considering cancellation.
- **Verifying** means wait and check again. **ReviewRequired** links to the old order and status. Repeated payment on the same protected items stays blocked.
- **Start a new order** is available for a reviewed order with a current identity and different items. The service reads old status, admission and shipping mode together. It checks the saved terms again. A failure keeps the old identity. A successful check permits a fresh selection. The new purchase needs explicit submission.
- **PaymentVerified** is the financial result. The status route `/checkout/success?checkout=<checkout-guid>` can be reloaded without another payment.

See [checkout-payment.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.html), [checkout-payment.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-payment/checkout-payment.component.ts), [checkout.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.service.ts), [checkout-success.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-success/checkout-success.component.ts) and [checkout.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout.routes.ts). The older phrase “Get a quote for a separate order” and the earlier acceptance label described implementation details. The current text describes the customer's decision.

### 11.4 My Orders

`/orders` and `/orders/:id` use [orders.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/orders/orders.routes.ts) and [orders.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/orders.service.ts). The order list keeps payment and shipping information separate. Pending payment links can lead back to the checkout status. Detail displays the saved delivery address, price information and available dispatched parcels. It can show item descriptions, quantities, dispatch date, carrier and a tracking number when supplied.

Missing tracking does not erase the carrier or dispatch date. A missing projection is different from a trusted Not dispatched status. The templates can omit unsupported historical details. They never infer receipt from a handover. See [orders.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/orders/orders.component.html), [order-detailed.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/orders/order-detailed/order-detailed.component.html) and [order.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/shared/models/order.ts).

### 11.5 Purchase Operations

The guarded `/admin/operations` routes reuse the existing administrative area. In **Purchase Operations → Checkouts**, open the checkout to see the read-only accepted quote when available. For physical work open **Dispatch** at `/admin/operations/dispatch`. Filter by readiness or handover, search by order or checkout and follow the order link to `/admin/operations/orders/:id#order-parcels`.

The Angular queue shows loading, error and empty results. Follow the cursor when more candidates exist. Order parcels displays quantities, service, block reasons, states and action history. Select the all-remaining operation for the usual single draft. Manual entry takes only selected line quantities and a reason. An operator can void a draft with a reason, confirm a valid weight and optional packaging, or confirm physical handover of a packed parcel. A dispatched parcel can receive an issue report once.

The form guards against duplicate clicks while busy. Invalid input needs correction. A stale plan needs a reload and a new decision. An uncertain network or server response keeps the original command for retry. The server repeats policy and state checks on every write. Route guards and disabled buttons help the operator avoid mistakes.

Trace the UI through [admin.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/admin.routes.ts), [operations.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/operations.routes.ts), [operations.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/operations.service.ts), [dispatch-queue.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/dispatch-queue.component.ts), [dispatch-queue.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/dispatch-queue.component.html), [operations-detail.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/operations-detail.component.html), [order-parcels.component.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/order-parcels.component.ts), [order-parcels.component.html](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/order-parcels.component.html) and [shipments.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/shared/models/shipments.ts).

### 11.6 Localization

The shop uses translation keys, seeded entries and the Angular translation service. Keep the two languages together when changing a decision. A new key can be seeded without overwriting existing managed translations. Check the effective text after an upgrade.

| Translation key | English | German |
| --- | --- | --- |
| `Checkout.ShippingQuote.StandardDelivery` | Standard Delivery | Standardversand |
| `Orders.NotDispatched` | Not dispatched | Noch nicht versandt |
| `Orders.PartiallyDispatched` | Partially dispatched | Teilweise versandt |
| `Orders.FullyDispatched` | Fully dispatched | Vollständig versandt |
| `Admin.Products.StandardParcel` | Standard parcel approved | Für Standardpaket freigegeben |
| `Checkout.ShippingQuote.StartNewOrder` | Start a new order | Neue Bestellung starten |
| `Checkout.ShippingQuote.AcceptCost` | Accept shipping cost | Versandkosten akzeptieren |

See [localization-entries.json](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Data/SeedData/localization-entries.json), [translation-keys.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/i18n/translation-keys.ts), [translation.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/i18n/translation.service.ts) and [operations-text.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/i18n/operations-text.ts). Some existing payment messages are literal text in templates. Check remaining literal messages separately when reviewing translation coverage.

## 12 Eight end-to-end examples

All eight are teaching scenarios with simulated data. They show what to inspect in the UI and database. Do not infer the state of any real order from their numbers.

### 12.1 A — Standard paid shipping

1. A buyer selects two approved 650 g items at €36.50 each. The DE address passes D02–D03. At least two units are unreserved.
2. Delivery requests a quote. The server calculates 1,400 g with the box. €73 is below €100. It persists an offer at €6.25 shipping, €79.25 total under R02–R06.
3. The buyer selects the cost, reviews €79.25 and submits. The server claims the offer and saves session and attempt under Q06–Q08. Preparation associates 7,925 cents with the provider intent, creates the pending order and holds the units.
4. A matching signed success passes P02–P06. Processing records verified payment, handoff, stock effects and the invoice. The receipt is acknowledged. The order can enter the queue when all checks pass.
5. The operator creates one remaining draft and weighs the box at 1,420 g. Packing records the actual grams. After physical handover the operator records the carrier. The buyer sees two of two units dispatched. No step recalculates the €6.25.

### 12.2 B — Free shipping

Two eligible €50 items weighing 700 g each give 1,500 g with packaging. At exactly €100 the offer explicitly returns zero shipping. The buyer still accepts the cost. The offer, purchase, order and invoice retain €0.00 shipping and €100.00 total. The provider amount is 10,000 cents. Removing approval from an item before acceptance blocks the purchase despite the threshold. V05, R05 and Q05 still apply.

### 12.3 C — Unsupported destination or overweight basket

A buyer supplies `AT`. The form cannot obtain German Standard Delivery. A direct API call rejects the unsupported destination. After switching to a valid DE address, two 1,500 g items plus the 100 g carton weigh 3,100 g. The API rejects the parcel. Neither failure saves a successful offer, reserves inventory or starts a payment. Review remains blocked. D02 and R06 require a genuine correction. B2's manual split cannot make an ineligible checkout valid.

### 12.4 D — The basket changes

A buyer accepts a displayed offer for one unit in Angular, then changes to two before submitting. The shared input no longer matches. The UI requests a new offer and requires acceptance. If a stale tab submits the old offer with the new quantity, the server rechecks the fingerprint and lines. The old offer stays unclaimed on failure. A new address with the same price causes the same protection. Q03–Q07 apply.

### 12.5 E — A rate and a product change later

A paid order retained €6.25 under an old ID-based rule. The merchant archives that exact rule and introduces another revision. An editor later updates a weight. The order detail and invoice still use the purchase amounts. Packing rebuilds the old digest from the saved evidence, including the archived IDs. Missing the archive blocks proof, while the customer price remains €6.25. Restore authentic evidence from controlled history. Q09 and K03 prevent recreating terms from today's catalog.

### 12.6 F — Three units in two parcels

A verified order contains line 501 with two units and line 502 with one. Both stock effects and invoice are complete. The operator uses manual allocation for the first box and the remaining action for the second.

| Action | Available on 501 / 502 | Dispatched | Records and result |
| --- | --- | --- | --- |
| Open plan | 2 / 1 | 0 of 3 | Ready, revision 0. |
| Draft A takes two from 501 | 0 / 1 | 0 of 3 | One item row, action 1. |
| Draft B takes one from 502 | 0 / 0 | 0 of 3 | Another parcel and action 2. |
| Pack both within the proved limit | 0 / 0 | 0 of 3 | Two scale readings, actions 3 and 4. |
| Hand over A | 0 / 0 | 2 of 3 | Action 5. Buyer sees A. B awaits handover. |
| Hand over B | 0 / 0 | 3 of 3 | Action 6. Buyer sees both boxes. |

L04, L06–L07 and H03 explain why cumulative plan revisions reach six while each parcel reaches revision three. There is still one purchase and one accepted delivery charge.

### 12.7 G — Unresolved Stripe payment

Stripe reports success but the signed event uses an unsupported version. The inbox records review and new starts pause. The payment attempt can remain unverified. Local expiry may release the reservations. The browser checks the old order instead of asking the buyer to pay the same items again.

An operator investigates the evidence, fixes the sender and build alignment, and obtains authorization to reopen when safe. The old case remains visible. The customer can choose **Start a new order** for different eligible items, accept a fresh offer and submit a separate request. A duplicate variant remains blocked across basket IDs. No new request changes the earlier receipt, accepted shipping or released reservations. P05–P09 apply. See [the sandbox incident](#154-the-sandbox-version-incident-and-safe-reopening).

### 12.8 H — A new product variant

An administrator adds an active SKU, sets its selling price and records 480 measured grams. With no profile it cannot be quoted. The merchant tests the box, including permitted mixed-item combinations. The editor then selects **Standard parcel approved** and saves with the current row version. The API persists `standard-v1`. A stale editor must reload if another administrator has changed the record.

Once inventory is available and the product is active, a new offer can pass the DE rules. No application setting needs the SKU's database ID. Changing the defining size later requires a new approval decision. V01–V06 and U01 protect both workflows.

## 13 Security, failure handling and maintenance

### 13.1 Think in separate identities

| Scope | Stable identity | What it protects |
| --- | --- | --- |
| Offer | Quote GUID and binding | The terms of one offer. |
| Purchase | Owner, request key and request hash | Conflicting starts, changed terms and lost responses. |
| Provider | Attempt, provider key, account, mode and intent | Duplicate preparation and wrong payment association. |
| Event | Provider receipt identity and payload evidence | Repeated or conflicting webhook delivery. |
| Fulfillment | Unique handoff, completed lines and invoice | Repeat work after a crash. |
| Parcel | Actor and command ID, request hash and revisions | Duplicate actions and stale decisions. |

An **idempotent** operation can receive the same request again without applying its effect twice. This is different from a lock. A lock coordinates simultaneous requests. Idempotency handles repetition even after the first transaction has finished. The quote creation endpoint can issue several offers. The purchase and command boundaries are where a second business effect must be prevented.

### 13.2 Transaction boundaries and recovery

Quoted acceptance uses SQL Server serializable isolation to keep read catalog and inventory evidence stable for the claim. The checkout control row uses update and hold locks. Parcel writes follow the same control-first ordering and lock the target order before making a new change. This design favours consistent decisions. Contention on the shared row is a real scaling consideration. Measure it before considering finer locks.

A provider call cannot share the same commit with SQL. Preparation records its lease and uses the existing provider key. A subsequent transaction binds the result. Reservation creation can still fail after offer acceptance. A saved checkout or review is safer than quietly taking another payment. The payment worker claims, applies and acknowledges work in separate steps. The fulfillment worker validates completed effects when recovering. An invoice email has independent work and retry state. Never promise exactly-once external mail based on a parcel or payment status.

| Observation | First safe check | Avoid |
| --- | --- | --- |
| No price | Inspect mode, seller currency, schedule, delivery-method mapping, variant approval and stock. | Falling back to a legacy method. |
| Disabled card entry | Check availability, test key delivery, environment and form readiness. | Restarting purchases to probe the provider. |
| Missing start response | Resolve the exact saved identity. | Inventing a new key. |
| Expired with payment evidence | Compare signed receipt, associated provider facts and stock effects under review. | Deleting the checkout or marking it verified by hand. |
| Paid but blocked for packing | Inspect receipt completion, execution, invoice, evidence and archived rule. | Reposting stock or changing historical money. |
| Uncertain dispatch result | Reuse the same actor, command ID, target, revision and body. | Handing the same parcel over twice. |

Keep customer addresses, raw browser recovery data, payment material and internal reasons out of public logs and examples. Prefer a request ID, error code and authorized operational view. The consumer order endpoint and administrative plan are intentionally separate data contracts.

## 14 Testing and verification

### 14.1 What each layer can prove

- **Unit tests** isolate country normalization, money, threshold, time, count, weight, balance and command validation. Exact boundary pairs are more useful than many similar happy paths.
- **SQL integration tests** exercise EF mappings, transactions, locks, unique constraints, rollback and contending requests. A fake payment provider makes a lost response reproducible without a real charge. A passing SQL fixture cannot verify an external Stripe destination.
- **Angular service and component tests** check request shape, state transitions, timers, conditional controls and rendered output. Inspect the error state and absence of an extra POST as well as button text.
- **Browser checks** follow visible routes, refreshes and guard behaviour. The committed [checkout-recovery-a6.cy.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/cypress/e2e/checkout-recovery-a6.cy.ts), [checkout-abandon-a6-followup.cy.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/cypress/provider/checkout-abandon-a6-followup.cy.ts), [checkout-elements-a6-followup.cy.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/cypress/provider/checkout-elements-a6-followup.cy.ts) and [checkout-resume-a6-followup.cy.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/cypress/provider/checkout-resume-a6-followup.cy.ts) cover related recovery flows. Read each spec's setup before drawing conclusions about its environment.

### 14.2 Rule-to-test traceability

These are representative links. A file can exercise several decisions. A test of one path cannot prove all combinations in a rule group.

| Rules | Enforcement | Evidence and case to read |
| --- | --- | --- |
| V01–V02 | [ProductVariantService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/ProductVariantService.cs) | [ProductVariantServiceTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ProductVariantServiceTests.cs), [product-variants-editor.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/products/edit-product/product-variants-editor/product-variants-editor.component.spec.ts) and [product-variants-editor.dom.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/products/edit-product/product-variants-editor/product-variants-editor.dom.spec.ts). Compare price-only, weight change, clear and untouched rows. |
| V03–V06, U01 | [ProductVariantsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ProductVariantsController.cs), [ProductVariantService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Services/ProductVariantService.cs) | [PackingApprovalSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/PackingApprovalSqlTests.cs) checks writer roles and stale reapproval. [ShippingQuoteTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShippingQuoteTests.cs) checks every item's current eligibility and rejects legacy-only settings. |
| D01–D03 | [DeliveryCountryCode.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Common/Helpers/DeliveryCountryCode.cs), [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs) | [ApplicationUserServiceAddressTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/Users/ApplicationUserServiceAddressTests.cs), [CheckoutCountryCodeTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/CheckoutCountryCodeTests.cs), [checkout-address.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-address/checkout-address.component.spec.ts) and [ShippingQuoteTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShippingQuoteTests.cs). Check omission, old identity and pickup or invalid addresses. |
| R01–R08 | [StandardParcelShippingCalculator.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Application/Shipping/StandardParcelShippingCalculator.cs) | [StandardParcelShippingCalculatorTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/StandardParcelShippingCalculatorTests.cs) and [ShippingQuoteTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShippingQuoteTests.cs) cover limits, validity windows, money, conflicts, configured thresholds and omission. |
| Q01–Q05 | [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) | [ShippingQuoteTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShippingQuoteTests.cs) checks ownership, duplicate resolution, rule-end expiry and changed inputs even when the total stays the same. |
| Q06–Q09, P01–P04 | [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) | [QuotedCheckoutSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/QuotedCheckoutSqlTests.cs), [QuotedCheckoutTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/QuotedCheckoutTests.cs) and [OrderMoneySnapshotA3Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/OrderMoneySnapshotA3Tests.cs). Compare competing tabs, provider response loss, rollback, replay and saved amounts. |
| P05–P09 | [CheckoutInboxService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutInboxService.cs), [CheckoutEnvironment.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutEnvironment.cs) | [AzureSandboxCheckoutTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/AzureSandboxCheckoutTests.cs), [CheckoutSqlA4Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs), [QuotedCheckoutSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/QuotedCheckoutSqlTests.cs) and [checkout-shipping-quote.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-delivery/checkout-shipping-quote.component.spec.ts). Examine the quarantined capture and separate-order case. |
| L01–L07, U02 | [ShipmentEligibility.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentEligibility.cs), [ShipmentAllocation.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentAllocation.cs) | [ShipmentAllocationTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShipmentAllocationTests.cs) and [ShipmentSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShipmentSqlTests.cs) exercise a race for the last unit, unauthorized writes, foreign lines, void races and failed audit persistence. |
| L08, H03 | [DispatchQueueReader.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/DispatchQueueReader.cs) | [DispatchQueueTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/DispatchQueueTests.cs), [DispatchQueueSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/DispatchQueueSqlTests.cs) and [operations.routes.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/operations.routes.spec.ts). Check attention precedence, sparse pages, new rows and filters. |
| K01–K04, Q09 | [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs), [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs) | [PackingTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/PackingTests.cs), [PackingSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/PackingSqlTests.cs) and [ShippingQuoteTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ShippingQuoteTests.cs). Check replay, limits, original B1 fingerprint and versioned proof. |
| H01–H05 | [ShipmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentService.cs) | [ManualDispatchSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/ManualDispatchSqlTests.cs) exercises one winner, missing packing receipt, invalid states, immutable issue reporting and rollback. [operations.routes.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/operations.routes.spec.ts) covers operator controls. |
| U03–U04 | [CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs) | [CustomerShippingSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/CustomerShippingSqlTests.cs) and [customer-shipping.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/orders/customer-shipping.spec.ts). Check another owner, split orders, legacy compatibility, reload and hidden evidence. |
| P01, P03, P07–P09 | [checkout.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.service.ts), [checkout-shipping.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-shipping.ts) | [checkout.a4.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.a4.spec.ts), [checkout-payment.rendered-a4.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts), [checkout-success.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-success/checkout-success.component.spec.ts) and [checkout-shipping-quote.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-delivery/checkout-shipping-quote.component.spec.ts) cover retained input, paused checkout, mismatched terms and recovery. |
| Package A dependencies | [FulfillmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentService.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) | [FulfillmentSqlA5Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/FulfillmentSqlA5Tests.cs), [RecoverySqlA6Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/RecoverySqlA6Tests.cs) and [InvoiceDeliveryA6Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Services/InvoiceDeliveryA6Tests.cs) cover related processing, recovery and email behaviour. |

### 14.3 Evidence from the Post-B4.2 run

The following totals come from saved local validation artifacts dated 20 December 2026. They describe the recorded run. They are not new executions for this guide. A comparison of the 22 backend and eight frontend files changed in the two final commits against their saved validation workspace found matching contents after normalizing line endings. This comparison does not certify every dependency or deployment setting.

| Evidence | Recorded result | Scope and limitation |
| --- | --- | --- |
| `test-results/backend-release.trx` | 749 executed, 749 passed, 0 failed | Backend Release suite, including existing packages. The suite includes isolated SQL and simulated provider coverage. This is not a count of shipping-only tests. |
| `angular-full.log` | 453 passed in 72 files | Angular regression suite. The separate `angular-production.log` shows bundle generation completed. |
| `browser2.log`, `browser-check.cjs` and `lab-b4.cy.ts` | 3 passed in the successful local browser run | A local fixture harness served the built app with simulated responses. It covered a paused two-item checkout, a reviewed purchase during a pause, and shipping and saved price after an order detail reload. This temporary spec is separate from the committed Cypress suite. |
| `migration.sql` | Guarded additive SQL for the final column | The saved script checks migration history, adds nullable `PackingProfileCode` and records the migration. Script inspection cannot establish which databases have applied it. |

The artifacts are local engineering records. The repository links above provide the test sources for independent review. The counts do not prove that hosted webhooks work, physical products fit a box, historical incidents were resolved or live checkout is approved. No application tests, migrations, purchases or recovery commands were run for this documentation review.

### 14.4 Rechecking a release safely

Use disposable SQL Server databases and the repository's isolated test identities. First exercise a clean schema. Then upgrade a copy containing representative older addresses, unquoted sessions, an accepted legacy-ID quote and parcel actions at each supported revision. Compare money, hashes, row counts, null profile defaults and old rule reconstruction before and after the migration. Check rollback on a failed write and duplicate retries from separate contexts.

Run the backend Release suite and the Angular component suite with test configuration. Build the production browser assets and run the relevant Cypress scenarios with their required fixtures. Keep external mail and real payments disabled. A separately authorized end-to-end Stripe sandbox test must also check receipt version, signature, amount, order association and effects. Record exact revisions and environment with each result. These are recommended checks for a future release.

## 15 Configuration and deployment

This chapter is an operating procedure for an approved **sandbox**. It does not describe the verified configuration of any running site. Keep new starts closed while changing the environment. The authoritative project notes are [README.ShippingQuotes.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/README.ShippingQuotes.md) and [README.DevelopmentCheckout.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/README.DevelopmentCheckout.md). Check the code in [Program.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Program.cs), [CheckoutEnvironment.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutEnvironment.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs) and [FulfillmentService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentService.cs) before applying a later release.

### 15.1 Local Development

In the API's ignored `appsettings.Development.json`, merge the relevant sections into the existing root object. The following shipping example is reproduced from the shipping configuration guide. It begins disabled. The dates are an example UTC window with an exclusive end. Use reviewed dates and a fresh revision for another window. Keep only the real archive belonging to the target database. The example IDs demonstrate old evidence.

```json
{
  "ShippingQuotes": {
    "Enabled": false,
    "RequireQuotedCheckout": true,
    "StandardDeliveryMethodId": 1,
    "LifetimeMinutes": 10,
    "ApprovedRules": [
      {
        "Revision": "sandbox-DE-v2",
        "EffectiveFrom": "2026-12-20T00:00:00Z",
        "EffectiveUntil": "2027-01-19T00:00:00Z",
        "FlatRate": 6.25,
        "FreeShippingThreshold": 100,
        "Parcel": {
          "PackingProfileCode": "standard-v1",
          "PackagingWeightGrams": 100,
          "MaxPackedWeightGrams": 3000,
          "MaxItems": 3
        }
      }
    ],
    "HistoricalRules": [
      {
        "Revision": "demo-DE-v1",
        "EffectiveFrom": "2026-12-19T00:00:00Z",
        "EffectiveUntil": "2027-01-19T00:00:00Z",
        "FlatRate": 6.25,
        "FreeShippingThreshold": 100,
        "Parcel": {
          "PackagingWeightGrams": 100,
          "MaxPackedWeightGrams": 3000,
          "MaxItems": 3,
          "ApprovedVariantIds": [
            42,
            59
          ]
        }
      }
    ]
  }
}
```

`Enabled` allows offer calculation. `RequireQuotedCheckout` selects purchase-capable offers and the current new-checkout UI. False is not a switch back to the old radio buttons. `StandardDeliveryMethodId` must identify an existing delivery method in that database. Its stored price does not override the accepted amount. `LifetimeMinutes` limits the offer rather than the checkout session. Verify `SellerProfile:Currency` is `eur`.

`FreeShippingThreshold` is optional. The rule constructor supplies a nullable default, so omitting the key retains a flat-rate rule during configuration binding. An explicit zero threshold qualifies all eligible baskets. Removing a threshold from one source while leaving it in another may leave the old value effective.

A second example shows safe initial admission settings. Placeholders require private resolution. Use a disposable Development database. The configured data source and database must match the real test connection. These values do not create a connection by themselves.

```json
{
  "CheckoutPayment": {
    "EnableDevelopmentTestCheckout": false,
    "DevelopmentTestDataSource": "<isolated-test-data-source>",
    "DevelopmentTestDatabase": "<isolated-test-database>",
    "ExpectedAccountId": "<approved-sandbox-account>",
    "LiveMode": false
  },
  "Fulfillment": {
    "EnableDevelopmentTestProcessing": false,
    "EnableDevelopmentTestEmail": false
  }
}
```

An authorized sandbox test needs the Development host, the exact approved target, test credentials and `EnableDevelopmentTestCheckout=true`. Enable `Fulfillment:EnableDevelopmentTestProcessing` only when approved for simulated stock and invoice effects. The SQL fulfillment control is an additional gate. Leave `EnableDevelopmentTestEmail=false` unless an authorized test mailbox and pending-work review are in place. A completed invoice may therefore have unsent email work.

Use private .NET User Secrets or controlled environment settings for `CheckoutPayment:SecretKey` and `CheckoutPayment:WebhookSecret`. Configure the matching test account and `CheckoutPayment:PublishableKey`. The payment form can fall back to `StripeSettings:PublishableKey`. Legacy Stripe settings alone do not configure the durable provider and webhook. Never put secrets into Angular, screenshots or a committed file.

### 15.2 Azure App Service sandbox

Use a dedicated sandbox target. App Service settings override file configuration by key. Double underscores express nesting and numeric segments address array elements. A stale key in another source can survive a partial override. Use contiguous indexes. Check effective settings in a protected environment, keep environment-specific values tied to the slot and plan for a restart. See [Microsoft's App Service configuration guidance](https://learn.microsoft.com/en-us/azure/app-service/configure-common).

For a slot with **no earlier accepted offers**, the project guide gives these shipping settings. Enter each as a separate name and value. Replace the sample method ID and schedule with the ones approved for that sandbox.

```text
ShippingQuotes__Enabled=false
ShippingQuotes__RequireQuotedCheckout=true
ShippingQuotes__StandardDeliveryMethodId=1
ShippingQuotes__LifetimeMinutes=10
ShippingQuotes__ApprovedRules__0__Revision=sandbox-DE-v2
ShippingQuotes__ApprovedRules__0__EffectiveFrom=2026-12-20T00:00:00Z
ShippingQuotes__ApprovedRules__0__EffectiveUntil=2027-01-19T00:00:00Z
ShippingQuotes__ApprovedRules__0__FlatRate=6.25
ShippingQuotes__ApprovedRules__0__FreeShippingThreshold=100
ShippingQuotes__ApprovedRules__0__Parcel__PackingProfileCode=standard-v1
ShippingQuotes__ApprovedRules__0__Parcel__PackagingWeightGrams=100
ShippingQuotes__ApprovedRules__0__Parcel__MaxPackedWeightGrams=3000
ShippingQuotes__ApprovedRules__0__Parcel__MaxItems=3
```

| App Setting | Safe starting value or check |
| --- | --- |
| `SellerProfile__Currency` | `eur`. Verify existing value. |
| `CheckoutPayment__LiveMode` | `false`. Keep this value. |
| `CheckoutPayment__AzureSandbox__Enabled` | `false` during setup. Explicitly enable only after sandbox approval. |
| `CheckoutPayment__AzureSandbox__StripeApiVersion` | `2026-12-16.endive` for the pinned SDK and matching sender. |
| `CheckoutPayment__AzureSandbox__SiteName` | Exactly the intended runtime `WEBSITE_SITE_NAME`. |
| `CheckoutPayment__AzureSandbox__HostName` | The intended `WEBSITE_HOSTNAME`, a DNS host ending in `.azurewebsites.net`. |
| `CheckoutPayment__AzureSandbox__DataSource` | Approved sandbox SQL data source only. |
| `CheckoutPayment__AzureSandbox__Database` | Exact database name, including case. |
| `CheckoutPayment__AzureSandbox__ApprovalReference` | Specific approved change reference, at most 200 characters. No wildcard or surrounding whitespace. |
| `CheckoutPayment__ExpectedAccountId` | Configured sandbox account identity. |
| `CheckoutPayment__SecretKey`, `CheckoutPayment__WebhookSecret` | Private test key and secret for the hosted destination. Never reuse the CLI signing secret here. |
| `CheckoutPayment__PublishableKey` | Matching test publishable key. Check any existing `StripeSettings__PublishableKey` fallback. |
| `Fulfillment__EnableAzureSandboxProcessing` | `false` during setup. Requires separate authorization and the SQL processing control to process test orders. |
| `Fulfillment__EnableAzureSandboxEmail` | `false` unless an approved sandbox mail test is intended. |

The Azure sandbox guard expects an ASP.NET Core **Production host environment** plus positive sandbox identification. The host name describes runtime policy. Payment mode remains test-only. Site name, host name and data source comparisons ignore case. Database name and the SDK version must match exactly. Preserve unrelated authentication, storage, cache and email settings. The earlier reported `2026-09-30.endive` version setting would fail the pinned build's comparison. Its current deployed value has not been inspected.

### 15.3 Two webhook paths

```mermaid
flowchart TD
    S[Stripe sandbox event]:::purple --> L[Local CLI listener]:::blue
    S --> A[Hosted event destination]:::purple
    L --> D[Local API on port 6001]:::purple
    A --> Z[Azure sandbox API over HTTPS]:::purple
    D --> V{Correct signature for this sender?}:::orange
    Z --> V
    V -->|No| R[Reject invalid request]:::red
    V -->|Yes| M{Account, mode and version match?}:::orange
    M -->|No| H[Review receipt and protect starts]:::red
    M -->|Yes| I[(Persist event for verification)]:::grey
    classDef blue fill:#dbeafe,stroke:#2563eb,color:#101828,stroke-width:1.5px
    classDef purple fill:#ede9fe,stroke:#7c3aed,color:#101828,stroke-width:1.5px
    classDef grey fill:#e2e8f0,stroke:#64748b,color:#101828,stroke-width:1.5px
    classDef red fill:#fee2e2,stroke:#dc2626,color:#101828,stroke-width:1.5px
    classDef orange fill:#ffedd5,stroke:#c2410c,color:#101828,stroke-width:1.5px
```

The two branches are alternatives for their respective environments. Each uses its own database and signing secret. The common checks describe shared code. Do not direct both environments at the same purchase database.

For a local test API listening on port 6001, the documented command is below. Use it only when the listener reports the version expected by this build.

```bat
stripe listen --events-from @self --events payment_intent.succeeded,payment_intent.payment_failed --latest --forward-to http://localhost:6001/api/payments/webhook --skip-update
```

The two handled event types are `payment_intent.succeeded` and `payment_intent.payment_failed`. Check the listener's **Ready** version every time. `--latest` follows releases and cannot pin a specific date. If the sandbox account default matches the SDK, prefer omitting `--latest` and confirm the resulting version. Stop a mismatched test path. See [Stripe CLI listen](https://docs.stripe.com/cli/listen).

For Azure, configure the intended sandbox event destination for the two events at `https://<approved-sandbox-host>/api/payments/webhook`. Verify the destination's selected snapshot API version directly. A destination with its own configured version can continue producing the older shape after the account default changes. A local CLI command and an Azure environment variable have no authority over that Stripe destination. See [Stripe webhook versioning](https://docs.stripe.com/webhooks/versioning).

Match each signing secret to its actual sender. Preserve the raw request body before signature validation. The CLI and hosted destination can send equivalent events signed with different secrets. See [Stripe signature verification](https://docs.stripe.com/webhooks/signature).

### 15.4 The sandbox version incident and safe reopening

The reported local sandbox incident involved **order 64** for €79.25. Stripe reported success. The shop recorded a signed `payment_intent.succeeded` receipt in review with `unsupported_api_version`. The event used `2026-12-16.endive` while the earlier build expected `2026-11-18.endive`. An HTTP acknowledgment established receipt. It provided no proof of completed verification. A signing-secret error would instead fail at the signature check, before this version decision.

The Post-B4 change moved Stripe.NET from 53.2.1 to 53.3.0. The reviewed [LiliShop.Infrastructure.csproj](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/LiliShop.Infrastructure.csproj) and [Lili.Shop.Tests.csproj](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/Applications/Lili.Shop.Tests/Lili.Shop.Tests.csproj) pin 53.3.0. The project's sandbox tests and operating notes expect `2026-12-16.endive`. The backend compares the signed version to `StripeConfiguration.ApiVersion` and separately checks the Azure sandbox setting. The solution aligns the build and event sources while keeping signature, account and financial checks intact. The mismatch fix applies to compatible incoming events. **No resolution of the original payment is established here.** The incident facts are historical operator observations. No private payment record or live destination was queried for this guide.

Follow this procedure after a mismatch.

1. Keep starts paused. Use SuperAdmin control and audit reads, Purchase Operations and the inbox. Preserve the original session, timestamps, order and receipt. Check whether verification, stock holds, releases, deductions, handoff, invoice or email work already exist.
2. Identify the sender. Compare the deployed SDK, listener or hosted event version, expected account and test mode. Check the correct signing secret privately. Review unrelated pause reasons too.
3. Rebuild and restart the matching API as part of an approved rollout. Correct the actual sender configuration and applicable sandbox setting. Verify signed test delivery in isolation. Inspect the stored event and processing result, beyond the HTTP response.
4. For an eligible expired case use the read-only inspection endpoint. Reconcile amount and identity, refunds or disputes and physical stock separately. Never infer that released units are still available. Route the case to an authorized financial and inventory decision. A fulfillment retry can only work with existing verified work.
5. Keep unresolved cases visible. Do not blindly replay a receipt, replace its payload, erase a session, force verification or create another payment for the same items. A duplicate receipt can remain in review. A changed payload under the same event identity can itself cause a conflict.
6. Only with explicit operational approval, read the current control revision and submit `newFlowEnabled=true`, `startsPaused=false` and a meaningful reason through the [control endpoint](#97-superadmin-admission-controls). Check fulfillment permission separately. Re-read admission and mode. Use **Check availability** before a distinct approved sandbox test.
7. Monitor the new receipt, matching amount, order, stock and invoice. Stop again on inconsistent evidence. A successful new purchase cannot settle the earlier incident or prove every failure path.

Useful Postman reads follow. Replace the GUID placeholder with an authorized checkout identifier. These requests do not create a new purchase.

```http
GET http://localhost:6001/api/checkout/availability HTTP/1.1
Authorization: Bearer <customer-test-token>
```

```http
GET http://localhost:6001/api/checkout/control HTTP/1.1
Authorization: Bearer <superadmin-test-token>
```

```http
GET http://localhost:6001/api/operations/checkouts/<checkout-guid>/payment-inspection HTTP/1.1
Authorization: Bearer <superadmin-test-token>
```

### 15.5 Upgrade, activation and rollback

1. **Inventory the target.** Back up the database, schema history and effective rate history. Identify open offers, accepted purchases and unresolved incidents. Pause new starts using the audited control. Allow unaccepted offers to expire or obtain new terms later.
2. **Preserve old rules.** Before replacing an active revision, retain its original window, rate, threshold or absence, limits and fit evidence in `HistoricalRules`. In Azure substitute `ShippingQuotes__HistoricalRules__0__` for the active prefix for those exact fields. Old ID rules use `ShippingQuotes__HistoricalRules__0__Parcel__ApprovedVariantIds__0`, `ShippingQuotes__HistoricalRules__0__Parcel__ApprovedVariantIds__1` and subsequent indexes. They omit the profile. Retired profile rules keep their original code. Use the original database's IDs only.
3. **Prepare the schema.** Review [the migration order](#71-migration-order) against the target history and rehearse an upgrade on an isolated copy. The API calls `Database.MigrateAsync()` at startup. Starting it can change a database. For a controlled upgrade from B2.4 review the EF script through `20261220113548_PostB42VariantPackingProfile` before starting one new instance. Earlier databases need every missing migration in order. The final change adds one nullable column and grants no approvals.
4. **Install matching builds under a pause.** Keep quoting disabled while replacing the active settings. Remove obsolete `ApprovedRules:*:Parcel:ApprovedVariantIds` from every active source. Check the correct method ID, currency, deployment identity and webhook alignment. Verify translation seed updates and both languages. Confirm historical packing proof against known saved purchases.
5. **Approve products individually.** Enter real measurements and assess physical combinations. Grant the supported profile in the editor. Do not assign arbitrary test weights or bulk approve a catalog for commercial use.
6. **Enable offers in an approved sandbox only.** Set `ShippingQuotes:Enabled=true` or `ShippingQuotes__Enabled=true`, retain required mode and restart as needed. Check an approved item and an unapproved or overweight basket. Compare `GET /api/checkout/shipping-mode` with `GET /api/checkout/availability`. Correct offers and paused starts can coexist.
7. **Approve processing separately.** SuperAdmin `GET /api/fulfillment/control` reads the current control. `PUT /api/fulfillment/control` takes `revision`, `enabled` and `reason`. Processing also requires the matching environment flag. See [FulfillmentController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/FulfillmentController.cs). Follow the [reopening checks](#154-the-sandbox-version-incident-and-safe-reopening) before admitting starts.
8. **Rollback safely if needed.** Pause starts and disable new offers. Retain the schema, all evidence and archived rates. A pre-profile binary cannot prove a newer profile binding. Do not drop the column or restore a legacy purchase path as a shortcut.

For a later price change, create a unique revision with a non-overlapping effective window. Keep the old rule in the approved schedule while it still needs to sell, then archive it without changing its original dates. An early withdrawal may require a paused cutover and fresh offers. Never keep the same revision in both sections. Retain proof throughout the life of affected records. A wider box contract or higher item limit requires renewed fit assessment.

**Live production payments remain outside this release.** Keep starts closed without merchant-approved rates, physical validation, financial reconciliation procedures and a separate release decision. The reviewed test-environment gate does not grant live admission by flipping `LiveMode`.

## 16 Maintenance and future development

### 16.1 Safe extension points

The following are proposals. None of these rows describes a new capability delivered by B3.

| Future need | Reuse | Additional work and decision |
| --- | --- | --- |
| Multiple zones and international shipping | Normalized country and saved destination | Define supported regions, postal policies, customs, currencies and merchant terms. Version the new decision inputs. |
| More box sizes and profiles | Variant approval, evidence digest, measured grams | Store verified dimensions and fit rules, distinguish packaging contracts and define mixed-profile behaviour. Test old fingerprints permanently. |
| More advanced packing | Parcel balances and manual split | Add a tested planning algorithm only if the business needs it. Establish how a multi-box quote affects price before taking payment. |
| Multiple delivery services | Offer service, mapped method and frozen terms | Add service-specific eligibility, customer selection, effective schedules and tests for cross-service substitution. |
| DHL, Hermes or another carrier | Parcel contents, confirmed weight and command receipts | Introduce an adapter for each contracted service, separate carrier cost, credentials, retry identity and a durable label purchase result. Handle timeouts before buying a second label. |
| Tracking updates and delivery confirmation | Recorded carrier and tracking reference | Authenticate events, deduplicate, handle out-of-order updates and define reliable delivery evidence. Keep physical handover as its own event. |
| Returns and refunds in Package C | Immutable purchased lines, invoice and dispatch evidence | Define return authorization, received quantities, restocking decisions, partial refunds, accounting documents and reconciliation. Preserve original sales and dispatch actions. |

### 16.2 Review checklist for a change

Start with the invariant at risk. For a new price input, ask whether it belongs in the offer, the request comparison, the frozen purchase or all three. For a new parcel operation, specify its allowed state, who may perform it, the audit evidence and the retry result. For a customer-visible field, justify why the owner needs it and what to show when the evidence conflicts. Keep compatibility tests for at least one earlier unquoted purchase, one archived ID rule and one profile-based purchase.

## 17 Glossary and completion matrix

### 17.1 Glossary

| Term | Meaning in this guide |
| --- | --- |
| Admission | Permission to start or advance a checkout under the current environment and operational controls. |
| Allocation | Assignment of already accounted-for order units to parcels. |
| Binding or fingerprint | Digest used to compare a precise set of facts with earlier evidence. |
| Cursor | Last position used to continue a stable ordered query. |
| Dispatch | Recorded handover to a carrier. |
| Fulfillment handoff | Durable link from verified payment to stock and invoice processing. |
| Inbox | Stored payment receipts waiting for, completing or requiring review of verification. |
| Lease | Temporary permission for a worker to complete a specific task. |
| Minor unit | Smallest monetary unit used here, one euro cent. |
| Packing profile | Merchant approval that a variant fits under a particular physical packing contract. |
| Projection | Selected fields produced for one type of reader. |
| Reservation | Temporary hold reducing units available to other buyers. |
| Revision | A version of a rate, control, plan or parcel. Each belongs to its own scope. |
| Row version | Database concurrency value used to detect a stale record. |
| Snapshot | Saved purchase facts that survive later catalog and configuration changes. |
| Webhook acknowledgment | HTTP confirmation of receipt. Financial verification is a separate step. |

### 17.2 Completion matrix

| Stage | Status at the pinned revisions | Boundary |
| --- | --- | --- |
| B0 | Review complete | Architectural proposals require separate implementation evidence. |
| B1.1 | Complete | Variant grams and omission-safe editing. |
| B1.2 | Complete | Nullable countries and historical preservation. |
| B1.3 | Complete | Configured German EUR standard parcel. |
| B1.4 | Complete | Owned expiring offers and revalidation. |
| B1.5 | Complete | Single acceptance, durable recovery and saved amounts. |
| B2.1 | Complete | Drafts, manual split, void and audited commands. |
| B2.2 | Complete | Read-only queue and derived readiness. |
| B2.3 | Complete | One remaining draft and measured packing. |
| B2.4 | Complete | Manual handover, issue reporting and progress. |
| B3 | Deliberately postponed | No carrier API, automatic labels, tracking feed or proof of delivery. |
| B4 | Complete | Quote-only new UI and owner-scoped shipping. |
| Post-B4 | Complete in code | Version alignment and protection of unresolved purchases. Individual incidents remain separate. |
| Post-B4.2 | Complete in code | Catalog approval and archived rule compatibility. |
| Deployment | Procedure documented | Actual environment settings, merchant approval, activation and live readiness are unverified. |

The agreed Package B development scope is complete at these revisions. Operational rollout and the deferred carrier work require their own decisions.

## 18 References and source map

### 18.1 Design and operating documents

- [LiliShop_Feature_Review_Roadmap_2026-10-21_EN.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/LiliShop_Feature_Review_Roadmap_2026-10-21_EN.md) gives the wider roadmap.
- [PACKAGE_B0_SHIPPING_AND_ORDERS_ARCHITECTURE_REVIEW.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/PACKAGE_B0_SHIPPING_AND_ORDERS_ARCHITECTURE_REVIEW.md) gives the original constraints, alternatives and proposed phases.
- [PRODUCT_VARIANT_AND_INVOICE_ARCHITECTURE_GUIDE.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/PRODUCT_VARIANT_AND_INVOICE_ARCHITECTURE_GUIDE.md) explains the older variant and financial boundaries.
- [README.ShippingQuotes.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/README.ShippingQuotes.md) and [README.DevelopmentCheckout.md](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/README.DevelopmentCheckout.md) provide the sandbox setup and operational checks.

### 18.2 Commit map

These are Git subjects in implementation order. A dash means no corresponding change is listed for that repository in this sequence. The B3 gap is intentional. Follow the commit link for the historical diff, or the file links in the guide for the final reviewed version.

| Stage | Backend | Angular |
| --- | --- | --- |
| B0 | [f900ef9](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/f900ef91f72988c8d76841a52a56c4f63699c788) docs(roadmap): add Package B0 shipping and order architecture review | — |
| B1.1 | [244f8b9](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/244f8b9e6bde58692cf6969b78e8a7eb92b9ab4f) fix(variants): preserve weight in batch updates | [b0ad946](https://github.com/jahanalem/LiliShop-frontend-angular/commit/b0ad9461700f24ac86b0a315dae0b327002a8bf8) fix(variants): support safe weight editing |
| B1.2 | [483c279](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/483c279afcf72b28ad8becfae59aaf443dac8b9f) feat(shipping): add delivery country support and database migration | [5ef502d](https://github.com/jahanalem/LiliShop-frontend-angular/commit/5ef502d65516e2cdefa40ee2b785fceadd62908d) feat(checkout): add delivery country input and order display |
| B1.3 | [67fa193](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/67fa1931f9aff560584780a913aa66c387b6955b) feat(shipping): implement domestic shipping rate calculator (B1.3) | — |
| B1.4 | [8019671](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/80196717e5938623e5376afd5dd31966a85ee2cf) feat(shipping): add secure shipping quotes API and persistence (B1.4) | [3c0bcb6](https://github.com/jahanalem/LiliShop-frontend-angular/commit/3c0bcb6ce9510162d4270fcbf36d1f449dfebc06) feat(checkout): add shipping quote preview to delivery step (B1.4) |
| B1.5 | [841b0f0](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/841b0f0134774af3a41da1385001b0f7b5e40e6d) feat(checkout): securely bind shipping quotes to checkout (B1.5) | [9ac20f3](https://github.com/jahanalem/LiliShop-frontend-angular/commit/9ac20f3aa10cde0f53ef663f6c6e4d034ad99c97) feat(checkout): integrate accepted shipping quotes into checkout UI (B1.5) |
| B2.1 | [d12e0c7](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/d12e0c79bb5dbe072abac435b2ceadedffe0ef35) feat(shipping): add draft parcel allocation and audit safeguards (B2.1) | [bf73915](https://github.com/jahanalem/LiliShop-frontend-angular/commit/bf7391551ea629a9f13c9d6ec9a49e83dc9396b5) feat(admin): add draft parcel management to order details (B2.1) |
| B2.2 | [755cef7](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/755cef7d7608ee7c2584ae43035cb694aa248fe2) feat(shipping): add secure admin dispatch queue API (B2.2) | [4ce018c](https://github.com/jahanalem/LiliShop-frontend-angular/commit/4ce018cea54767117c5855545e3d314fcf21537d) feat(admin): add searchable dispatch queue UI (B2.2) |
| B2.3 | [bdc3307](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/bdc33071486cc91665ed7fe2da8b827180f6af48) feat(shipping): add secure parcel packing confirmation (B2.3) | [34e2fe1](https://github.com/jahanalem/LiliShop-frontend-angular/commit/34e2fe10c48dc95862104cdd2666c29406bd6004) feat(admin): simplify parcel creation and packing workflow (B2.3) |
| B2.4 | [1f80c31](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/1f80c31b7835ea00e5a534366e1691a40fb00f60) feat(shipping): add secure manual parcel dispatch and order status (B2.4) | [b4bf931](https://github.com/jahanalem/LiliShop-frontend-angular/commit/b4bf9315bc4b910d412a75b41def73b131d06aad) feat(admin): add parcel dispatch workflow and shipping progress (B2.4) |
| B4 | [cb413cb](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/cb413cb6c9ab265fe8ebfd566f9e2895f79edfd8) feat(shipping): secure quoted checkout and expose customer shipment status (B4) | [95fbce8](https://github.com/jahanalem/LiliShop-frontend-angular/commit/95fbce80d8d0fb38036ba8d8aed61af78cc4a20b) feat(checkout): simplify delivery and display order shipping progress (B4) |
| Post-B4 | [8256167](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/82561676609b7c2913f640534d1a05b4210bc8b5) fix(checkout): align Stripe API version and protect unresolved payment recovery | [e7d872a](https://github.com/jahanalem/LiliShop-frontend-angular/commit/e7d872a71792dd95419082b3459b3c62aeb0170e) fix(checkout): improve unresolved payment recovery and customer guidance |
| Post-B4.2 | [9e7d871](https://github.com/jahanalem/LiliShop-backend-dotnet/commit/9e7d87100707d56ec56984e303cb641406e723a6) feat(shipping): introduce database-driven variant packing eligibility (Post-B4.2) | [821aa19](https://github.com/jahanalem/LiliShop-frontend-angular/commit/821aa195857316afc52c2c6880981288ad353848) feat(shipping): add variant shipping approval and simplify checkout UX (Post-B4.2) |

### 18.3 Where to begin in the source

| Question | Entry point |
| --- | --- |
| Which files define the data? | [ProductVariant.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/ProductVariant.cs), [ShippingQuote.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/ShippingQuote.cs), [CheckoutRecords.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/Checkout/CheckoutRecords.cs), [FulfillmentRecords.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/Checkout/FulfillmentRecords.cs), [Shipment.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Domain/Entities/Shipping/Shipment.cs) and [the seven migrations](#71-migration-order). |
| Where does a decision become an HTTP response? | [CheckoutController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/CheckoutController.cs), [ShipmentsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/ShipmentsController.cs), [OperationsController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/OperationsController.cs) and [OrdersController.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.API/Controllers/OrdersController.cs). |
| Where are saved facts compared? | [CheckoutProtocol.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutProtocol.cs), [ShippingQuoteService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShippingQuoteService.cs), [CheckoutService.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/CheckoutService.cs), [FulfillmentEvidence.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/FulfillmentEvidence.cs) and [ShipmentEligibility.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/ShipmentEligibility.cs). |
| How do operations and customers see different facts? | [AdminOperationsReader.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Checkout/AdminOperationsReader.cs), [DispatchQueueReader.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/DispatchQueueReader.cs) and [CustomerShipping.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/9e7d87100707d56ec56984e303cb641406e723a6/Main/LiliShop.Infrastructure/Shipping/CustomerShipping.cs). |
| Where does Angular decide what to show? | [app.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/app.routes.ts), [user-layout.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/user-layout.routes.ts), [checkout-shipping.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/checkout/checkout-shipping.ts), [checkout.service.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/core/services/checkout.service.ts), [operations.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/admin-area/admin/operations/operations.routes.ts) and [orders.routes.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/821aa195857316afc52c2c6880981288ad353848/src/app/features/user-area/orders/orders.routes.ts). |
| Which tests should I open first? | [Rule-to-test traceability](#142-rule-to-test-traceability) links representative unit, SQL and browser-facing tests for each decision. |
