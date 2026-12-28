# POS Training

Staff open the lightbulb, then **Problem Solving → POS Training**. The training
page loads the catalogue after staff authentication. Publish the HTML, all of
`assets/pos-training/` and the updated `demo.html` together. Serve WebM as
`video/webm` with byte ranges. Static files may be public by URL. Only use
fictional staff, customer, identity, device and payment data.

Practice in DEMO opens `demo.html?practice=1`. This session neither reads nor
writes the existing DEMO snapshot. Refresh resets it. Keep the wrapper in sync
with `scripts/build-demo-sandbox.mjs`.

## Capture

Double-click `Record-POS.command` on a Mac with Node, Playwright and Chrome
installed. The command records missing or revised lessons and retries failures.
Run one or more specific lessons from the project root to replace them.

```sh
node scripts/pos-training/record.cjs sale split
node tests/pos-training.cjs --require-all
node tests/pos-training-ui.cjs
```

Each lesson opens a fresh browser context. The recorder uses the project's
DEMO page, POS test modes and embedded staff tools. Requests are fulfilled
from local files or test fixtures. Only the existing Vue and Element UI static
assets for Receive Stock may be fetched from public CDNs. No production
login or open browser profile is needed. Transactions, card terminals,
outbound messages, printer output and physical evidence are outside the
recording. Some walkthroughs stop at the last confirmation.

Playwright records the browser page during live mouse and keyboard actions.
The orange marker follows pointer events. WebCodecs encodes the captured
frames into VP8. Chrome checks playback and seeking before the catalogue
is updated. Inspect the terminal log and failure screenshots under
`.runtime/recording/` if a workflow changes. Review the footage before release.

## Maintenance

Edit titles in `topics.json` and the corresponding workflows in `sales.cjs`,
`operations.cjs`, `repairs.cjs`, `orders.cjs` or `end-shift.cjs`. Each step
supplies English and Chinese guidance. The player uses the actual capture
timestamps for navigation and captions. Update the one-based replay step
in `assets/pos-training/checks.js` and re-record changed lessons by ID.
Increment the job revision for automatic re-recording.

The media test validates chapter ordering, timestamps, the seek index, and
VP8 frame boundaries. Add `--decode` with `@napi-rs/canvas` installed to
decode every keyframe. The UI test uses `linkedom` and simulated media events.
Manually check fullscreen captions, replay and practice on target store devices.
