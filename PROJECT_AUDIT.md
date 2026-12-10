# Project Audit

Audit date: 2026-12-10
Scope: complete first-party source/configuration under the repository root, excluding `node_modules` and generated `dist` dependencies. Source files were not modified.

## Severity Classification

- **P0 - Critical:** immediate security/reliability threat requiring intervention before normal use.
- **P1 - High:** major correctness, security, privacy, or usability defect.
- **P2 - Medium:** maintainability, robustness, accessibility, or verification gap.
- **P3 - Low:** cleanup and documentation improvement.

## 1. Project Overview

UI Bridge is a local developer-tool monorepo that connects a rendered React element in Chrome to source code on disk and to AI coding-agent workflows. It has three cooperating workspaces:

1. `demo-app`: a React 18/Vite testbed containing representative dashboard UI and intentional styling defects.
2. `chrome-extension`: a Manifest V3 Chrome extension that reads React Fiber/data attributes, displays an inspect overlay, captures computed styles, and manages a popup state machine.
3. `bridge-server`: a Node 22/Express/WebSocket server that resolves source locations, extracts source context, generates prompts, stages tasks, exposes MCP tools, and compares before/after visual state.

There is no conventional production database or remote backend. State is held in process memory and Chrome local storage.

## 2. Technology Stack

| Area | Technology |
|---|---|
| Package management | npm workspaces, root `package-lock.json` |
| Frontend/demo | React 18.3.1, React DOM, Vite 6.1, TypeScript 5.7 |
| Chrome extension | React 18, Manifest V3, Vite, Chrome APIs, TypeScript |
| Local server | Node.js ES modules, Express 4.21, `ws`, TypeScript 5.7 |
| AI integration | OpenAI Chat Completions REST API when `OPENAI_API_KEY` is configured; deterministic heuristic fallback |
| Agent integration | `@modelcontextprotocol/sdk` over stdio |
| Build/test tooling | TypeScript compiler, Vite, `tsx` |

### 2.1 Scripts and entry points

- Root: `package.json`
  - `dev:demo` -> `demo-app/src/main.tsx`
  - `dev:bridge` -> `bridge-server/src/index.ts`
  - `dev:extension` -> Vite watch build
  - `build` -> bridge, extension, demo builds
  - `mcp` -> `bridge-server/dist/mcp-server.js`
  - `test` -> bridge workspace unit test
- Demo: `demo-app/src/main.tsx` calls `ReactDOM.createRoot` and renders `demo-app/src/App.tsx`.
- Extension:
  - popup: `chrome-extension/src/panel/main.tsx` -> `App.tsx`
  - background: `chrome-extension/src/background.ts`
  - in-page overlay: `chrome-extension/src/content/inspector.ts`
  - React Fiber main world hook: `chrome-extension/src/content/fiber-hook.ts`
  - `chrome-extension/vite.config.ts` defines extension build entries.
- Server:
  - HTTP/WS process: `bridge-server/src/index.ts`
  - standalone MCP process: `bridge-server/src/mcp-server.ts`

### 2.2 Configuration

- `bridge-server/.env.example` defines `PORT`, `WS_PORT`, `PROJECT_ROOT`, `DEMO_APP_PATH`, `OPENAI_API_KEY`, and `OPENAI_MODEL`.
- `bridge-server/src/config.ts` uses environment values and computes the project root relative to the compiled module.
- The browser target is fixed to `http://localhost:5173` in the README, demo script, and extension flow.
- The bridge is fixed to `localhost:49152` in the extension and server.
- No `.gitignore`, CI workflow, lint configuration, formatter configuration, Docker configuration, or database migration configuration was found.

## 3. Repository Architecture

### 3.1 Demo application

`demo-app/src/App.tsx` is a single-page dashboard with inline-styled:

- Header and profile dropdown
- Hero CTA
- Telemetry stats grid
- Pricing cards
- Doctor cards

`demo-app/src/components/Header.tsx` owns the header and `UserDropdown`.
`demo-app/src/components/CtaButton.tsx`, `PricingCard.tsx`, `StatsGrid.tsx`, `DoctorCard.tsx`, and `UserDropdown.tsx` are feature components.

Routing: none. `react-router` is not used. Navigation is hash-link navigation inside one page. The app has no route-level state or loading/error boundaries.

State: React component-local `useState` only:

- `UserDropdown` tracks open/closed state.
- `DoctorCard` tracks booked/unbooked state.

The demo uses mostly inline styles plus global CSS variables/classes in `demo-app/src/index.css`.

### 3.2 Chrome extension

The extension uses three execution contexts:

1. `inspector.ts` runs in an isolated content-script context, captures DOM/computed styles, sends runtime messages, and listens for reinspection requests.
2. `fiber-hook.ts` runs in the page main world because React private Fiber properties live outside isolated-world JavaScript objects.
3. `background.ts` runs as the service worker and is the central extension state coordinator.

The popup `App.tsx` is a large orchestration component. It maintains connection, selection, prompt, analysis, staging, and verification state and exchanges messages with the background worker.

Session state is mirrored in:

- background memory (`activeSession`)
- Chrome `chrome.storage.local`
- the popup React state
- the bridge server memory

This four-layer mirror is not transactionally synchronized.

### 3.3 Bridge server

`bridge-server/src/index.ts` creates an Express app and attaches a shared HTTP and WebSocket server.

Major responsibilities:

- `api-routes.ts`: REST endpoints for health, inspect, analysis, snapshots, verification, and staged tasks.
- `ws-server.ts`: WebSocket protocol and in-process latest element/prompt/task state.
- `source-mapper.ts`: resolves Vite/Fiber/file data attributes to absolute paths.
- `source-analyzer.ts`: reads source and creates an annotated line window.
- `ai-engine.ts`: heuristic or OpenAI prompt generation.
- `snapshot-diff.ts`: simple in-memory snapshots and style diffing.
- `verification.ts`: before/after layout/style/source/viewport comparison.
- `mcp-server.ts`: MCP tools and prompts for coding agents.

No database, ORM, migration, or persistent repository is present. Server state is reset on process restart.

### 3.4 End-to-end execution flow

1. The extension's Fiber hook and inspector content script are injected into `localhost` pages.
2. The demo app's custom Babel plugin adds `data-ui-source` and `data-ui-component` attributes to JSX elements.
3. The inspector captures computed styles/layout and queries Fiber metadata.
4. `inspector.ts` sends `ELEMENT_CAPTURED` to `background.ts`.
5. The background updates session state and sends `ELEMENT_SELECTED` over WebSocket.
6. Analysis sends `ANALYSIS_REQUEST`; `ai-engine.ts` resolves source context and returns an eight-section prompt.
7. The popup can stage the prompt through `/api/stage-task`.
8. The standalone or embedded MCP server exposes the active element, source context, prompt, verification report, and staged task.
9. Verification asks the content script to re-locate and re-inspect an element, then compares it against a baseline.

## 4. Major Modules and Responsibilities

| Module | Responsibility |
|---|---|
| `demo-app/src/App.tsx` | Demo page composition |
| `demo-app/vite.config.ts` | Vite React plugin and Babel source-attribute instrumentation |
| `chrome-extension/src/background.ts` | Tab/session coordination, WebSocket/HTTP bridge, runtime messages |
| `chrome-extension/src/content/inspector.ts` | DOM capture, overlay, and reinspection |
| `chrome-extension/src/content/fiber-hook.ts` | React Fiber metadata extraction |
| `chrome-extension/src/panel/App.tsx` | Popup UI and feature orchestration |
| `chrome-extension/src/session-state.ts` | Session invalidation and stale-result synchronization |
| `bridge-server/src/api-routes.ts` | REST API |
| `bridge-server/src/ws-server.ts` | WebSocket state and relay |
| `bridge-server/src/source-mapper.ts` | Source path resolution |
| `bridge-server/src/source-analyzer.ts` | Source excerpt extraction |
| `bridge-server/src/ai-engine.ts` | Heuristic/OpenAI prompt and diagnosis generation |
| `bridge-server/src/verification.ts` | Deterministic before/after report |
| `bridge-server/src/mcp-server.ts` | MCP tools/prompts |

## 5. Existing Functionality

- Chrome inspect mode with hover highlight and persistent selected frame.
- Computed CSS, box model, DOM hierarchy, layout, viewport, page, and source metadata capture.
- React Fiber and custom Vite source-attribute source mapping.
- Source excerpt extraction with target line annotation.
- Offline heuristic analysis and OpenAI analysis fallback.
- Structured 7-part diagnosis and 8-section coding prompt.
- MCP tools for selected element, source, styles, component context, page context, issues, viewport, verification, and staged task.
- Session invalidation on navigation/reload/tab close.
- Stale element/prompt/page-session checks.
- Before/after verification of dimensions, padding, margin, position, typography, colors, borders, source, and viewport width.
- Snapshot APIs and WebSocket snapshot messages.
- Unit tests for source mapping, source context, prompts, snapshot diff, verification, session lifecycle, and staged tasks.

## 6. Technical Problems

### P0 findings

None identified in the audited first-party code at the current scope.

### P1 findings

1. **Unauthenticated local network API has no authorization boundary.**
   - Affected: `bridge-server/src/index.ts`, `bridge-server/src/api-routes.ts`, `bridge-server/src/ws-server.ts`, `chrome-extension/manifest.json`.
   - Evidence: `app.use(cors({ origin: '*' }))`; Express listens without a loopback-only host; REST and WebSocket mutate and expose element/source/task state; no API key, authentication, or client allowlist exists.
   - Impact: other LAN processes/sites with network reachability can consume source excerpts, prompt state, verification state, or call state-changing endpoints. The wildcard CORS policy is especially broad for browser clients.

2. **OpenAI mode sends source context and UI/page metadata to a third-party service.**
   - Affected: `bridge-server/src/ai-engine.ts`, `bridge-server/.env.example`.
   - Evidence: `generateWithOpenAI` posts element details, page route, source filename/line, and relevant source code to `https://api.openai.com/v1/chat/completions`.
   - Impact: confidential source or project details can leave the local system whenever `OPENAI_API_KEY` is configured. No consent, redaction, retention, or data-classification boundary exists.

3. **Server-side storage is process-global and not isolated by tab/page/session.**
   - Affected: `bridge-server/src/ws-server.ts`, `bridge-server/src/verification.ts`, `bridge-server/src/snapshot-diff.ts`.
   - Evidence: latest element, latest prompt, staged task, baseline, latest report, and snapshot map are singleton in-memory fields. `/api/latest-context`, staged-task, and verification APIs have no tab/session namespace.
   - Impact: concurrent tabs, users, or MCP clients can observe or overwrite one another's state.

### P2 findings

1. **The package test setup and scratch test setup are ambiguous.**
   - Affected: `package.json`, `bridge-server/package.json`, `bridge-server/test/index.test.ts`, `scratch_test_mcp.ts`.
   - Evidence: root `test` runs `bridge-server/test/index.test.ts`, while root `test:mcp` runs `scratch_test_mcp.ts`. The scratch test imports built `dist` modules, so it depends on a prior bridge build and is not included in the normal test script.

2. **The unit test run passed, but test/build coverage is not CI-enforced.**
   - Affected: repository root and workspace `package.json` files.
   - Evidence: `npm test` passed. No CI workflow or lint/typecheck script is present; the full build was not established in an automated pipeline.

3. **Duplicate and legacy payload formats weaken type safety.**
   - Affected: `bridge-server/src/api-routes.ts`, `bridge-server/src/ai-engine.ts`, `bridge-server/src/verification.ts`, `bridge-server/src/source-mapper.ts`.
   - Evidence: each contains compatibility branches for `reactMetadata`, `computedStyles`, `dimensions`, `rect`, and `tagNames`, with multiple `any` casts and fallback formats.
   - Impact: invalid or partially missing payloads can silently use fallback behavior and obscure contract drift.

4. **Prompt synchronization is duplicated across server and extension with drift risk.**
   - Affected: `bridge-server/src/api-routes.ts`, `chrome-extension/src/session-state.ts`.
   - Evidence: both implement `isAnalysisSynchronizedWithElement` separately with similar component/file checks, but not a shared package/module contract.

5. **Verification baseline behavior is inconsistent across entry points.**
   - Affected: `bridge-server/src/ws-server.ts`, `bridge-server/src/api-routes.ts`, `chrome-extension/src/background.ts`.
   - Evidence: WebSocket element selection automatically establishes a baseline only if none exists; analysis also locks a baseline; REST verification can accept an alternative `beforeElement`; popup/extension state stores its own baseline representation.
   - Impact: a user may compare against an old or unintended element depending on which entry point was used last.

6. **Verification's responsive check is incomplete.**
   - Affected: `bridge-server/src/verification.ts`.
   - Evidence: `elementFitsHeight` is calculated with `viewportHeight * 3`, but the report's `responsivePreserved` only reflects width (`elementFitsWidth`). Vertical overflow is not meaningfully reported.

7. **Page reload handling conflicts with the active-session requirement.**
   - Affected: `chrome-extension/src/background.ts`.
   - Evidence: `chrome.tabs.onUpdated` invalidates sessions only if `activeSession.tabId` is absent or matches `tabId`, while content-script `PAGE_LOADED` always calls `handlePageReloadOrNavigate` and no server session invalidation is broadcast.
   - Impact: stale server element/prompt state can remain even though the extension reports an empty session.

8. **Source mapping fallback may report false high confidence.**
   - Affected: `bridge-server/src/source-mapper.ts`, `chrome-extension/src/content/fiber-hook.ts`.
   - Evidence: source mapping accepts custom `data-ui-source` values, then infers component names from filenames and may search broad project roots.
   - Impact: stale or duplicated filenames can resolve a wrong file; exact confidence semantics depend on disk exists, not uniqueness.

9. **No build/typecheck/lint baseline was audited through CI.**
   - Affected: root `package.json`, all workspace configs.
   - Evidence: scripts exist, but no CI workflow or lint script was found.

10. **The MCP server has silent standalone fallback behavior.**
    - Affected: `bridge-server/src/mcp-server.ts`.
    - Evidence: HTTP failures for session and staged-task retrieval are caught and collapsed into `no_selection` or `no_staged_task`-style responses.
    - Impact: server offline and no data are distinct states but are not always communicated explicitly enough for operators.

### P3 findings

1. **Generated `dist` output and dependencies are committed in the workspace.**
   - Affected: `bridge-server/dist`, `chrome-extension/dist`, `demo-app/dist`, `node_modules`.
   - Evidence: repository contains generated bundles/declarations and installed dependencies.
   - Impact: larger repository, stale build artifacts, and noisy audits. Node modules should normally be excluded.

2. **Documentation contains absolute machine-specific paths and stale demo bug descriptions.**
   - Affected: `README.md`, demo components.
   - Evidence: README includes `C:\\Users\\Admin\\Desktop\\project new\\...`; `CtaButton.tsx` is already visually dark indigo despite comments claiming the white/light-gray bug, and it adds line 12 data metadata rather than the current source line.

3. **Root `README.md` omits package test behavior and has no security model.**
   - Affected: `README.md`.

## 7. UI/UX Problems

### P1 findings

1. **Popup lacks accessible interaction semantics and status announcements.**
   - Affected: `chrome-extension/src/panel/App.tsx`, `chrome-extension/src/panel/panel.css`.
   - Evidence: buttons and textarea do not include explicit labels or accessible descriptions; loading, errors, and copied/status updates are not marked with `aria-live`; status uses only color plus text in some places.
   - Impact: keyboard/screen-reader users receive incomplete state feedback.

2. **Overlay click interception can trap or prevent normal page interaction.**
   - Affected: `chrome-extension/src/content/inspector.ts`, `chrome-extension/src/content/overlay.css`.
   - Evidence: inspect mode installs a capture-phase click handler and calls `preventDefault`, `stopPropagation`, and `stopImmediatePropagation`.
   - Impact: while inspect mode is active, even elements outside intended inspection behavior cannot execute. Escape exits, but no visible global cancel UI in every page state.

### P2 findings

1. **The demo intentionally contains defects and its documentation is partially inconsistent.**
   - Affected: `demo-app/src/components/CtaButton.tsx`, `PricingCard.tsx`, `StatsGrid.tsx`, `UserDropdown.tsx`, `App.tsx`.
   - Evidence: CTA currently uses dark indigo and white text, matching acceptable contrast, despite comments and README text saying it has low contrast. Pricing, dropdown, and stats defects remain explicit.

2. **Popup is fixed 400px wide and has no responsive adaptation.**
   - Affected: `chrome-extension/src/panel/panel.css`.
   - Evidence: `body` is fixed at `width: 400px`; popup content is intended for Chrome. It can become cramped at zoom/text scaling and is not responsive outside the fixed extension surface.

3. **Demo navigation links include destinations with no matching targets.**
   - Affected: `demo-app/src/components/Header.tsx`, `demo-app/src/App.tsx`.
   - Evidence: Overview, Analytics, and Docs link to `#overview`, `#analytics`, and `#docs`, while only `#pricing` and `#doctors` are present.

4. **Demo layout is not explicitly mobile-tested.**
   - Affected: `demo-app/src/index.css`, `demo-app/src/components/Header.tsx`, `demo-app/src/App.tsx`.
   - Evidence: fixed inline header/navigation spacing, 1200px container, and many two- and three-column grids rely only on intrinsic `minmax` behavior. There are no media queries or dedicated mobile layout styles.

5. **Multiple buttons have duplicate "Analyze" actions with no focus indication.**
   - Affected: `chrome-extension/src/panel/App.tsx`, `chrome-extension/src/panel/panel.css`.
   - Evidence: both `Analyze` and `Ask AI` call the same `triggerAnalysis` function; base button CSS does not define `:focus-visible`.

6. **Loading/empty/error states are sparse on the demo app.**
   - Affected: `demo-app/src/App.tsx`.
   - Evidence: all demo data is synchronous and hard-coded. The app has no loading, empty, or error state components because none are applicable to static demo data.

7. **The demo reuses text and visual hierarchy inconsistently in inline styles.**
   - Affected: `demo-app/src/App.tsx`, all component files.
   - Evidence: typography, borders, and spacing are repeated inline rather than centralized in CSS/classes.

### P3 findings

1. **The inspector tooltip builds HTML by interpolation.**
   - Affected: `chrome-extension/src/content/inspector.ts:128`.
   - Evidence: `tooltip.innerHTML` receives `target.tagName`, id, and classes. Tag names are fixed, but id/class values come from page DOM and are not HTML-escaped.

2. **Some interactive demo elements have no implementation.**
   - Affected: `demo-app/src/App.tsx`, `demo-app/src/components/Header.tsx`.
   - Evidence: "Read Specification" and several header links are non-functional placeholders.

## 8. Security and Performance Observations

### Security

- P1: unauthenticated wildcard-CORS HTTP/WS server exposed beyond loopback by default.
- P1: source context and UI data are sent to OpenAI when enabled.
- P1: process-global session data is not tenant/tab isolated.
- P2: no rate limiting, request size validation fields, or origin checks were found; `express.json` allows 10 MB.
- P2: `/api/inspect` validates only that `elementData`/`tagName` exists, and `/api/analyze` has limited payload validation.
- P2: WebSocket message parsing catches JSON errors but has no schema validation or message-size/auth limits.
- P2: staged-task and verification endpoints permit stale/inconsistent payloads through in-memory state rather than a cryptographically bound session.
- P2: browser content scripts are host-matched only to localhost/127.0.0.1, but `web_accessible_resources.matches` is `<all_urls>`.
- P3: `tooltip.innerHTML` interpolation can be HTML-injected from inspected page DOM.
- P3: no CSP is defined for the popup/build HTML; the extension relies on Chrome extension defaults and no inline scripts.

### Performance

- P2: pointer-move capture and `getBoundingClientRect`/DOM reads run on every pointer move while inspect mode is active.
- P2: every selection builds all parent hierarchy, attributes, computed styles, layout, and waits up to 300 ms for a main-world Fiber response.
- P2: `ANALYSIS_REQUEST` can synchronously read up to 41 numbered source lines per target and may call the network OpenAI API.
- P2: WebSocket broadcasts full element/prompt objects to every connected client; no payload subscriptions or replay filtering.
- P2: snapshot maps and latest server state are unbounded by retention/TTL; snapshot size and count grow until server restart.
- P2: Chrome local storage state stores full element and report objects, with no cleanup beyond page/navigation handlers.
- P3: the popup renders large prompt/diff blocks and full raw-style data without virtualization; only prompt text has a fixed max-height.
- P3: demo app uses mostly inline styles and no heavy assets currently, so perceived rendering cost is low.

## 9. Data Flow and Persistence

### Browser to server

- Browser capture is a plain JSON `SelectedElement`.
- WebSocket is used for element selection, analysis, inspect mode, snapshots, baseline, and verification.
- HTTP is used for health, inspect, analysis, latest context, snapshot, verification, and staged tasks.
- MCP standalone mode queries `/api/latest-context`, `/api/staged-task`, and `/api/verify/latest`.

### Persistence

- `chrome.storage.local`: `activeSession`, latest element/prompt/report/baseline, connection status.
- Bridge server memory:
  - latest element
  - latest prompt
  - latest staged task
  - verification baseline/report
  - snapshot map
- No database or durable task queue.

## 10. Recommended Improvements

### P1

1. Bind the bridge to loopback and add an origin/token allowlist or an operating-system-level permission handshake.
2. Define a clear privacy mode for OpenAI usage: opt-in per analysis, source-redaction controls, and no source upload when disabled.
3. Namespace server state by page session/tab/element and reject mismatched session IDs on all endpoints.
4. Add aria labels, live regions, focus-visible styles, and keyboard-operable inspect/cancel behavior.

### P2

1. Consolidate a shared typed transport contract for the server and extension.
2. Replace compatibility `any` payload branches with strict Zod/JSON schema validation and versioned message types.
3. Establish one baseline lifecycle: session selection sets baseline explicitly only for verification, analysis never implicitly changes it, and reinspection compares by stable element ID/selector/page session.
4. Expand verification to include height, horizontal/vertical overflow, and cross-viewport constraints.
5. Repair stale-state handling so server state is invalidated on every page reload/navigation, not only extension state.
6. Improve source mapping: prefer exact absolute paths, validate uniqueness, and surface ambiguous/fallback status separately.
7. Add CI: unit tests, TypeScript builds for all workspaces, lint/format checks, and extension/demo build smoke tests.
8. Split `App.tsx` into smaller popup components/hooks for connection, selection, analysis, prompt, and verification.
9. Add responsive and mobile styles to the demo app and popup text-scaling treatment.
10. Make `Analyze` and `Ask AI` separate behaviors or remove the duplicate button.
11. Escape/DOM-text-set tooltip data instead of building HTML.
12. Add empty/loading/error states and explicit disabled/working states to all async workflows.

### P3

1. Remove or ignore `node_modules`, `dist`, and build outputs through `.gitignore` and release processes.
2. Replace machine-specific README paths with workspace-relative commands.
3. Update README bug descriptions to match the actual demo defects.
4. Centralize demo colors, typography, spacing, and component styles in CSS variables/classes.
5. Add repository README architecture diagram source and environment setup without embedding credentials.

## 11. Uncertainties Requiring Further Investigation

- Production/deployment intent: the repository is clearly a local developer tool, but no packaging or distribution design was found.
- Browser support: Chrome/Chromium is assumed; no Firefox or Edge support requirements exist.
- React support: source mapping assumes React Fiber/dev metadata and custom Babel instrumentation; Next.js, production builds, and React 19 behavior need testing.
- OpenAI policy: no cost limits, model allowlist, redaction policy, or user consent UI was found.
- Security trust model: the local server may be intended to be reachable by IDE/MCP agents, but no threat model or loopback/socket policy is documented.
- Test environment: the unit test passed, but browser E2E automation and actual Chrome extension loading were not executed during this audit.
- Path portability: Windows and macOS/Linux absolute path normalization, monorepo root overrides, and deployment from different working directories require further testing.
- Intent of "Antigravity": staged tasks and MCP integration are present, but no external integration implementation or protocol contract is included.
- Demo bug state: README and component comments disagree on the CTA and pricing bug counts; product intent should confirm which values are expected.

## 12. Audit Validation

- Repository inspection: complete first-party source/configuration inventory performed.
- Test command: `npm test`.
- Result: all bridge unit tests passed.
- Source modifications: none performed.
