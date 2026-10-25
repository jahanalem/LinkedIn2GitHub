# 0071 — Documentation verification

Verified on 25 October 2026. This packet documents current local source; it does not certify a deployment or activate anything.

## Source and preservation

| Repository | Documented HEAD | Working tree at capture and final source verification |
| --- | --- | --- |
| Backend | `e595a1c7be747561b9d918d4d7403e09ae97a783` | Clean |
| Frontend | `bc9d988472ca7e7414bed28be788ba5dd49b4ec9` | Clean |
| Documentation baseline | `02a57fea2b344ed5882727ab7a5de30c95e51708` | Clean before adding only the new 0071 packet |

The [manifest](0071_Source_Manifest.json) records SHA-256 hashes for 100 selected application/migration/schema/template files and 11 existing test-source files. No uncommitted application variant needed a separate attribution. Applicable repository instructions were checked before writing. Existing articles 0068–0070 were used as historical context; current source controls the described behavior. The existing README and earlier articles were preserved. Outputs remain uncommitted in the original documentation checkout.

No application code, dependency manifest, secret, runtime setting or database was edited. No application build/test suite, purchase, worker, signed-event replay or email was run. Rendering packages were installed in an isolated documentation tools directory outside both application checkouts.

## Coverage and source links

- **239 mapped technical nodes**, **464 semantic connections**, **138 explicit decisions** and **16 numbered panels** in one connected master. Every decision has labeled exits. Completed HTTP/PDF facts and inactive-code notes are declared sinks, not unexplained waiting paths.
- The main article contains the complete node table and every modeled connection. The [source inventory](0071_Source_Checkpoint_Inventory.md) separately classifies **851 source checkpoints**: 522 mapped checks, 49 inactive compatibility checks, 46 environmental boundaries, 46 retired-entry checks, 120 conditions outside the purchase boundary, 64 authentication-boundary conditions and 4 presentation boundaries. None remain pending. A lexical checkpoint is not a distinct branch count; several lines can enforce one fail-closed guard.
- All 397 node-reference occurrences (219 unique pinned source anchors) were checked against actual source lines. Repository-relative paths exist in the recorded Git trees; local bytes match the manifest hashes. Test-source links are also pinned. This is local Git/path/anchor validation, **not a claim of an HTTP request to every GitHub URL**.
- Relative documentation/asset links and explicit node anchors were checked. The single embedded Mermaid block is byte-identical to the standalone source (UTF-8, LF): SHA-256 `b6707dcf059c8241c82f735ec8e1bac5a157c0c7b63163aa4c2f1cc5cc99c831`.
- Privacy checks cover machine paths, actual provider/customer IDs, private runtime URLs and key/secret-shaped literals in published outputs. Synthetic arithmetic is EUR 50.00 + EUR 35.00 + EUR 5.00 = EUR 90.00 = 9,000 minor units. Stock checkpoints are A 10/0 → 10/2 → 8/0 and B 6/0 → 6/1 → 5/0.

Expression-bodied environment/lease predicates, DI bindings, SQL uniqueness/FK constraints, EF save guards and migration defaults supplement the lexical scan and are named in the node table. Gallery/subscription/account-administration conditions are explicitly excluded. Reachable legacy expiry/invoice reconciliation and dormant sale/payment/fallback bodies have separate dispositions; none is silently substituted for current durable checkout.

The actual current DI is direct SMTP for general mail and a separate structured SMTP transport for durable invoices. SendGrid-first/Gmail fallback remains the owner's intended policy and an unwired helper body in this snapshot. That distinction is documented as source truth; no wiring was changed.

Existing tests inspected as source contracts, **not executed for this task**:

| Pinned test source | Repository | Evidence status |
| --- | --- | --- |
| [CheckoutSqlA4Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/CheckoutSqlA4Tests.cs) | Backend | Source inspected only; no execution |
| [FulfillmentSqlA5Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/FulfillmentSqlA5Tests.cs) | Backend | Source inspected only; no execution |
| [RecoverySqlA6Tests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/RecoverySqlA6Tests.cs) | Backend | Source inspected only; no execution |
| [FastCheckoutProcessingSqlTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/FastCheckoutProcessingSqlTests.cs) | Backend | Source inspected only; no execution |
| [SmtpInvoiceMailTransportTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/SmtpInvoiceMailTransportTests.cs) | Backend | Source inspected only; no execution |
| [InvoiceServiceTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/InvoiceServiceTests.cs) | Backend | Source inspected only; no execution |
| [AzureSandboxCheckoutTests.cs](https://github.com/jahanalem/LiliShop-backend-dotnet/blob/e595a1c7be747561b9d918d4d7403e09ae97a783/Main/Applications/Lili.Shop.Tests/Services/AzureSandboxCheckoutTests.cs) | Backend | Source inspected only; no execution |
| [checkout.routes.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/bc9d988472ca7e7414bed28be788ba5dd49b4ec9/src/app/features/user-area/checkout/checkout.routes.spec.ts) | Frontend | Source inspected only; no execution |
| [checkout-success.component.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/bc9d988472ca7e7414bed28be788ba5dd49b4ec9/src/app/features/user-area/checkout/checkout-success/checkout-success.component.spec.ts) | Frontend | Source inspected only; no execution |
| [checkout-payment-config.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/bc9d988472ca7e7414bed28be788ba5dd49b4ec9/src/app/core/services/checkout-payment-config.spec.ts) | Frontend | Source inspected only; no execution |
| [checkout-payment.rendered-a4.spec.ts](https://github.com/jahanalem/LiliShop-frontend-angular/blob/bc9d988472ca7e7414bed28be788ba5dd49b4ec9/src/app/features/user-area/checkout/checkout-payment/checkout-payment.rendered-a4.spec.ts) | Frontend | Source inspected only; no execution |

## Renderer and actual vector inspection

| Tool | Observed version / use |
| --- | --- |
| Mermaid | **12.2.0**, complete source parsed and rendered |
| Official Mermaid CLI | **12.0.0**, parser/export compatibility checked during drafting |
| Official ELK layout loader | **1.0.1**, used for final vector layout |
| Puppeteer | **25.16.0**, isolated local headless browser; no signed-in browser profile |
| Node.js | **24.22.1**, documentation tools only |

The final source is 40,798 characters with 480 renderer edges: 464 semantic connections plus 16 invisible spacing constraints. It stays below Mermaid's default 50,000-character and 500-edge limits; no limit was raised. Invisible constraints order panels and two independent admin projections only; they carry no application control flow and are excluded from the semantic matrix. Compound-group declarations are reversed in source to produce panels 01–16 top to bottom with the selected ELK model-order strategy. Labels and IDs retain the same meaning in other compatible layouts.

Final exports use 22 px node and edge text, native SVG text/shapes, opaque print/dark backgrounds, no foreignObject, no raster diagram, no external font/image dependency and no embedded application credentials. Each already-laid-out Mermaid word-tspan row was flattened to one SVG text run to preserve inter-word spaces in print engines. This changes no wording, shape, connector or layout. JSON export options are separate; the Mermaid source has no click handler, HTML label, initialization directive or frontmatter.

Actual visual inspection included the full layout overview, readable crops of selection/readiness, reservation rollback, financial commit/review, both A/B checkpoints, invoice reuse/numbering, SMTP/send outcomes, operator actions and legacy coexistence. Native-size and half-size A/B views plus a dark presentation crop were inspected. Long cross-panel recovery/association connectors remain intentionally present; they require zooming and node-ID lookup. Connector crossings use the renderer's bridge treatment and labeled endpoints; there is no promise of a crossing-free graph.

Automated final geometry checks cover all node and edge-label bounds: zero node/node, edge-label/node or edge-label/edge-label overlaps, no node/label clipping outside the SVG viewBox, numbered panel order and a peak of **four simultaneous horizontal nodes**. They do not prove every connector crossing is unambiguous to every reader. The [machine-readable results](0071_Diagrams/validation-results.json) and [light geometry](0071_Diagrams/complete-purchase-master.svg.layout.json) preserve the measured checks.

GitHub's hosted renderer was not exercised by publishing this packet. No confirmed GitHub size failure was observed. Its layout/version may differ; the entire master source and downloadable vectors remain authoritative if its preview is inconvenient. No substitute overview has replaced the master.

## Print dimensions from the final SVG

The light/dark vector viewBox is **7319.13 × 55099.99 SVG pixels**. Using 96 px/in and 72 pt/in, 22 px text is **16.5 pt at native size**. Native physical extent is 1.937 × 14.579 m, before printer margins.

| Print choice | Actual node text | Suitability |
| --- | --- | --- |
| Custom portrait roll, about **0.94 × 7.07 m** diagram area | 8 pt | Small but readable reference lettering at close distance; allow margins beyond this area |
| Custom portrait roll, about **1.17 × 8.84 m** diagram area | 10 pt | Better close-reading master; allow margins |
| A0 portrait, entire master fitted without margins | 1.35 pt | Too small to read; layout preview only |
| A1 portrait, entire master fitted without margins | 0.95 pt | Too small to read; layout preview only |

Use roughly **1.0 × 7.2 m** paper for the 8 pt area or **1.2 × 9.0 m** paper for the 10 pt area, after agreeing margins with the printer. A0/A1 is useful for tiling, not for fitting the full graph to one readable sheet. At the 8 pt scale, A0 portrait tiles with 20 mm margins and approximately 10 mm overlap need about **two columns by seven rows (14 sheets)**. Printer scaling/overlap must be checked; print one full-size section before ordering a long roll. Do not use “fit to page” if it reduces the agreed text size. PDF was optional and is not supplied; the SVG itself is vector and can be placed in a printer's vector workflow.

## Reproduce without changing an application

Use a fresh documentation-only directory. Copy [render-master.mjs](0071_Diagrams/render-master.mjs), the [master .mmd](0071_Diagrams/complete-purchase-master.mmd) and both renderer JSON files into it. With Node 24, install `mermaid@12.2.0`, `@mermaid-js/layout-elk@1.0.1` and `puppeteer@25.16.0` there. Set `PUPPETEER_SKIP_DOWNLOAD=1` before installation when reusing Chrome; set `BROWSER_EXECUTABLE` to that existing browser executable. Package downloads are a separate owner action; nothing needs to be installed in an application project.

```text
node render-master.mjs complete-purchase-master.mmd complete-purchase-master.svg render-light.json
node render-master.mjs complete-purchase-master.mmd complete-purchase-master-dark.svg render-dark.json
```

The script registers the official ELK loader, serves only local package modules on an ephemeral loopback port, renders in an isolated headless browser and closes it. The exported options alone do not register ELK in every Mermaid host. Different fonts/browser versions can move geometry; repeat visual/print checks after rerendering.

## Remaining limits

This is a reviewed source map, not a fresh concurrency/integration or deployment test. Conditional environment readiness and actual SMTP host/account credentials are deliberately not inferred or reproduced. Source branches are grouped where they share an operational outcome, with their exact condition/disposition retained in the inventory. There is no claim of a new refund, shipment, uncertain-mail resend, guest checkout or active SendGrid fallback. Application behavior beyond the declared purchase boundary is not mapped as a new purchase feature.
