# Article 0072: source snapshot and documentation verification

Checked on 27 October 2026. This note accompanies [the article](0072_Building_Admin_Operations_Views_for_Checkout_and_Order_Recovery_in_LiliShop.md).

## Source and preservation boundary

| Repository | Inspected commit | Starting relevant state |
| --- | --- | --- |
| Backend | `a0fda215359d1200a3895e255e2860b83a3b0548` | Clean |
| Frontend | `017892e5977651c602c79115dc56cee3609175d7` | Clean |
| Documentation | `0cf26504ef947ae871681e074aa29f7829e79667` | Three pre-existing untracked PDF exports |

The two application commits and the starting documentation commit were available on GitHub. All 46 source files in [the manifest](0072_Source_Manifest.json) were compared with their committed contents, allowing only working-tree line-ending differences. Manifest SHA-256 values describe the inspected local bytes. No source excerpt is attributed to an uncommitted application change.

The backend admin implementation and validation changes, from feature parent `f6fa3dd` to the inspected commit, have no changes under the existing Data directory. Current EF mappings and the read service were also inspected. The admin feature adds neither SQL tables nor a migration. Normal existing schema prerequisites still apply.

This writing task changes documentation only. Application files, tests, configuration, databases, release controls and deployed assets remain untouched. Three unrelated existing PDF exports are preserved. No application suite, restore scenario, service activation, provider operation, email, payment, commit or publication was performed for this task.

## Checks performed during writing

- Compared current source hashes and committed contents for 18 backend and 28 frontend files; inspected the three design/implementation/follow-up reports and retained result evidence.
- Matched all 15 C#, TypeScript and HTML excerpts to inspected source text, and checked the 12 controller GET routes against all 12 public reader operations. Checked DTO type names, helper names, declared filters/search/sorts and the 18 mapped SQL table names.
- Parsed both explicitly synthetic JSON responses and checked their exact field sets, primitive types, nullability and nested shapes against the current TypeScript interfaces. Cross-checked these interfaces with the C# DTO records. Checked shared identities, two saved lines, one completion record, three purchased units and the EUR 65 + 5 = 70 / 7,000-minor-unit example.
- Parsed Markdown with Marked: 37 headings, three internal anchor links, 20 relative links and 61 occurrences of commit-pinned source/repository links. Checked heading uniqueness, anchor targets, local destinations and pinned source paths. The counts include repeated links to the same source.
- Checked every inline Mermaid block against its exported source; rendered all seven diagrams to SVG and PNG with Mermaid 12.2.0 in headless Chrome 156.0.8078.48. Visually inspected all seven final renders for readability, labels, clipping and relationships. There are no HTML labels or click directives, and no diagram has more than five participants/nodes across a row.
- Reviewed physical foreign keys separately from checked logical associations. Checked that missing execution/money/evidence, historical handoff labels and independent processing/mail outcomes are described without inventing persisted values or new effects.
- Checked that authored public files contain no machine-absolute links, credentials, raw purchase/facts JSON, provider keys or private customer/connection data. The example purchase is invented.

The article links seven SVG exports and their `.mmd` sources in `0072_Diagrams`. Inline Mermaid is the normal GitHub reading format; the exports also make the checked diagrams available independently.

## Historical application evidence

These results were recorded by earlier tasks. They were inspected, not rerun during documentation work.

| Phase | Retained evidence | Recorded result and boundary |
| --- | --- | --- |
| Admin implementation | `backend-final.trx`, `frontend-full-final.log`, build logs | Backend 565 passed / one restore skip; frontend 329 passed cases with three uncaught errors. Both builds passed. |
| Earlier browser coverage | `cypress.log`, browser evidence index | Six Cypress cases with the built UI and a synthetic API host. This was not authenticated real-SQL API integration. |
| Validation follow-up | `validation-summary.json`, `backend-full.trx`, frontend and build logs | Backend 566 passed / zero skipped; frontend 331 passed cases / zero uncaught errors / exit 0. Both builds passed. These are test-case totals, not assertion counts. |
| Restore coverage in the follow-up | Restore TRX, backup and restore equality evidence | Actual isolated SQL backup/restore prerequisites, a partial saved purchase, nonduplicated completion and uncertain-mail non-send assertions. The normal prerequisite guard remains. |
| Authenticated browser follow-up | `authenticated-browser-smoke.json` and screenshots | Actual OperationsController and reader with SQL and application Identity/JWT validation; SuperAdmin 200, missing 404, Standard 403, anonymous/tampered 401, unchanged business snapshot. A fixture credential-login/bootstrap adapter was used. Full production AccountController/MFA/refresh/login behavior was not covered. |

The reports' names and inspected SHA-256 values identify this local historical evidence without publishing raw machine paths or fixture configuration:

| Report | SHA-256 at inspection |
| --- | --- |
| `ADMIN_OPERATIONS_DESIGN.md` | `52e9c792635b8f0ff9a3ceb7500843f482160648205567482999fd147d150b19` |
| `ADMIN_OPERATIONS_IMPLEMENTATION_REPORT.md` | `8fd9fb152c7bcda0837df337f5880f2880517a650af025d734ba2b15ed639b61` |
| `ADMIN_OPERATIONS_VALIDATION_FOLLOWUP_REPORT.md` | `c13d671fe7fca0b64073b2042cba0366f4e95365ece0faaae8aa3b0641bd0f66` |

The follow-up source changes are committed in the inspected application snapshots. Report language such as “uncommitted” describes its earlier phase, not today's source state. The article intentionally retains both the earlier incomplete validation and the later corrected results.

## Remaining verification limits

The article is uncommitted and unpublished. Its hosted GitHub page and GitHub's exact Mermaid renderer version were therefore not verified. Every diagram was rendered and visually checked locally using the versions above. Source contract checks and historical tests do not prove new deployment readiness, provider delivery or every possible operational scenario.
