# TECHM8 Staff Portal

Internal staff web portal for TECHM8 quoting, intake, reporting, LCD inventory, and internal troubleshooting guides.

Public company website:
- [https://www.techm8australia.com/](https://www.techm8australia.com/)

This repo is the internal staff site, not the public website.

## Core Entry Points

Used-device access and publishing checks: `node tests/used-device-buyback.cjs` and the rollback-only SQL checks in `supabase/tests/used_device_*.sql` (including `used_device_sale_test.sql`) and `supabase/tests/buyback_intake_rework.sql`, plus `node tests/admin-used-device-stock.cjs` for the admin page (website listings run against the website project). Device creation/updates and inventory/transaction reads authorize the store inside the RPC; operation attribution follows `pos_authorized_actor`. Staff can enter refurbishment costs but cannot read historical or cumulative costs. Admin sessions retain cost-history access. The five-minute publish worker calls `net.http_post`; `used_device_sale_return.sql` verifies sale, duplicate-sale rejection and full-refund return to inspection without retaining test stock or invoices.

New repair intake now saves the repair ticket and the customer's first signature in one database transaction. A rejected signature, invalid customer, expired employee session, or wrong store rolls back the whole operation and the POS shows the exact rejection instead of creating a local-only card. Intake photos are compressed in the browser and uploaded separately after that transaction, with the existing ticket-photo retry queue. Special repairs still allow an intentional `$0` price. Deploy `20260912013126_atomic_repair_ticket_signature.sql` and the updated `pos-repair-cards` Edge Function before publishing `pos.html`. Validation: `node tests/repair-ticket-creation.cjs`, `node --experimental-strip-types tests/repair-card-edge.mjs`, and the rollback-only `tests/repair-ticket-atomic-create.sql`.

An open repair card's detail view has a `Mainboard repair` switch for inspections that turn into a board repair after diagnosis. It only turns the red `Mainboard` tag on the Repair Board card (POS and admin) on or off; device, price, jobs, invoice and the signed repair card are unchanged, and the change is logged once in the card's activity. It runs through `set_pos_repair_ticket_mainboard` (`action: "mainboard"` on `pos-repair-tickets`). Deploy `20260930140000_add_mainboard_repair_toggle.sql` and the updated `pos-repair-tickets` Edge Function before publishing `pos.html`. Validation: `node tests/repair-mainboard-toggle.cjs`, `node --experimental-strip-types tests/repair-mainboard-edge.mjs`, and the rollback-only `tests/repair-mainboard-toggle.sql`.

The POS Repair Table has a `New card` button in each active column for memo cards (orders, warranty notes and customer follow-up). Title, notes and contact fields are optional. Memo cards use the existing comments, images, ordering, extra repairs and audit trail; they can finish without an invoice when no repair work or balance remains. Regular repair intake validation is unchanged. Deploy `20260910130233_add_repair_memo_cards.sql` and the updated `pos-repair-tickets` Edge Function before publishing `pos.html`. Validation: `node tests/repair-memo-cards.cjs`, `node tests/repair-memo-edge.mjs`, and the rollback-only `tests/repair-memo-cards.sql`.

Repair ticket comments and images are shared between the admin Repair Board and POS ticket details. `repair-ticket-updates.js` provides comment entry, local image upload, clipboard screenshot paste, retry-safe saves, and signed image previews. Records are appended independently of the main ticket snapshot so concurrent card edits do not overwrite them. Closed tickets accept follow-up evidence; deleted tickets are read-only. Comments and photos remain internal and do not change invoices or stock.

The initial repair ticket and signed intake card are created atomically. Permanent backend rejections are shown verbatim and are not cached as pending local tickets. Intake photos are limited to 10, compressed before submission, and uploaded as separate repair updates after the ticket/signature transaction; raw image data is never stored in the main repair-ticket JSON. The signature screen also states whether terms acknowledgement, a typed customer name, or a signature is still missing.

Validation: `node tests/repair-ticket-updates.cjs`, `node tests/repair-updates-portals.cjs`, and `node tests/repair-updates-edge.mjs`. Browser tests use Playwright with installed Chrome and mocked APIs. `tests/repair-ticket-updates.sql` verifies staff/admin access, attribution, idempotency, photo linkage, and deleted-card protection inside a rolled-back transaction.

Front-end staff pages:
- `index.html` - staff email login; successful login opens POS
- `pos.html` - Today Progress, store POS, Repair Board, Used Devices, and Invoice History
- `quote.html` - repair quote lookup
- `repair_workflow.html` - intake / workflow page
- `daily-report.html` - receive stock transfers + weekly LCD count
- North Lakes now enters the same `daily-report.html` flow as other stores, using the existing staff login with no additional NL password. Drafts and submissions use the ordinary daily-report APIs.
- `nl-report.html` - retained legacy North Lakes outsourced product sales entry and history; no longer the default daily-report route. Its functions, data and password-protected legacy access are preserved. Admin can review the original reports and settlements through **NL Report Archive** (`nl-report-admin.html`).
- `staff-documents.html` - staff document templates and report examples
- `problem-solving.html` - internal guide library
- `backup_price_lookup.html` - backup quote page

Admin pages:
- `admin.html` - admin portal entry page; admin login required here first. Opens on the four-store sales overview (Park Ridge, Fairfield, North Lakes, Toowong) served by `get_admin_sales_overview`. Sales Performance and Four Store Sales use actual payment/refund business dates in Brisbane: earlier invoices' balance payments count on collection day, deposits on deposit day, and cash refunds reduce that day's takings. Store Credit issuance/redemption is disclosed separately and is excluded from new cash. Repairs, MIS/used devices, products and Other sum exactly to net takings. Both reports and admin transaction details share `pos_takings_line_movements`, with per-payment cent allocation. Deploy `20261001160821_align_sales_reports_to_payment_dates.sql`; verify using `supabase/tests/sales_payment_date_alignment.sql` (all fixtures and test sessions roll back). The separate Sales by Item report remains labelled accrual basis/ex GST. GST is derived at the Australian 1/11 rate because no per-line tax column is stored, so it is indicative rather than a BAS figure.
- Expanding a repair transaction in the admin sales drilldown loads its linked repair card on demand. It shows the device, current card status, reported issue and additional job completion separately from the items charged on the invoice; payment alone does not mark a repair complete. Verify with `node tests/admin-sales-drilldown.cjs`.
- **Monthly Store Targets** (bottom of Sales Overview) holds one sales target per store per month (`pos_store_sales_targets`), edited through `get_admin_store_sales_targets` / `set_admin_store_sales_target` on the admin session; an empty or $0 amount removes it. The POS Today card shows that target against the store's month-to-date sales (same payments-less-refunds ledger as This Month on the overview), plus the signed-in staff member's points for the month: Google reviews and device + accessory bundles across every store, matching Staff Management's points report. `get_pos_today_progress` and `record_pos_google_review` return these as `store_month_sales` and `staff_month_points`; the old daily points score is no longer displayed. Migration `20261003143750_add_store_monthly_sales_targets.sql`; validation `node tests/store-monthly-targets.cjs` and the rollback-only `supabase/tests/store_monthly_sales_targets.sql`.
- The admin Repair Board drags cards the same way the POS board does, between columns and up and down inside a column, for the store selected in its picker. It runs on the admin session through `move_admin_repair_ticket`, which is gated on `is_valid_admin_session` and only ever writes status, its timestamps, and board position. A failed move puts the board back rather than leaving the screen disagreeing with the database.
- `price-admin.html` - price admin
- `daily-report-admin.html` - report review page
- `monthly-fixed-costs-admin.html` - monthly fixed-cost view for TW, FF, NL, and PR; computes wages from store hours at $30/hour and shows rent, electricity, and internet costs. NL October 2026 uses its invoice; PR rent is estimated from the recurring items on its November invoice until an October invoice is supplied. The page includes a labelled October 2026 four-store estimated-profit snapshot; it does not combine RepairDesk and POS sales or automatically calculate profit for later months.
- `nl-report-admin.html` - North Lakes product cost, payable, temporary save, and upload admin
- `lcd-inventory-admin.html` - LCD inventory admin
- `schedule-admin.html` - **Staff Schedule**: roster by store, fortnight hours against the 76-hour target, timesheet corrections, CSV export, fortnight lock, store computers and rules. The admin page uses `admin_attendance`. Staff use `pos_attendance` at the till or `my_attendance` on their phone. Staff PINs are managed by staff themselves, not here.
  - A store records work times only when it has a row in `attendance_stores` (Booval first). To add a store: `insert into attendance_stores (store_id, enabled_on) select id, date 'YYYY-MM-DD' from store_locations where store_code = '...'`. After each day, published shifts at stores without PIN attendance appear as estimates in the timesheet and CSV. Drafts only contribute to planning. Daily leave offsets projected hours once across all stores.
  - In an enabled store the first PIN of the day starts work; `Log out` offers Midbreak, Finish work or Switch user; Midbreak locks the screen until the PIN is entered. The clock button in the rail lets colleagues start, break or finish without changing the current user, and shows staff their own hours. Close shift fills the time-sheet from recorded times.
  - `attendance_record_payload` is the only place that turns punches into minutes. Lateness up to 5 minutes is ignored, then rounded up to 15-minute steps; it is recorded, never deducted from paid minutes. Early starts count from the rostered start until approved. Every punch and correction is kept in `attendance_audit`.
  - New shifts default to `attendance_store_hours`, copied from each store's Google listing (not synced; edit in Settings > Opening hours).
  - Publishing, or changing a published upcoming shift, marks the person in `attendance_roster_notices`. Publishing calls `attendance-roster-email` for staff on the new shifts only. The separate retry button covers pending changes across all stores. The email function in the staff project sends through `staff-roster-email-relay` (website project, shared `STAFF_RESET_RELAY_SECRET`). Unsent people stay listed on the roster with an Email button. Staff read their roster on `my-roster.html` or from the POS clock button, which keeps a red dot until the affected fortnights have been opened.
  - Copy skips staff on leave, closed days, inactive staff, dates outside employment and conflicting shifts. Opening-hour coverage includes drafts and cannot predict the timing of breaks. Check partial leave and break cover manually.
  - Locking freezes targets and lateness rules. Existing locks use the settings at migration time. Edit conflicts require a refresh before retrying.
  - All stores shows coverage across locations. Suggested shifts cover future gaps one person at a time. They stay in draft until published by store. Check break cover and multi-person staffing manually. Settings controls short travel, rest, consecutive days, daily hours and late clock-in alerts. The alerts refresh while the page is open at stores with PIN attendance.
  - Staff use My roster for availability, full-day leave, cover and exchanges. Viewing a shift there and confirming it are separate. Changes reset confirmation. Managers approve requests in Requests and can email affected staff from Roster. New requests do not send email.
  - Run `node tests/attendance-offline.mjs` with Node 22.18+, PGlite and linkedom for an isolated UI and database check. LINKEDOM can point to the linkedom package directory.
  - Deploy `20261228090000_add_staff_attendance.sql`, then `20261229090000_attendance_hours_and_roster_notices.sql`, then `20261229103000_attendance_roster_review.sql` and `20261229103001_roster_planning.sql`. Deploy the website relay followed by the staff email function before publishing the pages. Validation: `node tests/attendance-rules.mjs` and `node tests/attendance-browser.mjs` (both need `PGLITE` pointing at `@electric-sql/pglite`; the second needs Node 22.18+ or `--experimental-strip-types`).
- `stocktake-admin.html` - temporary per-staff POS stocktake access control

Database / auth:
- `supabase_schema.sql` - source of truth for schema, seed, functions, and RPCs
- `staff-auth.js` - shared front-end auth overlay and session logic
- `supabase-config.js` - Supabase endpoint config

## Authentication Rules

Staff access:
- Staff-facing pages use the individual email/password session flow from `staff-auth.js`.
- Account login rejects a missing password in both the browser and the database RPC. A valid session is persisted locally and revalidated on refresh, so refreshing POS does not trigger another login until the session expires or is revoked.
- The POS rail has an explicit `Log out` command. Logout revokes the server session and clears the local verified-staff and active-shift cache before returning to the login page.
- Every new staff account starts with the temporary password `123456`.
- First login is blocked until the staff member creates a private account password and four-digit POS PIN.
- The four-digit PIN is always required and verified by the database when a staff name is selected in POS, including when the selected name matches the signed-in account. PINs are never stored in browser storage.

Admin access:
- Admin must enter through `admin.html`.
- `admin.html` itself must require admin login.
- After admin login, admin chooses between:
  - price admin
  - daily report admin
  - LCD inventory admin
- Do not expose admin pages as open pages.

Password rules:
- Staff passwords and POS PINs are individual credentials, not one shared front-end password.
- `price-admin.html` does not change staff credentials.
- Do not expose password hashes or PIN hashes in browser-readable tables or API responses.
- `Forgot password?` sends a single-use link to the staff email. The link expires after 30 minutes, does not reveal whether an email exists, and revokes every existing staff session after a successful reset.
- Password-reset RPCs remain `service_role` only. The browser calls `pos-staff-password-reset`; email delivery is handed to the separately secured `staff-reset-email-relay` rather than exposing or duplicating the Resend key.

## POS System

### Park Ridge transfer reserve

- PR dispatches use a separate 999-unit allowance per POS-visible product in `pos_pr_transfer_reserves`, never artificial quantities in `product_store_inventory`. New products default to 999 in the context response and acquire a reserve row on their first dispatch.
- `pos-stock-transfers?mode=context` returns all PR allowances as a JSON map. Transfer screens reload this map on opening; normal POS, stocktake, and public website stock continue reading physical inventory.
- Each new transfer records `source_stock_mode`. PR reserve dispatches decrement the allowance; good receipts increase only the destination's physical stock. Explicit returns and final-receipt auto-returns restore the allowance. Damaged/missing units remain consumed. Old transfers and other source stores retain physical accounting.
- Transfer headers and item/receipt quantities provide the reserve audit trail. Virtual dispatch/return quantities are not inserted into physical `inventory_movements`. Product stock recalculation continues to sum physical store inventory only.
- Product-project migration: `supabase/website-migrations/20260908135603_add_pr_transfer_reserves.sql`. Validation: `supabase/tests/pr_transfer_reserves.sql` (rolls back all fixtures) and `node scripts/test-pos-transfer-reserve.mjs`.
- Transfer receipts and returns accept signed physical stock balances, matching POS sales: an existing deficit must not block incoming stock. Product-project migration `supabase/website-migrations/20261001132758_allow_signed_transfer_inventory_balances.sql` removes only the two nonnegative movement-balance checks; arithmetic, idempotency and physical dispatch availability checks remain. It changes no inventory quantities. Regression: `supabase/tests/stock_transfer_negative_inventory.sql` (all fixtures roll back).
- Verified on 2026-09-08: TW 598 inventory rows / 1,042 units; NL 243 / 332; Fairfield 722 / 1,211. All 1,504 latest counted product/store pairs reconcile with subsequent stock movements. Website and physical inventory totals both equal 2,587. PR reserve provisioning changes none of these quantities.

`pos.html` is the operational POS for Park Ridge, North Lakes, Fairfield, Toowong, and Brassall. Warehouse is not a POS store.

### Current Scope

Warranty claims:
- Historical and future saved invoice items include warranty eligibility, expiry, and claim history automatically through `pos_sales_order_payload`. Explicit warranty fields and item-name promises take precedence; native retail/repair sales use the existing six-month receipt policy when no specific term is recorded. Gift cards, vouchers, deposits, discounts, explicit no-warranty items, and standalone historical Warranty Replacement entries do not receive the default.
- Invoice details show a Claim warranty button per eligible item and dated claim records with the signed-in employee beneath the items. Dates use Brisbane time. Reopening an invoice fetches current claim status.
- `POST pos-sales-orders?mode=warranty-claim` verifies the staff session and invoice store. Claims use server timestamps, persistent request UUIDs across retries in the current page, and order/line locks. One-time replacements are limited by purchased quantity less returned units and claims; expired, future, returned, and credit lines cannot be claimed.
- Claims record warranty usage only; no sale, refund, or inventory adjustment is created. Old unlinked replacement invoices are not assumed to have consumed a specific original item's entitlement.
- Database regression checks: `supabase/tests/pos_warranty_claims.sql` (transactional, all test changes rolled back; uses the historical 3137 invoice fixture).

Completed product-sale flow:
- Live products load through the browser-safe `pos-products` Edge Function.
- Product loading follows the API `has_more` pagination flag, so catalogues larger than 500 rows are loaded completely.
- Product browsing opens on a category grid; staff can enter a category or switch to `All Products` without losing the fixed checkout panel.
- Product cards show one main image, name, sale price, and stock for the selected store.
- After PIN verification, staff may switch between every active store assigned to their account, including after a store shift has started. Switching stores reloads store-scoped products, customers, held carts, repairs, invoices, and the matching shared shift.
- Search supports product name, SKU, and barcode.
- The POS always shows these fixed retail groups, including empty groups: `Phone Cases`, `Tablet Cases`, `Screen Protection`, `Cables & Adapters`, `Charging & Power`, `Audio`, `Mounts & Holders`, `Watch Accessories`, `Computer & Gaming`, `Other Electronics`, and `Uncategorized`.
- Each main group opens a fixed second-level category grid before showing products. Empty second-level groups remain visible.
- `Phone Cases > Apple iPhone`, `Samsung Galaxy`, and `Google Pixel` open a model grid before product cards, using the catalogue fit profile so shared-fit cases remain one product group.
- A selected phone model can be filtered by case style (`MagSafe`, clear/back cover, shockproof, wallet, flip, fashion, or other). Global name, SKU, barcode, and compact model searches such as `15pm` or `S24U` bypass the navigation layers and return products directly.
- Existing API categories are mapped into the hierarchy in the POS display layer. Source product records are not renamed or rewritten, and search still includes the original category and subcategory.
- `Computer & Gaming > Keyboards, Mice & Accessories` contains the 41 reviewed keyboards, mice, keyboard/mouse sets, keycaps, and mouse pads. `Other Computer Accessories` contains the 1 webcam and 8 laptop bags/sleeves.
- Bowen can open `Arrange POS` directly to drag and save the display order of main categories, second-level categories, and products. No second login is required; the control is hidden from all other staff and every save is rechecked by the backend.
- POS display order is shared across stores. Store inventory remains independent and is never changed by arranging the catalogue.
- An authorized stocktake mode allows staff to correct the fixed POS main/subcategory and the selected store's quantity without adding the product to cart.
- Stocktake access is disabled by default and is enabled or disabled per active staff login account from `stocktake-admin.html`; the permission follows the authenticated email/session rather than a name selected in the POS.
- The Edge Function rechecks access on every save. Turning access off blocks further saves even if the POS page is still open.
- Store quantity changes write only to `product_store_inventory` for the currently selected store. The product's online total stock is then recalculated from all store inventory rows.
- Stocktake saves are atomic and append an audit row containing staff, store, product, previous/new category, and previous/new quantity.
- Grouped colour/option products share one POS category, but quantity remains independent for the exact selected SKU and store.
- A local product snapshot is displayed immediately when available, while the protected live API refreshes in the background.
- Product images are loaded progressively, and gallery thumbnails are intentionally omitted to keep the POS fast.
- The entire product card adds the item to the cart.
- Zero-stock products are intentionally allowed to be sold.
- A zero-stock sale is saved normally and decreases only the selected store's inventory into a negative quantity. The negative value is an intentional stocktake discrepancy; it is never silently clamped to zero.
- Grouped products use one POS/website card and one main image. Sellable colours remain separate product rows with their own SKU, barcode, cost, price, and store stock.
- CTFY, EFM, and OtterBox phone cases use one card per device model and brand. Each card previews its available text options; clicking it opens the exact case images, titles, prices, and store stock while retaining every original SKU as an independent sellable child option. CTFY sales print and email as `CTFY` while the exact SKU remains on the invoice line.
- Clicking a multi-colour product group opens a compact colour selector. Watch bands open a size selector even when a style currently has only one available size; branded case collections open an image selector; ordinary one-variant groups and legacy products still add directly.
- An exact SKU or barcode search bypasses grouping and returns the precise sellable variant.

POS product hierarchy:

| Main category | Second-level categories |
| --- | --- |
| Phone Cases | Apple iPhone; Samsung Galaxy; Google Pixel; Other & Universal |
| Tablet Cases | Apple iPad; Samsung Galaxy Tab; Other & Universal |
| Screen Protection | Phone Screen Protection; Tablet Screen Protection; Watch & Lens Protection |
| Cables & Adapters | Charging & Data Cables; Display & Computer Cables; Network Cables; Audio Cables & Adapters; OTG & Card Readers; Car Connectivity |
| Charging & Power | Wall Chargers; Wireless Chargers; Car Chargers; Laptop Chargers; Power Banks |
| Audio | Wired Earphones & Headphones; Wireless Earbuds & Headphones; Headsets; Speakers; Microphones |
| Mounts & Holders | Vehicle Mounts; Phone & Tablet Stands; Laptop Stands; Monitor Mounts; Selfie Sticks & Live Stands; Wallets, Card Holders & Grips |
| Watch Accessories | Watch Bands; Watch Cases |
| Computer & Gaming | PC Components; Keyboards, Mice & Accessories; Other Computer Accessories; Hubs & Docks; Networking; Storage; Consoles & Controllers; Gaming & Simulation |
| Other Electronics | Drones & Accessories; Personal Fans; Lighting & Clocks; Tracker Cases; Other Electronics |
| Uncategorized | Products display immediately without a second-level category |

Phone and tablet case catalogue reconciliation completed on 19 August 2026:
- The complete RepairDesk export was checked only for `5. Phone Cases` and `6. iPad & Tablet Cases`; every other product category was left unchanged.
- The active phone-case catalogue now contains 1,741 sellable variants under 505 product groups. The previous 915 variants were preserved and 826 missing variants were added.
- The 477 branded variants are consolidated into 105 model-and-brand cards: 267 CTFY variants under 25 cards, 71 EFM variants under 23 cards, and 139 OtterBox variants under 57 cards. Cost, sale price, image, barcode, and per-store stock remain independent on every exact SKU.
- All 283 approved tablet-case variants were already present, so no tablet product was changed. Four duplicate source rows and `TM8-TAB-10064` remain excluded.
- The explicitly removed `iPhone 12 Pro Max EFM Phone Case`, `Universal Cartoon Case`, model-ambiguous `iPhone EFM Phone Case`, and three EFM Aspen rows without a reliable cost are permanently excluded from the import catalogue. AirPods/AirTag accessories remain excluded because they are not phone cases.
- Every added product has a RepairDesk image, a unique SKU/barcode/source ID, a positive cost below retail, POS visibility enabled, online visibility disabled, and zero starting stock with no store-inventory rows.
- The repeatable reconciliation is `supabase/website-migrations/20260819125528_reconcile_missing_phone_cases.sql`; the branded collection regroup is `supabase/website-migrations/20260820093000_regroup_branded_phone_cases.sql`; the CTFY display rename is `supabase/website-migrations/20260820101457_rename_casetify_to_ctfy.sql`; the full reviewed payload and exception workbook are under `outputs/phone-case-catalog-reconciliation-20260819/`.

Computer product catalogue import completed on 12 August 2026:
- The reviewed source contained 183 products. The 41 owner-marked red rows were excluded and the 5 exact existing DualSense products were preserved without changes.
- 137 products were imported: 135 approved new rows plus the 2 owner-confirmed MSI A13 products that remain separate from the existing catalogue items.
- No category records were created, renamed, or removed. Products were assigned to the existing database categories and continue to use the POS display hierarchy above.
- Every imported product is active and visible in POS, hidden from the online storefront, starts with zero stock, and has one working main image.
- The three owner-supplied images are stored in the public `product-images` Supabase Storage bucket.
- The repeatable import source is `supabase/website-migrations/20260812011000_import_repairdesk_computer_products.sql`; its generated payload is `outputs/computer-product-catalog-rebuild/TECHM8_Computer_Products_Import.json`.

Audio, holder, stand, and fan catalogue import completed on 12 August 2026:
- The two reviewed RepairDesk exports contain 49 products. Every row was matched to its current RepairDesk POS main image.
- Forty-three products are now managed by this import. Six exact existing products were preserved and only assigned to `Audio > Wireless Earbuds & Headphones`, so all 49 reviewed products are available in POS.
- Headphone adapters use `Cables & Adapters > Audio Cables & Adapters`; wired and wireless headphones use their corresponding `Audio` subcategories. Phone stands, selfie/live stands, laptop stands, and personal fans use their matching fixed POS subcategories.
- New products are active in POS, hidden online, start at zero total stock, and have no store-inventory rows. Each store therefore begins independently at zero until stocktake updates that store.
- The owner-confirmed costs from 13 August 2026 enabled the final seven products and corrected the existing Remax G6 cost. No reviewed product remains blocked by missing cost.
- The review workbook and confirmed overrides are under `outputs/audio-holder-fan-catalog-20260812/`. The repeatable migrations are `supabase/website-migrations/20260812194702_import_repairdesk_audio_holder_fan_products.sql` and `supabase/website-migrations/20260813001836_finalize_audio_holder_fan_costs.sql`.

Watch band catalogue import completed on 13 August 2026:
- The reviewed RepairDesk export contained 66 rows. Five exact duplicate rows were consolidated, leaving 61 sellable size variants under 35 style-and-colour groups.
- POS shows one card per band style and colour. Clicking the card opens the available `38/40mm` and/or `42/44mm` size choices before adding the exact SKU to the cart.
- Every size variant keeps its own SKU, barcode, cost, price, image, and store inventory. All stores start independently at zero stock, while zero stock remains sellable in POS.
- Products are assigned to `Watch Accessories > Watch Bands`, are visible in POS, and remain hidden from the online storefront. The repeatable import is `supabase/website-migrations/20260813121131_import_repairdesk_watch_band_catalog.sql`.

Miscellaneous accessory catalogue import completed on 14 August 2026:
- The catalogue contains 36 products: 34 from `products (28).xlsx`, plus the Blue and Pink Silicone Card Holder variants recovered from the complete `products (21).xlsx` export. All 36 have a working RepairDesk main image, a unique POS SKU, and a unique internal EAN-13 barcode.
- Seventeen colour variants are grouped into four selectable POS cards: MagSafe Silicone Phone Grip, MagSafe Multi-Wallet, MagSafe Card Wallet, and the complete five-colour Adhesive Silicone Card Holder.
- Twenty-one products use `Mounts & Holders > Wallets, Card Holders & Grips`; the remaining classified products use the matching `Other Electronics` subcategories. This import initially assigns nine products to the top-level `Uncategorized` view; later stocktake corrections may add more. The view opens its products directly without showing a second-level category.
- All products are active in POS, hidden from the online storefront, start at zero total stock, and have no store-inventory rows. Each store therefore remains independently at zero until stocktake updates that store.
- The owner-confirmed zero cost and zero retail values are preserved intentionally. The repeatable generator is `scripts/build-product-28-catalog-import.mjs`; the generated payload and review workbook are under `outputs/product-28-catalog-review-20260813/`; the deployed migrations are `supabase/website-migrations/20260813144142_add_missing_silicone_card_holder_colors.sql` and `supabase/website-migrations/20260814004500_import_repairdesk_misc_accessory_catalog.sql`.

- Quantity change, cancel, hold, and resume are available.
- Held carts are stored per store and shared between POS terminals.
- Restoring a held cart is atomic, so another terminal cannot restore the same cart again.

Completed checkout flow:
- Cash, Card, Afterpay, CNYpay, and Bank Transfer are supported as recorded payment methods.
- Split payments are supported. Each confirmed payment reduces the remaining balance.
- `Full Payment` assigns the complete remaining balance to the selected method.
- Checkout is complete only after the order is saved to the POS database.
- The cart is retained when database saving fails, so staff can retry safely.
- Repeating the same order ID is idempotent and does not create another invoice.
- Payment methods are recorded only; there is no EFTPOS or payment-provider integration yet.

Completed second-hand device flow:
- `Used Devices` is a separate POS workspace for both customer buyback and device sale.
- Acquisitions are purchase/intake records and never create negative sales invoices.
- The intake form runs device first: category and the model search, then the resolved brand/model/colour, then storage and battery health, then the IMEI or serial number. Condition, sale price, the IMEI check reference and the inventory status are not asked for at the counter -- none of them can be answered honestly while the seller is waiting. A device is saved unpriced and graded `Good`, or `Faulty` when a check failed, and is graded and priced at the listing step.
- Seller name, address, ID reference, identity confirmation, ownership, declaration, payout method, and staff/store audit are mandatory. Phone and email are optional; the ID sighted is what identifies the seller, and the repeat-seller alert counts visits by ID for everyone and by phone where one was given. How the device was obtained is an optional note; the seller declaration confirms identity was sighted and matches the recorded ID, not an age of 18 or over.
- The seller is recorded as a customer. `create_pos_used_device_acquisition` finds or creates the `pos_customers` row through `pos_link_buyback_customer` -- matched on phone number, then email -- and never renames an existing customer: only contact details the record is missing are filled in. A seller who leaves neither is not linked, rather than creating a duplicate customer on every visit. The customer history panel then shows sales on the left and buybacks on the right.
- Buybacks have their own per-store number, starting at `1`, held in `pos_store_buyback_counters` the same way invoice numbers are. The number is what the seller is quoted; it is shown on the device record and in the customer's buyback list. The buyback list carries no payout amount, because what the shop paid is admin-only.
- A cash payout records nothing further. A bank transfer must say where the money went: a PayID (mobile number or email), or a BSB, account number and account name. The POS and the RPC both refuse a transfer without it.
- Device records use their own acquisition, inventory, and immutable transaction-ledger tables.
- Brand and model are picked from the same `repair_prices` catalogue the quote tool uses, with the shorthand search staff already use elsewhere (`12pm`, `s24u`). Anything missing from that list can still be typed manually. There is no separate variant field.
- Storage is required for every category except `Other`.
- One device identifier is enough: staff choose IMEI or serial number, the same way repair intake does. A supplied IMEI must still be 15 digits, and IMEI or serial remains unique across the device inventory.
- The inspection checklist follows the paper TECHM8 inspection list item for item and switches with the category. Phone and Tablet share one 21-point list: the nineteen checks on the paper sheet plus wireless charging and the camera button. Power and boot, housing, battery and liquid damage are not on that sheet and are no longer asked at intake; battery health has its own field. Laptop, Watch, Game Console, and Other keep their own lists. Checks stored against older records stay visible even when they are not in the current list.
- The checklist itself lives in `pos_used_device_inspection_items`, one row per item per category. The POS renders those rows and the ready-for-sale gate requires all of them, so the screen and the gate cannot drift apart. The built-in lists in `pos.html` remain only as an offline fallback.
- A device that fails the lost-or-stolen check cannot be bought at all. The old rule only kept it off the shelf, by which time the cash had already left the till.
- What a device was like when it was bought is a locked record. The purchase inspection, battery health and condition captured at the counter (`inspection`, `intake_battery_health`, `intake_condition_grade`) are guarded by the `pos_used_devices_lock_intake_record` trigger, so no code path, including the admin portal, can rewrite them. The current condition, battery and colour stay correctable as listing attributes.
- Whether a device can be sold comes from a separate pre-sale test, run once it has been cleaned up or repaired. Runs live in `pos_used_device_sale_tests`, append-only; each is a complete run of today's checklist, and the latest one decides. A battery reading taken during the test becomes the current battery; the purchase-time reading stays. A listed device that fails a retest is taken off sale in the same step. The public listing's "N of N checks passed" reads the pre-sale test, not the purchase inspection.
- The pre-sale test page is one shared module, `used-device-sale-test.js`, mounted in the POS device detail and in the admin portal, reading and writing through `get_pos_used_device_sale_tests` and `record_pos_used_device_sale_test` (staff for their own store, admin for any).
- A passing pre-sale test, IMEI status, activation-lock removal, data erasure, a listing photo and a sale price above zero gate `Ready for sale`.
- A purchase cannot be saved without at least one intake photo, taken while the form is open and claimed by the acquisition in the same transaction that pays the seller. Every purchase starts in `Inspection`; reaching the shelf additionally needs at least one listing photo. Devices bought before this rule carry `evidence_required = false` and are unaffected.
- Evidence and the running memo live in `pos_used_device_update_records`, staged as intake / seller ID / refurbishment / listing, and are read through the `pos_used_device_updates` view of the entries that have not been removed.
- A photo taken by mistake can be removed by staff or the admin from any of the four tabs; staff never see a saved seller ID photo, so only the admin can remove one. Removal takes the photo out of every view and off the website, but the row and the file are kept, marked with who removed it and when, and the device history records it (`photo_removed`). A purchase must keep at least one intake photo and a device on sale at least one listing photo, so the right photo is added first. Removing a listing photo from a device on sale republishes it. Photos on the buy form before the purchase is saved are drafts and are deleted outright, file included. Server side: `remove_pos_used_device_photo`, `remove_pos_used_device_intake_upload`, and the `remove` action of `pos-used-device-updates`. Seller identity images are kept in their own private bucket, are readable only through an admin session, and every read is recorded in `pos_used_device_id_photo_views`.
- What a device cost the business is admin-only. A staff session receives no purchase price, refurbishment total, total cost or payout: they are stripped from `pos_used_device_payload`, the workspace summary, and the transaction register, and the below-cost refusal no longer quotes the figure it is protecting. Staff still enter a purchase price while paying a seller, and still record refurbishment costs for the work they do; they just cannot read the numbers back. The admin portal reads the tables directly and is unaffected.
- Refurbishment is recorded per device in `pos_used_device_costs`. Staff record what was repaired or replaced, with no amount; the admin portal prices each line (`save_admin_used_device_cost`), and staff never see an amount. Every margin figure -- the admin device detail, the admin overview -- uses purchase price plus the priced lines. Pricing a device below what it has cost is still possible but requires a recorded reason, which is what the ledger and the admin alert read. Recording a part here does not move product inventory; product stock lives in the separate website project.
- Status and price changes carry their own `change_note` on the ledger instead of republishing the device memo, and `ready_at` records the first time a device reached the shelf so stock age survives a re-inspection or a refund.
- Every acquisition must use the selected store's open shift. Cash and bank-transfer payouts are included in shift reconciliation as paid-out amounts.
- Ready devices can be added to the normal cart as one unique item. The database locks the record during checkout and blocks duplicate sales.
- Used-device sales use the existing store invoice sequence, split payments, receipt, Invoice History, and refund flow.
- Every store can see every other store's second-hand stock, in `Used Devices` > `All Stores`, including devices still being inspected -- the question "is one anywhere in the group" has to be answerable before a device is tested. The network read is `search_pos_used_device_network`, and it deliberately drops seller identity and purchase cost: seller details are another store's customer's private data, and cost is already admin-only. The default view is stock physically in a store; sold and written-off devices only appear when a status is asked for.
- Devices move between stores on their own transfer, not on a stock transfer. A stock transfer moves counted product lines (model, variant, quantity); a used device is one serialised item with its own history, so it cannot ride on a quantity line. The Stock Transfer page links across to it rather than pretending to handle it.
- Ownership moves on receipt, never on dispatch. Between the two the device is in transit: the sender cannot sell it, publish it or send it again, and the destination does not own it yet. `pos_used_devices.store_id` is still immutable except through this one path -- `guard_pos_used_device_store_change` only allows the change when a transfer to that store was received in the same transaction.
- Each transfer freezes a `device_snapshot` at dispatch, so editing the device afterwards cannot rewrite what the transfer says was handed over. The receiving screen shows the sent condition next to the current one. Both ends write `transfer_out` / `transfer_in` to the same ledger the buyback and the sale use.
- Only the sending store can send or cancel; only the destination can receive. Cancelling requires a reason. A received device lands in `Inspection`, not on the shelf, so the receiving store confirms condition before selling something it has not looked at.
- A fully refunded device returns to `Inspection` before it can be sold again.

Completed invoice flow:
- Retail, repair, special-product, and mixed sales share `pos_sales_orders`.
- Each store has its own invoice sequence starting at `1`.
- Invoice numbers are not shared between stores.
- Invoice History is always restricted to the selected store.
- Search supports invoice number, order reference, customer, phone, repair ticket, product, and SKU.
- Invoice History opens on today by default. Date search also supports a specific day, date range, yesterday, last 7 days, this month, and all dates.
- Refunds are immutable records linked to the original invoice and can be entered per line.
- Original invoice lines are never deleted or overwritten by a refund.

Toowong RepairDesk history completed on 1 September 2026:
- All existing RepairDesk invoices in the `1`-`3848` range are stored as 3,843 Toowong sales orders, 4,913 invoice lines, and 3,841 payment rows.
- RepairDesk has no records for invoice numbers `300`, `314`, `1035`, `2114`, and `3570`; those five gaps remain empty rather than being synthesized.
- Original invoice numbers, Brisbane transaction times, customer contact details, staff names, line descriptions/notes, serial/warranty details, prices, totals, payment methods, deposits, zero-value invoices, and 18 negative refund invoices are preserved.
- Invoice customers with a usable phone number or email are synchronized into the company-wide customer search; walk-in customers are not duplicated.
- Imported history is shift-free and does not change product inventory. The Toowong counter is set to `3848`, so the next live Toowong sale receives invoice `3849`.
- Rebuild deterministic full or incremental import batches with `scripts/build-repairdesk-toowong-invoice-import.py` and its `--min-invoice` / `--max-invoice` options. Generated SQL and customer data must stay in an ignored temporary directory and must not be committed.

Fairfield RepairDesk history completed on 3 September 2026:
- All existing RepairDesk invoices in the `1`-`11877` range are stored as 11,840 Fairfield sales orders, 16,591 invoice lines, and 11,793 payment rows covering 17 December 2022 to 2 September 2026.
- RepairDesk has no records for 37 invoice numbers in that range; those gaps remain empty rather than being synthesized.
- Imported totals are `$909,140.74` invoiced and `$881,805.42` paid, including 100 negative refund invoices, 138 zero-value invoices, and 315 deposit or partially paid invoices.
- The RepairDesk item-wise sales export does not quote its `Category` column, so 138 rows whose category name contains a comma arrive with every later column shifted. The importer rejoins that overflow before matching; the invoice export itself parsed cleanly and remains the financial source of truth.
- 134 lines are multi-job repairs that RepairDesk merges into a single invoice line while the item report splits them per job. Their prices and totals are complete; only the per-job device metadata is unavailable.
- The invoice customer sync matched 2,222 existing customer records and created 23 new ones, so Fairfield contacts did not duplicate the customer master import.
- Imported history is shift-free and does not change product inventory. The Fairfield counter is set to `11877`, so the next live Fairfield sale receives invoice `11878`.
- Verified twice: database aggregates matched the build manifest, and an independent recomputation straight from the RepairDesk export reproduced the same per-invoice fingerprint across all 11,840 invoices.

Park Ridge and North Lakes are not imported yet. Both already hold live POS sales on low invoice numbers (`1`-`7` at Park Ridge, `1` at North Lakes) that collide with their RepairDesk history, so those two stores need an agreed numbering decision before any import.

Completed receipt flow:
- Completing payment opens receipt actions after the database save.
- Available actions are `Print Thermal Receipt` and `Email Thermal Receipt` only.
- Printing or emailing is optional; closing the receipt dialog does not undo the sale.
- Thermal printing uses an 80 mm layout and store-specific business details.
- Receipt email is sent by `send-pos-receipt-email` through Resend.
- Email Reply-To and optional CC use the selected store's email address.
- Email success is recorded against the saved order.

Completed Today Progress / Target flow:
- The staff-facing POS Report page is removed. The existing aggregate report RPC remains available for a future management-only page.
- The page is a compact daily scorecard plus the complete Instant Quote flow; unused sales, repair, glass, refund, and bonus panels are no longer shown.
- Each staff-confirmed Google Review earns 5 points. The event is saved centrally with an idempotency key and can only be recorded during the store's open shift.
- A paid invoice earns device-bundle points only when it contains at least one device and one normal product: each device earns 5 points and each accessory earns 5 points. A device sold alone earns 0; refunds reduce the qualifying net quantities.
- An explicit store/date/staff daily point target takes priority. Otherwise a matching monthly target is converted into an adaptive daily target from the points still required and the calendar days remaining, rounded up to the next 5 points.
- The embedded quote uses a cached first display plus a parallel live refresh of all repair-price pages, includes IMEI, S/N, and Apple A-model lookup tools, and opens the POS `Create Repair Ticket` flow with the selected quote prefilled.
- Ticket creation validates the customer already selected in the top-right shared customer field. The selected record must exist and contain a valid phone number before the original three-question ticket modal opens.
- The page refreshes from Supabase on entry, staff/store change, checkout, manual refresh, and every 30 seconds while visible. A labelled local cache is used only as a temporary offline display.
- End Shift writes a finalized per-staff result snapshot. Closed shifts show the frozen result instead of recalculating historical performance.

Completed multi-terminal state:
- Customer records are company-wide and cached locally only for temporary network failure.
- The top-right customer field remains empty until at least two characters are entered, then searches name, email, and phone with tolerant matching instead of listing the full directory.
- New Customer checks the normalized phone number before saving; an existing match can be selected to fill the complete customer record and continue the current sale or repair flow.
- Held carts are shared within the selected store and cached locally until database sync succeeds.
- One open store shift is shared by all terminals at that store.
- Opening cash entered on one terminal is visible to the others.
- The first staff member using a store each Brisbane business day must explicitly Start Shift and confirm opening cash. Refreshes and device restarts resume that same database shift without asking again.
- Close Shift ends the shared store shift. Any shift left open from a prior business date is automatically system-closed at the previous day boundary, so it can never carry into the next morning.
- All new sales use the shared shift ID, and end-shift reconciliation reloads payment/refund totals from the database before closing.
- Closing a shift is database-authoritative; the local shift is not cleared when database closing fails.

### Repair Board

Repair tickets belong to a store, not to the employee who created them. Every employee viewing the same store sees the same open tickets and has the same Repair Board permissions.

Every repair ticket requires:
- customer name
- customer phone
- store
- device title / model
- issue and quoted price
- current status
- creator/updater audit details

Open Board columns:
- `need_to_order` - Need to order
- `waiting_shipping` - Waiting shipping
- `repairing` - Parts arrived / Repairing
- `waiting_customer_confirmation` - Waiting customer confirmation
- `waiting_pickup` - Waiting pickup
- `over_3_months_uncollected` - Over 3 months uncollected

Repair rules:
- `cancelled` and `returned_unrepaired` are resolutions that remain in Waiting pickup until collected.
- A repair card may contain the original intake repair plus additional approved work, such as Inspection, Battery, and Screen.
- When the original repair is an inspection, an added repair can keep its full quoted price and apply the inspection fee once. The POS card, signed work list, cart, invoice, receipt, and admin card show the gross repair price, inspection credit, and net amount due. A previously invoiced inspection must be paid and its unrefunded amount must cover the credit; otherwise its inspection line must be included in the same checkout. The checkout and refund database guards reject duplicate or unsupported credits. Deploy `20261004095040_add_repair_inspection_credit.sql` before publishing the updated `pos.html` and `admin.html`. The example card `RPR-1790738799161` was corrected separately from a $100 job to a $199 job with a $99 inspection credit after confirming it remained unbilled. Browser verification: `node tests/repair-inspection-credit.cjs`.
- Each repair is a separate invoice line and can be billed only once. Proposed or cancelled work cannot be added to checkout.
- A card can be billed more than once over its life, which is what makes an inspection today and the battery it uncovered next week possible. On one visit that is a mistake: the customer's card is charged twice. Checkout therefore warns, and names the amounts, whenever approved work on the card is being left off the invoice, and the cart reminds staff to add every repair before payment. A follow-up billed after the earlier invoice was already paid is not warned about, because that is the intended case.
- Payment never closes a repair card automatically. After full payment, staff explicitly keep the card in an open status or finish it. A `Finish card` button sits beside the status selector on the card, so a card paid on an earlier day, or one whose post-payment dialog was dismissed, can still be closed. It is disabled until the card actually qualifies, and its tooltip names what is still holding the card open. Closing from there records the resolution as repaired.
- Invoicing a repair does not finish it. A repair billed while still proposed, approved, or in progress keeps its own status, shows it next to `Invoiced`, and offers a Mark complete control. Its name, price, and approval stay locked because the customer has already paid for them, and cancelling invoiced work belongs in the refund flow, so the control only moves the status to completed.
- Finishing is blocked while work is unbilled, unfinished, or any linked invoice has a balance. The finish dialog names what is holding the card open — the repairs that are not billed, the repairs that are not marked complete and their current status, and the amount still owing — because listing all three possible causes left staff guessing which one applied.
- Every invoice linked to a repair card remains available from the card, and comments can continue after an earlier repair has been paid.
- Re-signing freezes the current repair list, prices, notes, approval state, intake checks, and customer signature as a new revision.
- Existing one-line repair cards remain compatible and do not require historical conversion.
- Every card carries an optional board label staff can type themselves, because service quotes share one brand and model and leave a column of identically named cards. The label replaces the heading on the Board and in the card detail, with the device kept underneath, and it is searchable. It is deliberately separate from the device title: the title is written into the repair card the customer signs and is matched against the repair price list to suggest prices for extra jobs, so it stays as recorded. Invoice lines are built from the base job name or the job's own name and are unaffected either way.
- Cards are dragged both between columns and up and down inside a column. A line shows where the card will land, and the order is saved per store and column, so every terminal in that store sees the same board.
- Ordering and the status change stay separate operations. Dropping into another column still goes through the normal status update, which refuses a card with no customer name or phone and writes the activity entry; the reorder only runs once that succeeds, and can never change anything but position.
- A brand new card carries no position yet and arrives at the top of its column, which is where the previous newest-first order put it. The order is applied by `search_pos_repair_tickets` before the POS receives it, so every terminal agrees without relying on client-side sorting.
- Board search supports ticket, customer, phone, device, issue, board label, and IMEI/intake content.
- Finished invoices are searched in Invoice History, not in a separate Finished Board column.

### Data Ownership

Database-backed and shared between terminals:
- live product snapshot returned by `pos-products`
- product groups, colour variants, fit profiles, and directional device compatibility in the website product database
- repair tickets and activity
- invoices / sales orders
- invoice lines and split payments
- refunds and refund lines
- receipt email audit fields
- per-store invoice counters
- formal POS report aggregates and database-backed Today Progress targets/results
- company-wide customer directory shared by all active POS stores; home/source store remains historical metadata
- 11,863 canonical RepairDesk customer masters linked to 12,144 protected source records from Toowong, Park Ridge, Fairfield, North Lakes, and Brassall
- per-store held carts
- per-store opening cash, active shift, and end-shift reconciliation
- second-hand seller acquisitions, unique device inventory, status history, and buy/sell ledger
- per-staff stocktake permission, fixed POS category assignments, store-specific stocktake quantities, and stocktake audit history

Browser-local convenience state:
- selected staff/store and local staff PIN/assignment overrides
- offline cache for customers, held carts, shifts, and recent orders
- cached Today Progress payload used only during temporary network failure

Do not use browser-local values as the source of truth for accounting or management reports. Shared records and financial totals must come from the database APIs.

### Supabase Deployment Map

- Static front end: `pos.html` on the website Git deployment.
- Edge Function project: `fwlronvmgqzkleofriis`.
- Staff/POS database project: `abkjbhmifswfexpjkval`.
- `pos-products` proxies the protected internal product API without exposing its API key.
- `pos-products` also checks stocktake permission and atomically saves approved POS category/store-inventory changes.
- `internal-products` returns optional product-group, colour, fit-profile, compatible-device, and assigned POS-category fields while preserving the legacy product response.
- `pos-repair-tickets`, `pos-sales-orders`, `pos-shared-state`, `pos-used-devices`, and `send-pos-receipt-email` validate `x-staff-session` and call staff/POS database RPCs.
- Full endpoint and migration deployment notes are in `supabase/README.md`.

Required POS migrations, in order:
1. `20260711140805_pos_sales_orders.sql`
2. `20260711144825_pos_invoice_numbers.sql`
3. `20260712122942_unify_pos_invoices_and_repair_workflow.sql`
4. `20260713084027_add_invoice_history_date_filters.sql`
5. `20260714103000_add_pos_reports_and_shared_state.sql`
6. `20260717134620_add_used_device_trading.sql`
7. `20260717141622_fix_used_device_shift_integrity.sql`
8. `20260717150100_index_used_device_sales_links.sql`
9. `20260719010220_add_pos_today_progress.sql`
10. `20260719011727_fix_pos_today_progress_category.sql`
11. `20260719013325_fix_pos_today_progress_repair_attribution.sql`
12. `20260719013856_index_pos_daily_target_results_shift_code.sql`
13. `20260812111500_add_pos_stocktake_permissions.sql`
14. `20260820145225_add_staff_email_first_login_credentials.sql`
15. `20260820151527_disable_legacy_shared_staff_password_rpc.sql`
16. `20260820152151_configure_bowen_staff_login.sql`
17. `20260820153840_require_customer_search_query.sql`
18. `20260821010000_make_pos_customers_global.sql`
19. `20260821093757_simplify_staff_roles_and_bind_stocktake_access.sql`
20. `20260823145405_expire_stale_pos_store_shifts.sql`
21. `20260825095329_fix_google_review_event_code_ambiguity.sql`
22. `20260825163946_clear_test_pos_receipts_and_repair_tickets.sql`
23. `20260825163948_enforce_numeric_repair_prices.sql`
24. `20260825165639_prevent_deleted_test_transactions_from_resync.sql`
25. `20260826020000_add_pos_order_deposits.sql`
26. `20260826030000_repair_ticket_payload_reports_deposit.sql`
27. `20260826134316_allow_multi_device_staff_sessions.sql`
28. `20260826134518_keep_password_change_session_revocation.sql`
29. `20260826135147_scope_pos_invoices_to_current_store.sql`
30. `20260826135945_restrict_scoped_pos_invoice_rpc_roles.sql`
31. `20260831194500_add_repairdesk_historical_sales_import.sql`
32. `20260831194600_extend_repairdesk_toowong_invoice_import.sql`
33. `20260902085959_add_repair_ticket_extra_jobs.sql`
34. `20260902090101_expose_repair_ticket_jobs_in_payload.sql`
35. `20260902090201_add_repair_ticket_job_rpcs.sql`
36. `20260902090400_bill_repair_jobs_as_separate_lines.sql`
37. `20260902142143_finalize_multi_job_repair_workflow.sql`
38. `20260903110750_fix_ambiguous_repair_close_overload.sql`
39. `20260903111713_separate_repair_continue_and_close_status.sql`
40. `20260903221500_add_admin_four_store_sales_overview.sql`
41. `20260907111037_add_admin_repair_follow_up.sql`

The Admin Portal opens on the four-store sales overview. Its management-only RPC reports Park Ridge, Fairfield, North Lakes, and Toowong together; the MIS column is reserved for used-device sales.

The Admin Portal repair view uses the employee Repair Board layout and the same six status columns. A store selector at the top left switches to one store at a time and remembers the last selection without a separate store login. Cards open repair details, customer contact and job notes for ordering and follow-up. The view reuses the Admin session; sensitive intake security fields are excluded.

Product-project stocktake migration:
- `supabase/website-migrations/20260812112500_add_pos_stocktake_updates.sql`

### Current Limitations And Roadmap

Tablet-case catalogue rollout:
- 287 source variants are active in POS under 67 product groups. Online visibility remains off until the matching storefront grouping code is deployed.
- New SKUs use `TM8-TAB-<source item id>` and new internal EAN-13 barcodes use the reserved `2999` prefix; both ranges were checked against the existing catalogue before import.
- Every store and the online store start at zero stock. Zero stock is informational and does not block POS checkout or online ordering.
- All 287 imported variants now have confirmed costs, unique SKUs, unique barcodes, and a usable variant or group image.
- Product and online inventory are intentionally zero and no imported variant is assigned to a store.
- `Hard Case` and `Bubble Hard Case` cost $15; every `Twist Leather Case` costs $5; every `Z-Fold Case` and `Z-Flip Case` costs $4.
- The 16 owner-confirmed exception costs are stored in `outputs/product-catalog-rebuild/TECHM8_Tablet_Case_Cost_Overrides.json` so future rebuilds retain them. No product remains blocked by missing cost.
- Compatibility is directional from a case fit profile to supported device models. Reverse compatibility is never inferred.
- The confirmed legacy profiles include iPad 9.7-inch Gen 5/6 and Air 1/2, iPad Pro 12.9-inch 2018-2022, and iPad Air 4/5 plus iPad Pro 11-inch 2018-2022.
- `TM8-TAB-10064` and its empty Samsung Tab S9 FE product group were removed because no usable product or group image exists.
- Review workbook and draft import files are under `outputs/product-catalog-rebuild/`.
- POS and public storefront code both understand product groups and colour variants. Keep online visibility off until the storefront change has been deployed, then activate approved groups and variants together. Inventory remains zero until manually adjusted per store or online.

Second-hand devices on the public website:
- Used devices are their own catalogue in the website project, not rows in `products`. A product is a repeatable SKU with a quantity per store; a used device is one physical thing whose stock is always one. Tables are `used_device_categories` and `used_device_listings`, with images in the public `used-device-listing-images` bucket.
- Publishing runs through an outbox, because the two Supabase projects cannot share a transaction. The POS queues one intention per device in `pos_used_device_publish_queue`; `pos-used-device-publish` carries it over and only marks it complete once the website confirms. Each intention carries a `source_version`, so a slow retry cannot resurrect a sold device.
- Going ready for sale publishes, a price change republishes, and selling, returning to the seller, disposal or a move back to inspection takes the listing down. In the POS, "Put on Sale & Website" does the whole step for a finished device: with a passing pre-sale test, the lock, data and stolen checks done, a listing photo and a sale price, one press marks it ready for sale and sends it to the website. Until then the panel lists exactly what is still missing, from the same `pos_used_device_listing_blockers` the admin portal uses.
- The public listing text: battery health is shown only from 85% up and reads "Good battery" below that, so the number never leaves the POS; there is no inspection count and no "In stock at" line, because the store is sent on its own and shown as the device location; the title drops the repeated product line ("Apple iPhone 17 Pro", not "Apple iPhone iPhone 17 Pro").
- On the website each published device is also a product in the shop, under Second Hand Devices (Used Phones, Used Tablets, ...), so customers add it to the normal cart and pay online or in store. It is one of a kind: its slug starts with `used-`, and the cart and checkout never take more than one. Its page is `used-device.html?d=<slug>`, reading the live catalogue on every visit. The POS website panel links to it once it is live.
- A website order reserves the device before the customer pays. Checkout asks this project (`used-device-online-orders`, `hold_pos_used_devices_online`); if the device is no longer for sale or another order has it, the website refuses the order. While reserved, the device shows "Reserved online" in the POS, the Sell button is off, the counter sale is refused, and its price and status cannot change. A checkout reservation lapses after 45 minutes; one to pay in store lasts until the website order is paid or cancelled, and staff take that payment in the website admin, not at the till.
- The website is the record of how the order went. Every five minutes while anything is reserved, `used-device-online-sync` asks it (`apply_pos_used_device_online_sync`): a paid order becomes a sale here, on the device's history with the website order code and amount, and the listing comes down; an abandoned or cancelled order puts the device back on sale. The admin portal shows the website order on the sold device instead of an invoice number.
- A reserved device's **Restore for sale** button in the POS and admin Used Devices detail cancels its single-item, unpaid pickup order on the website, then releases the POS hold. It refuses paid, processing, fulfilled, and multi-item orders. Deploy `website-migrations/20261012155248_cancel_unpaid_used_device_reservation.sql` to the website project, then `used-device-listings` there, then `pos-used-devices` to the staff project, before publishing `pos.html` and `admin.html`. Checks: `node tests/used-device-buyback.cjs`, `node tests/admin-used-device-stock.cjs`, `node --experimental-strip-types tests/used-device-online-restore-edge.cjs`, and rollback-only `supabase/tests/website_used_device_restore.sql`.
- The listing text is generated from the inspection record by `pos_used_device_listing_payload`, which reads no IMEI, serial number, seller detail, purchase price or internal memo. The website additionally refuses any listing whose public text contains fifteen consecutive digits.
- Condition sentences and the closing paragraph are rows in `pos_used_device_listing_copy` and can be edited without a migration.
- The storefront contract is documented in `USED_DEVICE_WEBSITE_API.md`. The public site reads `get_used_device_listings` and `get_used_device_listing` with the publishable key; it never talks to the staff project.

Admin oversight of the buyback business:
- `admin.html` > `Used Devices` opens on two lists, For Sale and Sold, each showing the store the device is in, with a store filter and search. Returned or written-off devices sit behind a third tab that only appears when there are any.
- A device opens on four pages: Price and listing (set the price and "Confirm and put it online", with a live margin against purchase plus refurbishment), Pre-sale test, At purchase (the locked record, the seller and the payout destination), and History and photos. The confirm button stays disabled, with the reasons listed, until nothing stands between the device and the website; `pos_used_device_listing_blockers` is the single definition of those reasons.
- Confirming calls `set_admin_used_device_listing`, which records the price and approval on the ledger under the admin's name; the existing website trigger queues the publish and the page pushes it straight away through `pos-used-device-publish`, falling back to the five-minute drain if that push fails.
- Payouts and stock per store, the exception list, POS-against-daily-report reconciliation and the second-hand dealer register with its CSV export are under Compliance and audit on the same page.
- The exception list covers repeat sellers, a seller name matching active staff, blocked devices still in stock, purchase prices well above the model average, sales below cost, same-day flips, missing intake evidence, stale IMEI checks and aged stock.
- The register carries seller identity and is admin-session only. It is never exposed to a staff session.

Second-hand device follow-ups:
- add a printable or signed acquisition agreement generated from the saved purchase record, reusing the repair-card signature tables
- integrate an approved IMEI/blacklist provider instead of storing only the manual AMTA result reference
- deduct refurbishment parts from product inventory. Costs are recorded against the device today, but product stock lives in the website project, so the deduction is a cross-project change; `pos_used_device_costs.repair_ticket_code` is the link to follow when it is built
- schedule `pos-used-device-publish` and `purge_pos_used_device_intake_uploads` so a failed publish retries and abandoned intake photos are cleaned up without anyone watching
- confirm the Queensland second-hand dealer holding-period requirement and, if there is one, gate `ready_for_sale` on days since purchase. Nothing enforces a holding period today
- the browser image pipeline in `used-device-evidence.js` duplicates the one in `repair-ticket-updates.js`. Worth factoring out once a third caller needs it

Optional later integrations:
- payment terminal integrations

## Homepage Rules

`index.html` is the internal staff homepage.

Important behavior:
- Customer-facing warning belongs on the password/login overlay, not the post-login homepage body.
- Post-login homepage should focus on staff workflows only.
- Keep official website link available from the login overlay.
- The login screen is two panels: the sign-in form on the left, a points panel on the right.
- The points panel states the three earning rules as fixed copy. It must stay static. The page is publicly reachable at oztechm8.com.au before anyone signs in, so it must never show live scores, targets, staff names or store figures.
- If the point rules in `Points Rules` change, update that copy in `index.html` by hand; nothing syncs it.
- Below 1000px the panel stacks under the form instead of being hidden, so the rules stay visible on a phone.

## Backup Quote Page Rules

`backup_price_lookup.html` must remain independent.

Allowed dependency:
- It may share the same staff password/login system.

Not allowed:
- It must not depend on Supabase for price lookup data.
- It must not be affected by ongoing changes to main quote logic.

Data source:
- Backup quote page reads local `data.json`
- Apple model lookup reads local `apple_a_model_map.json`

## Receive Stock Rules

`daily-report.html` is the Receive Stock page. It combines:
- receiving pending warehouse transfers
- weekly screen and battery count entry

The end-of-day report itself is completed in Close shift (`pos-close.html`).

- Inside POS the store always follows the till; there is no store picker. The name defaults to the staff member on the till and can be changed to any name the signed-in account may use.
- Pending transfers for the store are listed straight away and refresh every minute while the page is visible.
- Stock is only added after staff attach a photo and confirm receipt.
- `?tracker_store=` opens the count directly and is used by the weekly Tracker notification.

Staff currently seeded in `staff_directory`:
- Andy
- Anna
- Bonnie
- Bowen
- Fiona
- Jinny
- Joanna Chen

RepairDesk staff details synchronized into `staff_directory` include email, RepairDesk user ID, role, and default store. POS authorization deliberately has only two roles: `techm8contact@gmail.com` (Bowen) is `admin`, and every other account is forced to `staff`. Henry Ang, JANAPHY, and Steven T remain available in historical records but are inactive and are not shown in new staff selectors.

## Daily Report Admin Rules

`daily-report-admin.html` is for review, not staff entry.

North Lakes uses a dedicated outsourced sales flow. Selecting North Lakes and a staff member on
`daily-report.html`, then pressing `Start NL Report`, requires the NL password and opens `nl-report.html`.
The default NL password is `4509`; administrators can change it from `nl-report-admin.html`.

NL sales rules:
- NL sale prices are entered and stored including GST.
- Admin costs are entered excluding GST.
- The system adds 10% GST to the admin cost and uses the GST-inclusive result for the NL payable total.
- Historical lines retain their saved cost and sale price values.
- NL can save a daily draft and submit it; submitted sales lines are read-only.
- Admin has two cost actions: `Save Temporarily` keeps entered ex-GST costs editable, while `Upload`
  requires every product cost and publishes the final GST-inclusive payable amount.
- Temporarily saved costs stay private to admin; NL sees payable costs only after `Upload`.

Display rules:
- Hide empty sections.
- Do not show filler messages like `No faulty / broken LCD rows` when the section has no content.
- Compress empty output so each report card stays short.

## LCD Inventory Rules

Live inventory source of truth:
- `lcd_inventory_items.current_qty`

Ways live LCD inventory changes:
- Admin edits inventory rows directly in `lcd-inventory-admin.html`
- Approved LCD usage from daily reports deducts live stock
- Approved weekly LCD count overwrites live stock with counted quantity

Important:
- When weekly LCD count is approved, the new count replaces old live quantity directly.
- Do not protect old values.
- Do not keep stale-page anti-overwrite logic for weekly count.

## Weekly LCD Count Rules

Purpose:
- Weekly count limits submission frequency
- It does not preserve historical live quantities

Cycle rule:
- Weekly LCD count can be submitted once per store per cycle
- Cycle reset time is Saturday `00:00` Brisbane time

Manual reset rule:
- Admin can reset a store's current weekly LCD count task before scheduled reset
- This allows staff to submit a new count immediately for that store

Approval rule:
- Weekly count submission does not change live qty until admin approval
- On approval, counted quantity overwrites live inventory quantity
- Rejection does not change live qty

Status display rule:
- Store sections in LCD admin should show current weekly count status
- Reset button must remain visible alongside status

## LCD Inventory Admin Rules

`lcd-inventory-admin.html` must support:
- add
- edit
- delete
- duplicate
- single-row save
- save all modified rows

Save-all rule:
- `Save All LCD Rows` should only submit rows actually changed
- Do not re-upload every visible row if unchanged

Store section rule:
- Store sections are collapsed by default
- Open only when needed

Visual stock rule:
- `Current Qty` cell color is the full cell background, not just border
- `0` -> soft red
- `1` -> soft yellow
- `2 and above` -> soft green

## LCD Category Rules

Categories are manually controlled in admin. Do not rely on automatic grouping as the final authority.

Allowed categories:
- `iPhone`
- `Samsung`
- `Google Pixel`
- `iPad`
- `Oppo`
- `Other Models`

Important grouping rule:
- `Samsung Galaxy S` and `Note` belong to the same `Samsung` category
- Do not split them into separate visible category groups

Seed / migration rule:
- If category is already manually set correctly, do not overwrite it during later cleanup logic

## Problem Solving Library Rules

`problem-solving.html` is the internal guide library.

Document templates and completed report examples belong in `staff-documents.html`, not `problem-solving.html`.

Guide-card image rules:
- Card images should use the intended local asset
- Do not leave blank placeholders when a specific image has been chosen

Panic log guide rules:
- `guide-iphone-panic-logs.html` uses left-side model navigation and right-side model content
- Images must be attached to the correct model only
- Do not put all panic images into one shared section
- If the linked source page has no usable image, leave that model without images
- Do not substitute another model's image just to fill the space

Current specific panic-log image intent:
- `iPhone 15 / 15 Plus` only uses images from the iPhone 15 page
- `iPhone 15 Pro / Pro Max` only uses images from the iPhone 15 Pro / Pro Max page
- `iPhone 14 Pro / Pro Max` only uses images from the iPhone 14 Pro / Pro Max page

Laptop battery guide rules:
- Use local images, not hotlinked remote images
- Instructions must say to open the report in a web browser
- Do not assume double-click always opens in browser

KMS guide rules:
- KMS guide has its own cover image and tool interface reference
- Keep the local hosted batch download link available

## Quote / Intake Rules

Quote page behavior:
- IMEI lookup and Apple A-model search are staff tools
- S/N lookup button may open an external Samsung lookup page if needed

Workflow behavior:
- Staff can continue from quote into intake/workflow
- Quoted price should remain editable inside workflow

## General Change Rules

When editing this project later:
- Preserve business logic already agreed in this README unless explicitly changed
- Prefer updating `supabase_schema.sql` when a rule affects schema, seed, or RPC logic
- Prefer local hosted assets over unstable external dependencies when possible
- For guide images, use the correct source image for the correct model/page; do not mix them

Buyback inspection uses direct Pass / Fail / N/A choices like the repair intake template. Background inventory refreshes preserve the open buyback form. Deploy `20260913104624_simplify_buyback_intake.sql` with the updated POS and evidence script; verification covers one-photo acquisition and photo linkage.

The reworked intake form ships as `20260918120000_rework_buyback_intake_form.sql` with the updated `pos.html` and the `pos-shared-state` edge function (it gains the `customer-buybacks` read). The migration rewrites the phone and tablet checklist, numbers existing purchases per store, links past sellers to customers by phone number, and relaxes the sale-price rule so a device can be bought before it is priced. Verification is `node tests/used-device-buyback.cjs`.

The admin device lists ship as `20260918140000_add_admin_used_device_stock.sql` (with its follow-up `20260918141500_fix_used_device_listing_blockers_append.sql`), and the locked purchase record with the pre-sale test as `20260920090000_lock_intake_and_add_pre_sale_test.sql`, together with `used-device-sale-test.js` and `.css`, `admin.html` and `pos.html`. Verification: `node tests/admin-used-device-stock.cjs` (desktop, both iPad orientations and a phone), `node tests/used-device-buyback.cjs`, and the rollback-only `supabase/tests/used_device_sale_test.sql`. One-press publishing, the listing text and admin-only repair pricing ship as `20260921140000_publish_from_pos_and_admin_refurb_amounts.sql`; its rollback-only check is `supabase/tests/used_device_publish_flow.sql`. Selling used devices through the website shop ships as `20260921170000_reserve_used_devices_for_website_orders.sql` here and `website-migrations/20260921170000_sell_used_devices_in_the_shop.sql` in the website project, with the new `used-device-online-orders` function, the redeployed `pos-used-device-publish` and `used-device-listings`, and the website's `create-checkout-session` and `submit-order`; the rollback-only checks are `supabase/tests/used_device_online_orders.sql` and `supabase/tests/website_used_device_shop_orders.sql`. Photo removal ships as `20260921100000_allow_removing_used_device_photos.sql` with the redeployed `pos-used-device-updates` function and `used-device-evidence.js`/`.css`; its rollback-only check is `supabase/tests/used_device_photo_removal.sql`.

Used-device Transfers now includes a device/store picker. Receipt requires at least one photo from the destination store and atomically moves the device, claims its evidence, and records the receiving staff member. The prior sale status is restored on receipt; retrying confirmation does not duplicate the ledger. Admin Used Devices → device → History shows transfer routes and receipt photos. Deploy `20260921151427_complete_used_device_transfers.sql`, `pos.html`, `admin.html`, and `used-device-evidence.js` together. Checks: `node tests/used-device-transfers.cjs`, `node tests/admin-used-device-stock.cjs`, `node tests/used-device-buyback.cjs`, and rollback-only `supabase/tests/used_device_transfers.sql`.

Admin Used Devices detail has a Delete device action. `delete_admin_used_device` requires an admin session and exact device-code confirmation; it permanently removes the device and dependent operational records, including its signed document record. Existing sales invoice lines keep their descriptions and amounts with the device FK detached. Active website orders block deletion, and a live listing must finish withdrawal first. The admin UI handles withdrawal before deletion. Deploy `20260922114239_add_admin_used_device_delete.sql` and `admin.html`; verify with `supabase/tests/admin_used_device_delete.sql` and `node tests/admin-used-device-stock.cjs`.
