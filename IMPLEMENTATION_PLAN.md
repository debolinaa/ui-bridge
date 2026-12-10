# UI Bridge Implementation Plan

Status: planning only

Implementation date: 2026-12-10

This document converts the repository audit and source verification into a small-session roadmap. It does not authorize implementation.

## Source and Review Basis

Verified against:

- `PROJECT_AUDIT.md`
- `package.json` and workspace manifests
- `bridge-server/src/index.ts`
- `bridge-server/src/api-routes.ts`
- `bridge-server/src/ws-server.ts`
- `bridge-server/src/verification.ts`
- `bridge-server/src/snapshot-diff.ts`
- `bridge-server/src/mcp-server.ts`
- `bridge-server/src/ai-engine.ts`
- `chrome-extension/src/background.ts`
- `chrome-extension/src/session-state.ts`
- `chrome-extension/src/panel/App.tsx`
- `chrome-extension/src/content/inspector.ts`
- `chrome-extension/src/content/fiber-hook.ts`
- `chrome-extension/vite.config.ts`
- `demo-app/src/App.tsx`
- `demo-app/src/components/*.tsx`
- `demo-app/vite.config.ts`

Official shadcn/ui documentation reviewed:

- [Vite installation](https://ui.shadcn.com/docs/installation/vite)
- [Theming](https://ui.shadcn.com/docs/theming)
- [components.json](https://ui.shadcn.com/docs/components-json)
- [Monorepo](https://ui.shadcn.com/docs/monorepo)

Official Ollama documentation reviewed:

- [Chat API](https://docs.ollama.com/api/chat)
- [Tool calling](https://docs.ollama.com/capabilities/tool-calling)
- [Local FAQ](https://docs.ollama.com/faq)
- [Qwen Coder model page](https://ollama.com/library/qwen3-coder)

No source code or dependencies should be changed while following this plan.

## Planning Principles

1. Security and reliability come before visual redesign.
2. Preserve existing product behavior and protocol compatibility during migrations.
3. No complete rewrite is justified by the audit.
4. Use incremental sessions with measurable acceptance criteria.
5. Keep the demo app and extension as separate frontend products.
6. Do not install dependencies until the implementation session for an approved dependency-changing task starts.
7. Introduce a shared design-token contract only after both frontend builds can consume it reliably.
8. Keep shadcn/ui components as copied, editable UI primitives rather than as a new runtime framework.

## Architecture Target

```text
Chrome Popup
  | runtime messages
  v
Extension Service Worker
  | authenticated REST / WebSocket
  v
Local Bridge Server
  | session-scoped in-memory state
  +-> Source mapper/analyzer
  +-> Prompt engine
  +-> Verification engine
  +-> MCP stdio server

Content Script/Main World
  | inspected element payload
  +------------------------------> Extension Service Worker

Demo React/Vite App
  | synthetic UI/debugging target
  +------------------------------> Content script
```

The target architecture adds:

- loopback-only HTTP and WebSocket listeners;
- an explicit local client handshake;
- one page-session ID as the server state namespace;
- strict versioned payload schemas;
- separate baseline and latest state per session;
- explicit server/offline/error states in MCP responses;
- privacy-gated external AI calls;
- an extension state reducer or equivalent state machine;
- separate design systems for the demo and extension;
- aligned semantic tokens across both systems.

## 1. Security and Reliability

### Task SR-1: Restrict bridge listeners to loopback

- **Priority:** P1
- **Objective:** Prevent LAN clients from reaching the REST and WebSocket servers.
- **Exact files affected:**
  - `bridge-server/src/index.ts`
  - `bridge-server/src/config.ts`
  - `bridge-server/.env.example`
  - `README.md`
- **Dependencies:** none
- **Implementation steps:**
  1. Add a loopback-only host setting with a safe default such as `127.0.0.1`.
  2. Pass the setting to `server.listen`.
  3. Reject or disable non-loopback configuration for local developer mode.
  4. Document the effective host and why it is restricted.
- **Risks:**
  - Docker or remote development environments may not have loopback reachability.
  - The MCP process and browser must use the same host.
- **Acceptance criteria:**
  - The server binds only to the configured loopback interface.
  - The bridge rejects remote interface access.
  - Extension, MCP standalone mode, and health checks still connect locally.
- **Testing procedure:**
  - Unit test host configuration parsing.
  - Start the server and verify `/health` on loopback.
  - Verify the server is not reachable through a second network interface.

### Task SR-2: Replace wildcard CORS and unauthenticated mutation endpoints

- **Priority:** P1
- **Objective:** Establish a least-privilege browser and WebSocket boundary.
- **Exact files affected:**
  - `bridge-server/src/index.ts`
  - `bridge-server/src/api-routes.ts`
  - `bridge-server/src/ws-server.ts`
  - `bridge-server/src/config.ts`
  - `chrome-extension/src/background.ts`
  - `chrome-extension/manifest.json`
- **Dependencies:** SR-1
- **Implementation steps:**
  1. Replace `cors({ origin: '*' })` with explicit extension-compatible origins or a local handshake.
  2. Introduce a short-lived per-session bridge token or OS-generated shared secret.
  3. Require the token on state-changing REST endpoints and WebSocket connection.
  4. Add origin validation for HTTP and WebSocket upgrade requests.
  5. Restrict MCP access according to the MCP process relationship.
  6. Add rate limiting and small payload limits for untrusted endpoints.
- **Risks:**
  - Chrome extension origins and WebSocket Origin behavior can differ by context.
  - Storing a secret in plain Chrome storage is weaker than an OS/handshake mechanism.
- **Acceptance criteria:**
  - Missing or invalid credentials receive `401` or equivalent rejection.
  - No mutation endpoint accepts arbitrary wildcard-origin browser calls.
  - WebSocket clients without the handshake cannot send protocol messages.
  - Existing extension/MCP workflows succeed with the approved handshake.
- **Testing procedure:**
  - HTTP tests for missing, invalid, and valid credentials.
  - CORS preflight tests.
  - WebSocket connection tests for missing and invalid handshake.
  - Browser smoke test through the extension.

### Task SR-3: Add OpenAI privacy controls

- **Priority:** P1
- **Objective:** Prevent source or page data from leaving the machine accidentally.
- **Exact files affected:**
  - `bridge-server/src/ai-engine.ts`
  - `bridge-server/src/config.ts`
  - `bridge-server/.env.example`
  - `bridge-server/src/api-routes.ts`
  - `chrome-extension/src/panel/App.tsx`
  - `chrome-extension/src/background.ts`
- **Dependencies:** SR-2
- **Implementation steps:**
  1. Make external AI opt-in for each environment/session.
  2. Add a visible privacy status in the extension.
  3. Redact or omit `sourceContext` and absolute paths by default for external calls.
  4. Add an allowlist of fields sent to OpenAI.
  5. Add request cancellation/timeout and no automatic fallback that hides data-transfer behavior.
  6. Log source transmission status without logging source content or secrets.
- **Risks:**
  - Redaction can reduce AI diagnosis quality.
  - API key handling in environment variables must remain secret.
- **Acceptance criteria:**
  - Without explicit opt-in, analysis uses only the heuristic engine.
  - External calls contain only approved fields.
  - Absolute source paths and source excerpts are excluded unless explicitly enabled.
  - Popup clearly reports heuristic versus external AI mode.
- **Testing procedure:**
  - Mock external fetch and assert no call in heuristic mode.
  - Assert opt-in payload shape and exclusions.
  - Test API timeout and fallback behavior.
  - Test that secrets never appear in logs.

### Task SR-4: Add strict transport schemas

- **Priority:** P1
- **Objective:** Replace ambiguous payload compatibility branches with validated contracts.
- **Exact files affected:**
  - Add a server contract module under `bridge-server/src/types/`
  - `bridge-server/src/types/index.ts`
  - `bridge-server/src/api-routes.ts`
  - `bridge-server/src/ws-server.ts`
  - `chrome-extension/src/types.ts`
  - `chrome-extension/src/background.ts`
- **Dependencies:** SR-1
- **Implementation steps:**
  1. Define canonical `SelectedElement`, prompt, snapshot, verification, and staged-task contracts.
  2. Add runtime schema validation for REST and WebSocket inputs.
  3. Version the protocol, for example `protocolVersion: 1`.
  4. Remove legacy field fallbacks only after browser/server compatibility tests.
  5. Preserve one canonical session ID in every payload.
- **Risks:**
  - Existing MCP and extension clients may temporarily use legacy payloads.
  - Schema dependencies can become a package/duplicate type burden.
- **Acceptance criteria:**
  - Invalid JSON payloads receive structured `400`/`422` errors.
  - No first-party transport route relies on unchecked `as any` payload access.
  - TypeScript contracts match runtime validation.
  - Legacy compatibility is either explicit or removed.
- **Testing procedure:**
  - Table tests for valid and invalid payloads.
  - Protocol mismatch tests.
  - Existing MCP and extension integration tests.

### Task SR-5: Add request, WebSocket, and AI timeouts

- **Priority:** P1
- **Objective:** Prevent pending UI states and runaway connections.
- **Exact files affected:**
  - `bridge-server/src/index.ts`
  - `bridge-server/src/ws-server.ts`
  - `bridge-server/src/ai-engine.ts`
  - `chrome-extension/src/background.ts`
  - `chrome-extension/src/panel/App.tsx`
- **Dependencies:** SR-2, SR-4
- **Implementation steps:**
  1. Add bounded OpenAI request timeout.
  2. Add JSON payload size and WebSocket message limits.
  3. Add heartbeat/watchdog and reconnect backoff already sketched in the background worker.
  4. Ensure popup analysis and verification have terminal success/error/cancel states.
- **Risks:**
  - Short AI timeouts may increase fallback frequency.
  - Strict WebSocket size limits can affect future large prompt/source payloads.
- **Acceptance criteria:**
  - Requests cannot remain pending indefinitely.
  - WebSocket reconnect returns to a usable state.
  - Analysis and verification always leave loading state on terminal response.
- **Testing procedure:**
  - Timed-out fetch simulation.
  - Forced WebSocket close/reconnect test.
  - Oversized payload tests.

## 2. State Management and Architecture

### Task SM-1: Introduce session-scoped server state

- **Priority:** P1
- **Objective:** Replace singleton latest state with tab/page/session-isolated state.
- **Exact files affected:**
  - `bridge-server/src/ws-server.ts`
  - `bridge-server/src/verification.ts`
  - `bridge-server/src/snapshot-diff.ts`
  - `bridge-server/src/api-routes.ts`
  - `bridge-server/src/mcp-server.ts`
- **Dependencies:** SR-4
- **Implementation steps:**
  1. Add a `SessionStore` keyed by `pageSessionId`.
  2. Store element, prompt, staged task, baseline, report, and snapshots per session.
  3. Add TTL and explicit session deletion.
  4. Update REST/MCP methods to accept or derive the active session.
  5. Keep no global "latest" fallback except an explicitly selected local MCP session.
- **Risks:**
  - Standalone MCP lacks a direct Chrome service-worker session and needs an explicit session lookup.
  - Removing latest state can break current simple MCP consumers.
- **Acceptance criteria:**
  - Two page-session IDs cannot read or overwrite each other's state.
  - Session deletion removes all associated records.
  - MCP reports the active session or an explicit no-session state.
- **Testing procedure:**
  - Unit tests with two sessions.
  - WebSocket session isolation test.
  - MCP standalone test with REST session IDs.

### Task SM-2: Define one verification baseline lifecycle

- **Priority:** P1
- **Objective:** Make before/after verification deterministic and session-bound.
- **Exact files affected:**
  - `bridge-server/src/verification.ts`
  - `bridge-server/src/ws-server.ts`
  - `bridge-server/src/api-routes.ts`
  - `chrome-extension/src/background.ts`
  - `chrome-extension/src/panel/App.tsx`
- **Dependencies:** SM-1, SR-4
- **Implementation steps:**
  1. Add explicit `setBaseline(sessionId, element)` behavior.
  2. Stop setting a baseline implicitly in element selection and analysis.
  3. Define baseline capture as a separate extension action.
  4. Store baseline with element ID, selector, page session ID, and timestamp.
  5. Reinspect only against the active baseline.
- **Risks:**
  - Existing users expect automatic baseline capture after selection.
  - Element selectors can change after source edits.
- **Acceptance criteria:**
  - Analysis never changes the baseline.
  - Selecting another element does not reuse an old baseline.
  - `/api/verify/compare` rejects mismatched session/before-element IDs.
- **Testing procedure:**
  - Unit tests for explicit baseline lifecycle.
  - Cross-element and cross-page mismatch tests.
  - Browser reinspection test after an intentional style change.

### Task SM-3: Repair reload and navigation invalidation

- **Priority:** P1
- **Objective:** Ensure both extension and server state reset consistently.
- **Exact files affected:**
  - `chrome-extension/src/background.ts`
  - `chrome-extension/src/session-state.ts`
  - `chrome-extension/src/content/inspector.ts`
  - `bridge-server/src/ws-server.ts`
  - `bridge-server/src/api-routes.ts`
- **Dependencies:** SM-1, SM-2
- **Implementation steps:**
  1. Treat `PAGE_LOADED` and `tabs.onUpdated loading` as authoritative invalidation events.
  2. Broadcast a server session invalidation message.
  3. Delete the server session and local stale caches.
  4. Prevent restored `activeSession` storage from being used across a reload.
- **Risks:**
  - `tabs.onUpdated` can fire multiple times during navigation.
  - HMR may trigger page-loaded events even though the page session did not change.
- **Acceptance criteria:**
  - Reload removes selected element, prompt, baseline, and report.
  - Navigation to a different URL cannot reuse state.
  - HMR behavior is explicitly distinguished from full reload.
- **Testing procedure:**
  - Unit session lifecycle tests.
  - Chrome E2E reload/navigation tests.
  - WebSocket server session deletion test.

### Task SM-4: Split popup state into a typed state machine

- **Priority:** P2
- **Objective:** Remove `App.tsx` as a monolithic state implementation.
- **Exact files affected:**
  - `chrome-extension/src/panel/App.tsx`
  - Add `chrome-extension/src/panel/hooks/`
  - Add `chrome-extension/src/panel/components/`
  - `chrome-extension/src/background.ts`
- **Dependencies:** SR-4, SM-3
- **Implementation steps:**
  1. Extract connection, selection, analysis, staging, and verification state machines.
  2. Use a small reducer or purpose-built hooks; do not add Redux by default.
  3. Define terminal states and stale-response guards.
  4. Split visual components into data-only props and orchestration hooks.
- **Risks:**
  - Chrome runtime callback timing can complicate async reducer actions.
  - Too much abstraction may reduce maintainability for a 400px popup.
- **Acceptance criteria:**
  - `App.tsx` is primarily composition.
  - Stale async responses are ignored.
  - One state transition per feature action is testable.
- **Testing procedure:**
  - Reducer/hook unit tests.
  - Popup component tests for loading/error/success states.
  - Runtime message integration tests.

## 3. Frontend Design System

### Task DS-1: Establish the demo app design direction

- **Priority:** P2
- **Objective:** Replace inconsistent inline styling with a maintainable demo app theme.
- **Exact files affected:**
  - `demo-app/src/index.css`
  - `demo-app/src/App.tsx`
  - `demo-app/src/components/*.tsx`
  - `demo-app/src/main.tsx`
- **Dependencies:** none
- **Implementation steps:**
  1. Define neutral zinc/slate semantic colors and accent blue/indigo only where functional.
  2. Preserve the demo dashboard's current information hierarchy.
  3. Convert repeated inline values into CSS variables or Tailwind utilities.
  4. Add 4/8px spacing, 12/16/24px content spacing, and consistent radii.
  5. Add mobile header/navigation behavior and reduced-motion support.
- **Risks:**
  - Redesigning intentional defects can remove test fixtures.
  - Inline styles are useful for isolated intentional-bug testing.
- **Acceptance criteria:**
  - Existing demo structure and bug fixtures remain identifiable.
  - Visual values come from consistent semantic tokens.
  - No unintentional overflow at mobile and desktop widths.
- **Testing procedure:**
  - Responsive browser screenshots.
  - Contrast tests.
  - Existing component build tests.

### Task DS-2: Establish the extension developer-tool design direction

- **Priority:** P2
- **Objective:** Create a dense but readable professional popup design.
- **Exact files affected:**
  - `chrome-extension/src/panel/panel.css`
  - `chrome-extension/src/panel/main.tsx`
  - `chrome-extension/src/panel/App.tsx`
  - New `chrome-extension/src/panel/components/`
- **Dependencies:** none within this design section; DS-3 is applied after DS-1 and DS-2
- **Implementation steps:**
  1. Use neutral backgrounds, restrained borders, and no decorative gradients.
  2. Define compact spacing for the 400px popup.
  3. Reserve clear hierarchy for connection, selection, issue, prompt, and verification.
  4. Use neutral status colors: success green, warning amber, danger red, no neon accent.
  5. Use a monospace font only for source and CSS values.
- **Risks:**
  - Popup height can hide later workflow controls.
  - Text scaling may break fixed 400px assumptions.
- **Acceptance criteria:**
  - The popup remains usable at 400px and at browser text scaling.
  - Status is communicated with text and icon, not color alone.
  - Focus states are obvious.
- **Testing procedure:**
  - Chrome popup screenshot and interaction test.
  - Keyboard-only workflow test.
  - Automated contrast scan.

### Task DS-3: Build shared design-token contract

- **Priority:** P2
- **Objective:** Align visual semantics without coupling component implementations.
- **Exact files affected:**
  - Future shared token file or workspace package
  - `demo-app/src/index.css`
  - `chrome-extension/src/panel/panel.css`
  - `chrome-extension/index.html`
- **Dependencies:** DS-1, DS-2
- **Implementation steps:**
  1. Define semantic token names for background, foreground, border, muted, accent, success, warning, and danger.
  2. Define radius, spacing, type size, icon size, and shadow scales.
  3. Duplicate resolved CSS values in each frontend if a shared package creates build risk.
  4. Document token ownership and dark-theme behavior.
- **Risks:**
  - A package with CSS and Tailwind internals may complicate the extension build.
  - Token synchronization can drift.
- **Acceptance criteria:**
  - Both frontends use the same semantic names and visual intent.
  - Component redesign requires no new unplanned one-off colors.
- **Testing procedure:**
  - Token consistency checklist.
  - Automated contrast checks.
  - Both Vite builds compile.

## 4. shadcn/ui Integration

### Frontend Assessment

#### Demo application

The demo app is Tailwind-compatible at the build level but currently has no Tailwind configuration or shadcn dependencies. It uses React 18, Vite, inline styles, global CSS classes, and a custom Babel plugin that intentionally inspects JSX. Introducing shadcn does not require changing the instrumentation plugin.

Recommendation:

- Add Tailwind CSS and shadcn/ui to the demo app independently.
- Use it for reusable dashboard primitives and non-debug chrome: cards, badge, button, dropdown menu, separator, and table.
- Do not mix shadcn syntax into every inline style immediately.
- Preserve intentional defect props such as `marginTop`, padding glitches, and contrast bugs for test discovery.
- Keep demo components domain-specific instead of creating a full shared component library.

Required setup per official Vite guidance:

- Tailwind CSS and `@tailwindcss/vite`
- Vite alias `@/*` to `demo-app/src/*`
- `demo-app/tsconfig.json` path aliases
- `demo-app/components.json`
- `demo-app/src/index.css` Tailwind import
- Semantic CSS variables for shadcn theming
- `cn` utility (`clsx` plus `tailwind-merge`, if used by the generated shadcn components)
- `lucide-react` only if icons are migrated

#### Chrome extension panel

The extension already uses React/Vite, but it is a 400px popup with a custom multi-entry Vite build and multiple execution contexts. It does not currently use Tailwind or shadcn. The popup is the best shadcn candidate; the content script and overlay should remain plain DOM/CSS to avoid React/runtime bloat.

Recommendation:

- Integrate Tailwind and shadcn/ui in `chrome-extension` independently.
- Use shadcn for popup primitives: button, badge, card, textarea, label, separator, scroll area, table, alert, tooltip, skeleton, and tabs.
- Do not import React shadcn components into `fiber-hook.ts` or `inspector.ts`.
- Keep the overlay CSS isolated and self-contained.
- Avoid a shared UI package for the first implementation phase due to custom extension build entries and popup bundle constraints.

Required setup:

- Tailwind CSS and `@tailwindcss/vite`
- Vite alias `@/*` to `chrome-extension/src/*`
- `chrome-extension/tsconfig.json` path aliases
- `chrome-extension/components.json`
- `chrome-extension/src/panel/panel.css` Tailwind import and semantic variables
- shadcn `cn` utility
- `lucide-react` only for the subset of icons used

Official shadcn monorepo guidance supports a shared `@workspace/ui` package, but this repository does not yet have an existing UI workspace or a package build. Creating one before backend/session reliability would add packaging risk.

### Shared strategy decision

- **Maintain separate component systems initially:** yes.
- **Shared design-token system:** yes, as documentation plus mirrored semantic CSS variables.
- **Shared UI component package:** no in the first phase.
- **Shared utility function:** only a standard `cn` implementation in each app can be used independently; do not install or duplicate more utilities than each app needs.
- **Lucide React:** add to the demo and extension only if icon usage is formalized. Do not add icons solely as a dependency migration.
- **Component aliases:** configure `@/*` in each Vite app. If a package is later introduced, add `@workspace/ui/*` there instead of moving all components at once.

### shadcn Migration Sequencing

1. Scaffold Tailwind and aliases in the extension because popup redesign is the highest UI impact.
2. Initialize shadcn with `components.json` and neutral CSS variables.
3. Add only required primitive components.
4. Replace popup primitives without changing runtime message contracts.
5. Scaffold Tailwind/shadcn in the demo separately.
6. Introduce shared semantic token names after both frontends compile.
7. Revisit a shared package only after components are stable and the custom extension build is proven.

### Recommended shadcn Component Mapping

| Existing surface | shadcn component |
|---|---|
| Popup inspect/analyze/verify/copy buttons | `Button` with variants |
| Connected/disconnected state | `Badge` |
| Selected element summary | `Card` plus `Separator` |
| Source filename and CSS values | monospace text inside `Card`; `Badge` for status only |
| Problem description | `Label` and `Textarea` |
| AI diagnosis sections | `Card`, `Accordion`, or `Tabs` |
| Generated prompt | `ScrollArea` and copy `Button` |
| Verification summary | `Alert`/`Badge` and `Table` |
| Loading | `Skeleton` or `Spinner` if available |
| Session stale/error states | `Alert` |
| Context menu/profile dropdown in demo | `DropdownMenu` |
| Demo pricing/doctor/stats cards | `Card` |
| Demo section navigation | existing semantic nav first; `Tabs` only for actual view switching |
| Element overlay tooltip | plain HTML/CSS overlay, not a shadcn React portal |

## 5. Component Redesign

### Task CR-1: Restructure extension popup sections

- **Priority:** P2
- **Objective:** Improve the workflow while preserving functionality.
- **Exact files affected:**
  - `chrome-extension/src/panel/App.tsx`
  - New `chrome-extension/src/panel/components/ExtensionHeader.tsx`
  - New `chrome-extension/src/panel/components/InspectionActions.tsx`
  - New `chrome-extension/src/panel/components/SelectedElementCard.tsx`
  - New `chrome-extension/src/panel/components/ProblemInput.tsx`
  - New `chrome-extension/src/panel/components/PromptView.tsx`
  - New `chrome-extension/src/panel/components/VerificationView.tsx`
- **Dependencies:** DS-2, DS-3, SM-4
- **Implementation steps:**
  1. Keep the single popup workflow.
  2. Make connection and active page/session explicit.
  3. Split selected element details into compact key/value rows.
  4. Remove duplicate Analyze/Ask AI behavior or explicitly distinguish their future semantics.
  5. Add empty, loading, success, warning, and stale states.
- **Risks:**
  - Fixed popup height can increase with richer cards.
  - Too much information can obscure source/prompt workflow.
- **Acceptance criteria:**
  - Every existing action remains available.
  - Empty, loading, and error states are distinct.
  - No stale prompt or report is visible after element change.
- **Testing procedure:**
  - Component and Chrome popup tests.
  - Screenshot review at normal and 200% zoom.

### Task CR-2: Improve inspection overlay usability

- **Priority:** P2
- **Objective:** Make inspect mode visible, cancellable, and less disruptive.
- **Exact files affected:**
  - `chrome-extension/src/content/inspector.ts`
  - `chrome-extension/src/content/overlay.css`
- **Dependencies:** SR-4
- **Implementation steps:**
  1. Replace `tooltip.innerHTML` with text nodes or safely escaped DOM APIs.
  2. Add a visible cancel affordance or keyboard hint while inspect mode is active.
  3. Use passive or throttled pointer handling.
  4. Provide a clear selected state after click.
- **Risks:**
  - Overlay DOM may conflict with page styles or CSP.
  - Capture listeners can still affect page behavior.
- **Acceptance criteria:**
  - No DOM from the inspected page is interpreted as HTML.
  - Escape cancellation remains reliable.
  - Normal page interaction works after inspect mode exits.
- **Testing procedure:**
  - Host malicious id/class characters as a test fixture.
  - Pointer and keyboard interaction tests.
  - Overlay z-index and viewport test.

### Task CR-3: Redesign demo dashboard in reusable patterns

- **Priority:** P3
- **Objective:** Improve visual consistency without changing core demo defects or product functionality.
- **Exact files affected:**
  - `demo-app/src/App.tsx`
  - `demo-app/src/components/Header.tsx`
  - `demo-app/src/components/CtaButton.tsx`
  - `demo-app/src/components/PricingCard.tsx`
  - `demo-app/src/components/StatsGrid.tsx`
  - `demo-app/src/components/DoctorCard.tsx`
  - `demo-app/src/components/UserDropdown.tsx`
- **Dependencies:** DS-1, DS-3
- **Implementation steps:**
  1. Create a consistent demo `Section`, `Card`, `Metric`, and `Badge` abstraction only if repeated.
  2. Preserve deliberate defects as named test fixtures.
  3. Fix dead navigation targets or label them as intentionally unavailable.
  4. Improve dropdown keyboard behavior and mobile layout.
- **Risks:**
  - Removing bugs can reduce testbed value.
  - Dashboard redesign may obscure source mapping examples.
- **Acceptance criteria:**
  - Intentional defects remain controlled and documented.
  - Navigation targets exist or are removed.
  - Components retain stable IDs/data attributes for inspector tests.
- **Testing procedure:**
  - Responsive visual test.
  - Inspector source-mapping test for every fixture.
  - Keyboard dropdown test.

### Task CR-4: Add supervised agent patch diff review

- **Priority:** P1
- **Objective:** Let users inspect, approve, or reject an exact agent patch inside the existing Chrome popup.
- **Exact files affected:**
  - `chrome-extension/src/panel/App.tsx`
  - New `chrome-extension/src/panel/components/AgentReviewPanel.tsx`
  - New `chrome-extension/src/panel/components/AgentDiffView.tsx`
  - New `chrome-extension/src/panel/components/AgentObservability.tsx`
  - `chrome-extension/src/panel/panel.css`
- **Dependencies:** DS-2, DS-3, SM-4, LA-7, LA-9
- **Responsibility boundary:** CR-4 owns popup components, diff rendering, accessibility, approval/rejection UI behavior, and observable task presentation. Backend report, verification, rollback state, and stale-task enforcement remain owned by LA-9.
- **Implementation steps:**
  1. Add a dedicated agent review surface to the popup while preserving the existing inspect/analyze/verify sections.
  2. Use shadcn/ui primitives such as `Card`, `Badge`, `Table`, `ScrollArea`, `Alert`, `Tabs`, and a copy-safe diff block where appropriate.
  3. Show the patch ID, patch hash, provider/model, affected files, exact additions/removals, original-file hash status, plan, tests, approval state, and validation errors.
  4. Disable approval/apply controls unless the displayed task, page session, patch hash, and file hashes are current.
  5. Bind Approve and Reject actions to the server-side approval record; do not send raw file content or shell commands from the popup.
  6. Display tool history and agent stage as separate read-only observability sections.
- **Risks:**
  - Dense diffs can exceed the fixed popup height.
  - A diff renderer must not interpret patch content as HTML or execute model-provided markup.
- **Acceptance criteria:**
  - Users can review every proposed file and diff before approval.
  - Approve is disabled until patch validation and file freshness succeed.
  - Reject and reload close or invalidate stale approval.
  - The existing popup workflow remains usable alongside agent review.
- **Testing procedure:**
  - Component tests for pending, approved, rejected, stale, valid, and invalid patch states.
  - Chrome popup screenshot test with narrow height and text scaling.
  - HTML/code-injection fixture test for diff content.

## 6. Accessibility and Responsive Behavior

### Task AR-1: Add popup accessibility

- **Priority:** P1
- **Objective:** Make popup controls and status regions usable with keyboard and assistive technology.
- **Exact files affected:**
  - `chrome-extension/src/panel/App.tsx`
  - `chrome-extension/src/panel/panel.css`
  - New/updated popup components
- **Dependencies:** DS-2, CR-1
- **Implementation steps:**
  1. Add accessible names to every icon/control.
  2. Add `aria-live` to connection, loading, copy, staging, and error states.
  3. Add `aria-describedby` to textarea and disabled actions.
  4. Define `:focus-visible` and minimum hit targets.
  5. Use semantic headings and lists.
- **Risks:**
  - Chrome popup accessibility behavior can vary between Chrome versions.
- **Acceptance criteria:**
  - Keyboard-only complete workflow.
  - No WCAG A/AA automated violations for text and controls.
  - Screen reader receives state changes.
- **Testing procedure:**
  - axe or equivalent automated scan.
  - Keyboard-only manual test.
  - Chrome DevTools Accessibility pane review.

### Task AR-2: Add demo app accessibility and responsiveness

- **Priority:** P2
- **Objective:** Make demo fixtures usable on narrow viewports and for keyboard users.
- **Exact files affected:**
  - `demo-app/src/App.tsx`
  - `demo-app/src/index.css`
  - `demo-app/src/components/Header.tsx`
  - `demo-app/src/components/UserDropdown.tsx`
  - `demo-app/src/components/CtaButton.tsx`
  - `demo-app/src/components/PricingCard.tsx`
- **Dependencies:** DS-1
- **Implementation steps:**
  1. Fix heading and navigation semantics.
  2. Add mobile navigation behavior.
  3. Add keyboard dropdown behavior and focus return.
  4. Respect reduced-motion and contrast preferences.
- **Risks:**
  - Mobile redesign can change known layout defects used for testing.
- **Acceptance criteria:**
  - No horizontal overflow at target mobile widths.
  - Dropdown works by keyboard.
  - Buttons have visible focus and adequate contrast.
- **Testing procedure:**
  - Responsive screenshots at 320, 375, 768, and 1440px.
  - Automated accessibility scan.
  - Keyboard test.

### Task AR-3: Improve verification report semantics

- **Priority:** P2
- **Objective:** Make before/after output understandable and auditable.
- **Exact files affected:**
  - `bridge-server/src/verification.ts`
  - `chrome-extension/src/panel/App.tsx`
  - `chrome-extension/src/types.ts`
- **Dependencies:** SM-2, CR-1
- **Implementation steps:**
  1. Include viewport width and height overflow in report meaningfully.
  2. Add requested-property matching rather than treating any style change as requested success.
  3. Separate source remap validity from property success.
  4. Surface report timestamps and baseline IDs.
- **Risks:**
  - "Requested property" cannot be inferred without preserving the problem specification.
- **Acceptance criteria:**
  - Report distinguishes matched requested change, unrelated change, missing change, and remap failure.
  - Horizontal and vertical overflow are not combined ambiguously.
- **Testing procedure:**
  - Verification unit scenarios.
  - UI report test with each status.

## 7. Testing and Verification

### Task TV-1: Consolidate test entry points

- **Priority:** P1
- **Objective:** Make normal tests independent of stale build artifacts.
- **Exact files affected:**
  - `package.json`
  - `bridge-server/package.json`
  - `bridge-server/test/index.test.ts`
  - `scratch_test_mcp.ts`
- **Dependencies:** SR-4
- **Implementation steps:**
  1. Build or import source through a consistent test runner.
  2. Ensure `test:mcp` does not silently depend on a previous build.
  3. Separate unit, integration, and browser test scripts.
  4. Keep test names and reporting stable.
- **Risks:**
  - Moving imports may alter MCP embedded/standalone behavior.
- **Acceptance criteria:**
  - `npm test` passes from a clean source checkout.
  - MCP tests run against the intended source/build.
- **Testing procedure:**
  - Clean install/build/test sequence.
  - Confirm no stale `dist` module affects test results.

### Task TV-2: Add security and session integration tests

- **Priority:** P1
- **Objective:** Cover the highest-risk server behaviors.
- **Exact files affected:**
  - `bridge-server/test/index.test.ts`
  - New `bridge-server/test/`
- **Dependencies:** SR-1 through SR-5, SM-1 through SM-3
- **Implementation steps:**
  1. Test loopback binding.
  2. Test CORS and authentication.
  3. Test two-session isolation.
  4. Test reload/session deletion.
  5. Test stale prompt/element/task rejection.
  6. Test verification mismatched session/baseline rejection.
- **Risks:**
  - OS/network test behavior can vary.
- **Acceptance criteria:**
  - Security and session tests pass on Windows and CI Linux when supported.
- **Testing procedure:**
  - Automated server integration suite.

### Task TV-3: Add Chrome extension browser tests

- **Priority:** P2
- **Objective:** Verify content script, popup, background, and WebSocket behavior.
- **Exact files affected:**
  - `chrome-extension/src/background.ts`
  - `chrome-extension/src/content/inspector.ts`
  - `chrome-extension/src/panel/App.tsx`
- **Dependencies:** SR-2, SM-3, SM-4
- **Implementation steps:**
  1. Add a browser/E2E harness for Chrome extension loading.
  2. Test selection, prompt, copy, staging, reload, and verification.
  3. Test two tabs and stale state behavior.
  4. Capture screenshots at mobile-equivalent demo viewports and 400px popup.
- **Risks:**
  - Chrome extension automation requires a controlled browser profile.
- **Acceptance criteria:**
  - Core workflow passes end to end.
  - Reload/navigation and cross-tab state are covered.
- **Testing procedure:**
  - Playwright or Chrome DevTools protocol test.
  - Manual extension smoke checklist for environments where automation is unavailable.

### Task TV-4: Add CI build and quality gates

- **Priority:** P2
- **Objective:** Detect compile, test, lint, and formatting failures for every workspace.
- **Exact files affected:**
  - Add `.github/workflows/`
  - Root `package.json`
  - Each workspace `package.json`
  - Add `.gitignore`
- **Dependencies:** TV-1
- **Implementation steps:**
  1. Add clean install/build for bridge, extension, and demo.
  2. Add unit and MCP tests.
  3. Add lint/format configuration and scripts.
  4. Ignore `node_modules`, `dist`, and cache directories.
  5. Add typecheck scripts if build scripts do not cover them.
- **Risks:**
  - CI Chrome tests may need OS/browser dependencies.
- **Acceptance criteria:**
  - Every PR is blocked by security-critical test/build failures.
  - Generated artifacts are not committed.
- **Testing procedure:**
  - Run CI commands locally.
  - Verify clean checkout/build/test.

## 8. Recommended Small-Session Sequencing

### First five implementation tasks

1. **SR-1: Restrict listeners to loopback** - fixes the server exposure baseline.
2. **SR-2: Replace wildcard CORS and add local authentication** - closes mutation and WebSocket access.
3. **SR-4: Add strict transport schemas** - defines validated contracts needed by isolated state and agent tasks.
4. **SM-1: Introduce session-scoped server state** - prevents cross-tab data collisions and depends on strict message contracts.
5. **SM-2: Define one verification baseline lifecycle** - removes the strongest stale verification inconsistency.

Recommended order can change only if approval resolves a blocking environment constraint. UI redesign should not begin before the first five tasks are stable.

## 9. Backlog after the First Five Tasks

### Next reliability batch

- SR-3 external AI privacy controls
- SR-5 timeouts and reconnection
- SM-3 reload invalidation
- TV-1 test entry-point consolidation
- TV-2 security/session integration tests

### Next architecture batch

- SM-4 popup state-machine extraction
- Source mapping ambiguity improvements
- Verification height/overflow improvements
- Snapshot retention/session TTL

### Next frontend batch

- DS-2 extension design direction
- shadcn integration in extension
- CR-1 popup section components
- AR-1 popup accessibility
- TV-3 Chrome E2E tests

### Later demo batch

- DS-1 demo design direction
- shadcn integration in demo
- CR-3 demo component cleanup
- AR-2 demo accessibility/responsive behavior

## 10. shadcn/ui Dependency and Package Plan

No implementation dependency changes are approved yet. When approved, separate each frontend's installation:

### Demo app candidate dependencies

- `tailwindcss`
- `@tailwindcss/vite`
- shadcn-generated UI components
- optional `lucide-react`
- optional component dependency packages selected by installed components

### Extension panel candidate dependencies

- `tailwindcss`
- `@tailwindcss/vite`
- shadcn-generated UI components
- optional `lucide-react`
- optional component dependency packages selected by installed components

### Avoid

- A monorepo UI package until component designs stabilize.
- Tailwind in the content script/fiber hook bundle.
- React/Tailwind/shadcn components in the inspector overlay.
- Duplicate design systems for the demo and popup.
- Generic dashboard components that do not correspond to existing UI Bridge workflows.

## 11. Task Dependency Graph

```text
SR-1
  -> SR-2
  -> SR-5
SR-1 -> SR-4 -> SM-1 -> SM-2 -> SM-3
                  |         |
                  |         -> AR-3
                  -> TV-2
SR-4 -> SM-4 -> CR-1 -> AR-1
DS-2 -> shadcn extension setup -> CR-1
DS-1 -> shadcn demo setup -> CR-3
TV-1 -> TV-4
SR-2 + SM-3 + SM-4 -> TV-3
DS-2 + DS-3 + SM-4 + LA-7 + LA-9 -> CR-4
```

## 12. Acceptance Standard for the Roadmap

An implementation task is complete only when:

- the exact behavior in the acceptance criteria is observable;
- no existing core workflow regresses;
- unit/integration/browser tests pass;
- no secret or full source context is transmitted outside an explicit approved mode;
- stale state cannot outlive a reload or session change;
- all first-party build/workspace artifacts compile;
- UI changes preserve keyboard and screen-reader behavior;
- the implementation remains within the scoped files for the task unless a dependency is documented.

## 13. LOCAL AI AGENT INTEGRATION

### 13.1 Architectural Analysis

The existing implementation provides strong reusable primitives, but it does not contain an engineering agent:

| Existing capability | Reuse in the local agent | Not currently present |
|---|---|---|
| `source-mapper.ts` | Resolve inspected component file, absolute path, and line | Patch planning and patch application |
| `source-analyzer.ts` | Read bounded source context around the target | Repository-wide symbol/context retrieval |
| `SelectedElement` and page/viewport types | Seed agent context with element and layout evidence | Agent task state and conversation history |
| `ai-engine.ts` heuristic/OpenAI prompt generation | Refactor provider calls out; preserve analysis output | Provider-neutral chat, tool calling, and structured agent state |
| `verification.ts` | Validate visual result after application | Automated test runner and rollback coordination |
| `mcp-server.ts` | Reuse read-only inspection/tool semantics through an internal adapter | Write tools and approval gates |
| `api-routes.ts` / `ws-server.ts` | Expose agent planning/progress/approval/report APIs | Agent lifecycle and patch lifecycle |
| Chrome popup | Add plan/patch/approval/report UI | Patch diff review UI |

No implementation in the repository executes patches, performs unrestricted shell commands, maintains a coding conversation, or invokes repository tools. These capabilities must remain separate from the current prompt generation engine.

### 13.2 Recommended target architecture

```text
Chrome Extension Popup
  | instruction + selected element
  v
Bridge Server
  +-> Session Manager
  +-> Source Mapper / Source Analyzer
  +-> Repository Context Retriever
  +-> Agent Orchestrator
  |     +-> Model Provider interface
  |     |     +-> Existing OpenAI provider
  |     |     +-> Ollama/Qwen provider
  |     |     +-> Future provider
  |     +-> Allowlisted Agent Tools
  |           +-> inspect repository file
  |           +-> search repository
  |           +-> get source context
  |           +-> generate/validate patch
  |           +-> run approved test script
  |           +-> verify UI
  +-> Patch Review/Approval Store
  +-> Backup/Rollback Store
  +-> Agent Observability Store
  +-> Verification Engine
  +-> Existing MCP Server

Model runtime
  Ollama localhost:11434
  Qwen Coder initial model
```

### 13.3 ai-engine refactor decision

Refactor `bridge-server/src/ai-engine.ts`, but do not turn it into the agent orchestrator.

Recommended split:

1. `ModelProvider` interface:
   - `chat(...)`
   - `chatStructured(...)`
   - optional `chatWithTools(...)`
   - provider capability reporting
   - timeout and cancellation
2. Provider implementations:
   - `HeuristicProvider` or preserve the heuristic service
   - `OpenAIProvider`
   - `OllamaProvider`
   - a future provider shell
3. `PromptAnalysisService`:
   - preserve the existing 7-part diagnosis and 8-section prompt behavior
   - consume a provider selected for the existing Mode B workflow
4. `AgentOrchestrator`:
   - plans, calls tools, creates patches, requests approval, tracks lifecycle, and produces reports
   - does not own HTTP transport or provider SDK details

This preserves `generateCodingPrompt` for existing clients while adding a separate provider-neutral engineering path.

### 13.4 MCP reuse decision

The existing MCP server should remain the external read/context interface. It can be reused by:

- continuing to expose `get_selected_element`, `get_source_location`, `get_computed_styles`, `get_component_context`, `get_page_context`, `get_ui_issues`, `get_viewport_state`, `get_verification_report`, and `get_staged_task`;
- creating an internal `MCPToolAdapter` or shared `ToolRegistry` that calls the same source and verification implementations;
- exposing agent-specific tools through MCP only after their permissions and approval lifecycle are implemented.

Do not make the local agent call the stdio MCP server by spawning it. An internal Tool Registry avoids process/serialization coupling and keeps MCP as a protocol adapter, not the agent kernel.

Agent-specific MCP tools should initially remain read/write-controlled:

- read: selected element, source location/context, repository file allowlist, file search, package scripts;
- proposed: create patch;
- mutating: apply patch, rollback patch, run approved test;

`apply_patch`, test execution, and verification should require explicit approval. Read tools can operate without approval once path/session authorization is present.

### 13.5 Context retrieval strategy

The model must not receive the entire repository.

Recommended retrieval order:

1. Use the inspected element and source mapping to identify the target file and line.
2. Retrieve a bounded window of source around the target line.
3. Retrieve imports and declarations referenced by the target component.
4. Retrieve direct parent/child component files from the existing component hierarchy only when needed.
5. Retrieve the package scripts and relevant workspace configuration.
6. Use a repository-aware search tool for symbols, JSX, CSS classes, or imports.
7. Include only relevant verification facts and the exact user instruction.
8. Summarize or discard prior conversation entries before a context limit is reached.

Context limits should be enforced by:

- maximum source window;
- maximum files;
- maximum lines per file;
- maximum message history;
- stable file excerpts with filename and line numbers;
- hash or revision identity for every supplied file.

A repository index or embeddings database is not required for the first implementation. It may be added later only if bounded symbol search proves insufficient.

### 13.6 State and conversation management

Use session-scoped agent state keyed by `pageSessionId` and `agentTaskId`.

Store:

- selected element;
- page/session identity;
- user instruction;
- plan;
- tool calls and bounded tool outputs;
- provider/model identity;
- proposed patch set;
- patch content hash;
- original file snapshots;
- approval status;
- test result;
- verification result;
- rollback status.

Conversation history should be:

- in memory for an active task;
- bounded in tool/provider prompt size;
- summarized after a configured turn threshold;
- not persisted to Chrome storage unless explicitly designed;
- cleared on page reload/navigation;
- never logged with source content or secrets.

### 13.7 Patch validation and application

The patch pipeline should be staged:

1. Model emits a structured patch plan and unified diff rather than raw shell text.
2. Server parses the diff and validates JSON/schema.
3. Server restricts every target to the configured workspace allowlist.
4. Server rejects absolute paths, `..`, symlinks, generated directories, secrets, environment files, and unrelated files.
5. Server verifies file identity against the revision used during context retrieval.
6. Server parses supported source files and checks package/build syntax where practical.
7. Server creates an original-content backup in memory and/or a temporary session artifact.
8. User reviews diff, affected files, and expected tests.
9. User explicitly approves by task and patch hash.
10. Server writes only approved files atomically.
11. Server retains an in-session rollback transaction.

Source writes must never occur directly from model text. Application code should be responsible for parsing, validating, and writing approved patches.

### 13.8 Failure and fallback behavior

Provider fallback rules:

- Ollama unavailable: report unavailable locally; do not silently switch to OpenAI.
- OpenAI is not an automatic fallback for an Ollama agent task.
- Preserve the existing Mode B heuristic/OpenAI behavior independently of the local agent.
- Cloud fallback, if introduced in a later approved task, must be an explicit provider selection and must disclose source-context transfer.
- Invalid structured response: retry once with schema correction; never execute partial tool calls or partial patches.
- Tool failure: stop or retry that specific tool once; do not expand permissions.
- Patch validation failure: show structured errors and keep task in reviewable state.
- Test failure: keep patch unapplied or applied depending on lifecycle mode; rollback must remain available.
- Verification failure: report unverified and do not claim success.
- Page reload: invalidate agent task and all approval tokens.
- Patch superseded by a file edit: reject stale patch application.

### 13.9 Verification integration

Reuse `verification.ts` after each approved patch:

1. Record the existing element state as baseline before application.
2. Apply the approved patch transaction.
3. Wait for Vite HMR or explicit browser reload.
4. Reinspect with the existing reinspection flow.
5. Call the existing verification engine with the session baseline.
6. Report source validity, style differences, responsive behavior, and test outcome.
7. Preserve rollback controls until verification finishes.

Do not let a model infer visual success from text alone. Success requires measurement plus test/build evidence.

### 13.10 Ollama and Qwen hardware requirements

Official Ollama documentation reviewed:

- Ollama defaults to a 4096-token context window and can override it with `OLLAMA_CONTEXT_LENGTH`.
- Ollama binds to `127.0.0.1:11434` by default.
- Ollama local usage does not send prompts back to Ollama.com; cloud features are separate.
- Qwen Coder `30b` is listed with a 19 GB size and 256K context.
- Qwen Coder `480b` is listed as 290 GB and requiring a minimum of 250 GB memory or unified memory for local use.

Initial planning recommendation:

- Initial model: Qwen Coder 30B/one available quantized Ollama variant, not 480B.
- `qwen3-coder:30b` or a smaller hardware-compatible coding model for constrained machines.
- Minimum practical planning target: 32 GB system RAM and a GPU with enough VRAM for the selected quantization, with 16-24 GB VRAM as an initial benchmark baseline.
- 480B: GPU or unified memory with at least 250 GB, suitable for a high-end workstation only.
- CPU-only: supported for experimentation, but not recommended for iterative agent use.
- 8K-32K context is the first benchmark range; 256K should not be enabled blindly because memory and latency grow.

Actual requirements must be measured after a model quantization is approved. Document model tag, quantization, context size, VRAM, unified/system RAM, CPU, provider version, and first-token/total-latency metrics.

### 13.11 AGENT OBSERVABILITY REQUIREMENT

Every agent task must expose a structured, bounded observability record:

- Current agent stage and previous/current transition timestamp.
- Provider and model identity.
- Page session ID and agent task ID.
- Tool invocation history with tool name, start/end time, arguments summary, and bounded output summary.
- Tool success/failure and structured error codes.
- Files inspected by repository tools.
- Files proposed for modification.
- Patch ID and patch hash.
- Patch validation status and validation findings.
- File original hashes and resulting file hashes after application.
- Approval status, approver action, approval hash, and approval timestamp.
- Approved test script ID, fixed executable/arguments, exit status, duration, and bounded output.
- Verification baseline/report status.
- Rollback availability and rollback result.

The observability record must never contain environment variables, secret values, raw environment key names from secrets, unrestricted shell command text, or unbounded source excerpts. Tool arguments and source paths must be redacted if they resolve to protected files.

LA-9 owns creation and delivery of this structured record. CR-4 owns popup presentation and accessibility. MCP or logs may expose only a redacted session/task summary.

### 13.12 Local agent enablement gate

The local agent must remain feature-disabled until all of the following prerequisites pass:

- bridge server loopback binding and local authentication;
- page/tab/session isolation;
- reload and navigation state invalidation, including server-session deletion (`SM-3`);
- strict REST/WebSocket schema validation;
- explicit verification baseline lifecycle;
- external-provider privacy controls and an explicit no-cloud-fallback policy for Ollama agent tasks;
- agent workspace-root authorization;
- symlink/traversal/secret-file rejection;
- patch hash and file hash approval binding;
- stale patch and stale file rejection;
- race-resistant patch path/file identity validation;
- fixed approved test runner with OS-level sandboxing where feasible, or explicit trusted-code disclosure when isolation is unavailable;
- typed popup state isolation (`SM-4`) for agent and existing workflow state;
- popup diff review and observability.

Enablement should be a server-side feature flag plus an explicit extension UI state. MCP or popup requests must receive a clear `agent_disabled` state before the prerequisites are satisfied. No provider or model should be downloaded or started merely by code activation.

### 13.13 Independent implementation tasks

#### Task LA-1: Introduce provider-neutral model contracts

- **Priority:** P1
- **Objective:** Separate provider calls from the existing prompt engine.
- **Existing modules to reuse:** `bridge-server/src/ai-engine.ts`, `bridge-server/src/config.ts`, `bridge-server/src/types/index.ts`.
- **New modules required:**
  - `bridge-server/src/providers/model-provider.ts`
  - `bridge-server/src/providers/openai-provider.ts`
  - `bridge-server/src/providers/ollama-provider.ts`
  - `bridge-server/src/providers/provider-factory.ts`
- **Files affected:** provider modules, `ai-engine.ts`, `config.ts`, tests.
- **Dependencies:** SR-4 strict transport schemas; SR-2 local authentication; SR-3 privacy configuration.
- **Implementation steps:**
  1. Add `IModelProvider` and provider capability types.
  2. Move the OpenAI chat/completions call behind `OpenAIProvider`.
  3. Keep heuristic analysis in a local prompt service.
  4. Add provider selection and Ollama URL/model settings.
  5. Preserve `generateCodingPrompt` behavior.
- **Risks:** provider API differences and changing existing diagnosis output.
- **Acceptance criteria:** OpenAI, Ollama, and heuristic providers satisfy the same typed contract; existing prompt tests pass; provider selection never silently changes provider for agent tasks.
- **Testing strategy:** mock-provider unit tests; OpenAI/Ollama HTTP contract tests; timeout/failure tests.

#### Task LA-2: Implement Ollama chat and structured output

- **Priority:** P1
- **Objective:** Add a local provider implementation without adding SDK coupling.
- **Existing modules to reuse:** provider contract from LA-1, `AIEngine` prompt assembly.
- **New modules required:** Ollama HTTP client/provider.
- **Files affected:** `bridge-server/src/providers/ollama-provider.ts`, `config.ts`, `.env.example`.
- **Dependencies:** LA-1; SR-1 loopback-only provider/server policy.
- **Implementation steps:**
  1. Call Ollama's local `POST /api/chat`.
  2. Use loopback-only provider URL and keep cloud mode disabled unless explicitly configured.
  3. Send `stream: false` for deterministic orchestration.
  4. Support JSON schema `format` for structured output.
  5. Support provider timeouts and model keep-alive settings.
- **Risks:** model/tool support differences and local server unavailable.
- **Acceptance criteria:** provider produces typed chat/structured responses or explicit provider errors; it connects only to configured loopback Ollama; Ollama or model failure cannot trigger a cloud fallback.
- **Testing strategy:** mock Ollama server; malformed JSON; unavailable server; model timeout; schema mismatch.

#### Task LA-3: Create agent orchestration module

- **Priority:** P1
- **Objective:** Separate planning/tool execution from provider and transport concerns.
- **Existing modules to reuse:** source mapper, source analyzer, verification, prompt analysis.
- **New modules required:**
  - `bridge-server/src/agent/agent-orchestrator.ts`
  - `agent-state.ts`
  - `agent-types.ts`
  - `agent-task-service.ts`
- **Files affected:** new agent modules, REST/WebSocket route registration.
- **Dependencies:** LA-1, LA-2, SR-4, SM-1 session-scoped state, SM-2 verification baseline.
- **Implementation steps:**
  1. Define task states: `idle`, `planning`, `awaiting_approval`, `applying`, `testing`, `verifying`, `complete`, `failed`, `rolled_back`.
  2. Build model instructions from selected element/context.
  3. Parse plan and patch proposals as structured output.
  4. Enforce maximum tool/turn iterations.
  5. Emit progress and structured reports.
- **Risks:** loops, large prompts, ambiguous model plans.
- **Acceptance criteria:** agent cannot mutate files; every terminal state is testable; invalid plan/patch stops safely; task state is isolated by page session and task ID.
- **Testing strategy:** scripted provider responses; state-transition tests; turn-limit tests.

#### Task LA-4: Add allowlisted repository context tools

- **Priority:** P1
- **Objective:** Provide repository-aware retrieval without unrestricted filesystem or shell access.
- **Existing modules to reuse:** `source-mapper.ts`, `source-analyzer.ts`, `mcp-server.ts`.
- **New modules required:**
  - `bridge-server/src/agent/tools/repository-tools.ts`
  - `bridge-server/src/agent/tools/tool-registry.ts`
- **Files affected:** agent tool modules, source mapper/analyzer if path policy is added.
- **Dependencies:** LA-3, SR-1, SR-2, SR-4, SM-1; workspace-root configuration and realpath authorization.
- **Implementation steps:**
  1. Require an explicit workspace-root allowlist configured from the server, never derived from model output.
  2. Authorize each resolved real path against the configured workspace roots before reading or searching.
  3. Resolve real paths and reject symlinks, junctions, or path traversal that escape the root.
  4. Reject `.env*`, key material, credential files, `.git/config`, package-manager auth files, and any configured secret pattern.
  5. Add target-file read and bounded source-context tools.
  6. Add bounded text search and direct dependency/import lookup.
  7. Add package script metadata, not arbitrary package execution.
- **Risks:** path traversal, symlinks, unbounded searches, secret leakage.
- **Acceptance criteria:** only explicitly authorized workspace files are readable; traversal and symlink/junction escapes fail closed; secret/env files are denied; response size is bounded; no tool call can read outside the workspace.
- **Testing strategy:** traversal tests; symlink tests; line/file limits; secret-named file deny tests.

#### Task LA-5: Add MCP tool adapter and agent tools

- **Priority:** P2
- **Objective:** Reuse existing MCP semantics while preventing MCP from becoming the write authority.
- **Existing modules to reuse:** every existing MCP read tool and session state.
- **New modules required:** agent tool adapter and optional MCP agent tool registration.
- **Files affected:** `bridge-server/src/mcp-server.ts`, agent tool registry.
- **Dependencies:** LA-3, LA-4, SM-1, SR-4.
- **Implementation steps:**
  1. Extract shared implementation functions from MCP handlers.
  2. Register read tools in an internal tool registry.
  3. Add only supervised agent tools through MCP.
  4. Return explicit offline/no-session/no-approval statuses.
- **Risks:** duplicated tool semantics and MCP protocol errors.
- **Acceptance criteria:** agent and MCP expose identical source/element data; mutating MCP tools require approval; read tools obey the same workspace and session authorization.
- **Testing strategy:** MCP in-memory integration tests; external handler and agent adapter parity tests.

#### Task LA-6: Implement patch plan and unified diff validator

- **Priority:** P1
- **Objective:** Convert model output into safe, reviewable patch operations.
- **Existing modules to reuse:** source mapper and source analyzer for target identity.
- **New modules required:**
  - `bridge-server/src/agent/patch-validator.ts`
  - `bridge-server/src/agent/patch-transaction.ts`
  - `bridge-server/src/agent/types.ts`
- **Files affected:** new patch modules and agent types.
- **Dependencies:** LA-3, LA-4, SR-4.
- **Implementation steps:**
  1. Require model structured output for patch metadata and unified diff.
  2. Validate paths against the authorized workspace root, realpath, and allowlist.
  3. Reject absolute paths, `..`, symlinks/junction escapes, duplicate hunks, generated/dependency/secret, and environment files.
  4. Validate diff format and original file hashes against the exact files and revisions supplied to the model.
  5. Preview the merged result without writing and recompute a deterministic patch hash.
  6. Return a deterministic patch ID and patch/file hash manifest.
- **Race-resistant identity requirements:**
  1. Record canonical realpath, platform file identity, and exact original hash at validation time.
  2. Revalidate canonical realpath, parent/ancestor identities, no-follow file status, and original hash immediately before every write.
  3. Reject the transaction if a symlink or junction appears or replaces a target or allowed parent after approval.
  4. Serialize patch application for a session and prevent concurrent patch transactions from changing the same files.
  5. Use platform identity or handle checks where available; if race-safe primitives are unavailable on a platform, fail closed rather than claiming the write is race-safe.
- **Risks:** parser ambiguity, malformed hunks, file edit races, symlink or junction replacement between validation and write.
- **Acceptance criteria:** untrusted text cannot write; stale, malformed, path-traversal, symlink, secret, or out-of-workspace patches fail; only allowlisted files with matching canonical paths and original hashes can appear; race-sensitive replacements abort before modification.
- **Testing strategy:** valid/invalid unified diff fixtures; stale-file hash tests; symlink/junction replacement tests; concurrent edit tests; parent-directory replacement tests.

#### Task LA-7: Implement supervised patch approval and atomic application

- **Priority:** P1
- **Objective:** Apply only approved patches with rollback.
- **Existing modules to reuse:** session state and source file identity.
- **New modules required:** approval store, atomic file writer, rollback transaction.
- **Files affected:** new agent modules, REST/WebSocket routes, popup runtime.
- **Dependencies:** LA-6, SR-2, SM-1.
- **Implementation steps:**
  1. Present patch, files, and test scope in the popup.
  2. Bind approval to task ID, page session ID, deterministic patch hash, exact patch bytes, and every original/result file hash.
  3. Revalidate workspace authorization and realpaths immediately before application.
  4. Reject application if any file changed since context retrieval or approval.
  5. Snapshot originals and write files atomically through a transaction.
  6. Clear approval after one use or any file/session/task/patch mismatch.
  7. Add rollback to restore exact originals.
- **Race-resistant transaction requirements:**
  1. Write reviewed output into same-directory temporary files, verify their hashes, then perform no-follow/identity rechecks immediately before replacement.
  2. Maintain a durable or session-backed transaction journal listing every original path, original exact bytes/hash, replacement temp path/result hash, and final state.
  3. Apply files in a transaction with a single patch state such that partial application is always recoverable.
  4. If process interruption or write failure occurs, restore every already-written file from exact original bytes in reverse or journal order and mark the transaction `recovery_required` or `rolled_back`.
  5. On restart, reconcile pending transactions before accepting a new patch or test action.
  6. Do not reuse approval after interruption; require a fresh review and approval of the recovered state.
- **Risks:** partial multi-file writes, approval confusion, stale UI, symlink replacement, crash during transaction, partial rollback.
- **Acceptance criteria:** one approved patch writes only reviewed files; approval fails closed for stale patch, stale file, mismatched session/task, mismatched patch or file hash, symlink/junction replacement, or out-of-root path; rejected patches write nothing; interrupted writes leave no silently partial transaction; rollback restores exact original bytes and hashes.
- **Testing strategy:** interrupted write simulation; approval mismatch tests; rollback hash tests; multi-file transaction test; symlink/junction replacement at validation/apply boundaries; crash recovery test.

#### Task LA-8: Add approved test runner

- **Priority:** P1
- **Objective:** Run bounded test/build scripts after approval.
- **Existing modules to reuse:** workspace package scripts and existing `npm test`/build definitions.
- **New modules required:** allowlisted test-runner module.
- **Files affected:** `bridge-server/src/agent/test-runner.ts`, package manifests, agent routes.
- **Dependencies:** LA-7, fixed package-script allowlist configuration.
- **Implementation steps:**
  1. Map approved test actions to fixed project-script IDs with fixed executable and argument arrays.
  2. Require a separate explicit approval binding for potentially executable project scripts.
  3. Spawn without a shell using the fixed executable, fixed arguments, timeout, and authorized working directory.
  4. Construct a restricted environment allowlist that excludes credentials and unnecessary process environment variables.
  5. Capture bounded output and exit status, and terminate the process tree on timeout.
  6. Never permit model-generated executable strings, shell syntax, package downloads, or unrestricted `node`/npm/package-manager commands.
- **Execution isolation requirement:**
  1. Where supported, add an OS-level child-process sandbox or restriction: Windows restricted process/job-object policy or equivalent macOS/Linux primitives may be evaluated, with least-privilege filesystem, network, and process capabilities.
  2. `shell: false`/direct process spawning removes shell parsing, but does not sandbox package scripts, lifecycle hooks, child processes, filesystem writes, or network access.
  3. If feasible OS-level isolation is unavailable, the plan must not describe the runner as sandboxed. Classify approved project scripts as trusted-code execution, disclose residual filesystem, network, process, credential, and dependency-download risks, and require separate explicit approval plus constrained environment/cwd/output.
- **Risks:** test runner process hangs or leaks environment variables; package scripts can execute arbitrary project code; OS sandbox availability differs by platform.
- **Acceptance criteria:** only explicitly approved allowlisted script IDs execute; executable and arguments match the registry; no shell or model-generated command is accepted; environment is restricted; timeout and output limits are enforced; either documented OS-level isolation is active or trusted-code residual risks are explicitly disclosed; secrets never appear in logs or agent state.
- **Testing strategy:** command allowlist/denial tests; timeout and process-tree termination tests; environment leak test; workspace root test; sandbox capability test where implemented; lifecycle-hook/child-process/ network-residual-risk test.

#### Task LA-9: Integrate verification, reports, and rollback UI

- **Priority:** P1
- **Objective:** Complete the supervised agent backend lifecycle, reports, verification, and rollback state.
- **Existing modules to reuse:** `verification.ts`, Chrome reinspection, session state, and existing popup verification transport.
- **New modules required:** agent report types and server-side verification/rollback lifecycle.
- **Responsibility boundary:** LA-9 owns backend reports, verification, test-result aggregation, session rollback state, stale lifecycle enforcement, and transport delivery. CR-4 owns popup rendering and approval/rejection UI behavior.
- **Files affected:**
  - `bridge-server/src/agent/agent-report.ts`
  - `bridge-server/src/verification.ts`
  - `bridge-server/src/api-routes.ts`
  - `bridge-server/src/ws-server.ts`
- **Dependencies:** LA-5, LA-7, LA-8, SM-2, SM-3.
- **Implementation steps:**
  1. Add baseline capture before apply.
  2. Trigger reinspection after Vite HMR/rebuild.
  3. Return patch, test, and verification status in one report.
  4. Maintain server-side agent stages and rollback availability.
  5. Expose reverify and rollback requests through validated session-bound routes.
- **Risks:** HMR timing and stale element remapping.
- **Acceptance criteria:** no success claim until patch, test, and visual verification complete; stale page/session tasks cannot verify or apply; observability and rollback remain available.
- **Testing strategy:** test success, test failure, visual unchanged, remap failure, and rollback browser scenarios.

#### Task LA-10: Add model fallback, hardware, and privacy configuration

- **Priority:** P2
- **Objective:** Operate local and cloud providers predictably and transparently.
- **Existing modules to reuse:** `config.ts`, OpenAI privacy controls, Ollama provider.
- **New modules required:** provider health/configuration service.
- **Files affected:** `bridge-server/src/config.ts`, `.env.example`, `README.md`, provider factory.
- **Dependencies:** LA-1, LA-2, SR-3.
- **Implementation steps:**
  1. Document Ollama loopback URL, model tag, context size, and keep-alive.
  2. Keep cloud provider fallback disabled for local agent tasks; if future opt-in cloud routing is added, require separate provider selection and disclosure.
  3. Report provider/model/status in each agent report.
  4. Add model health check and timeout.
  5. Document hardware tiers and benchmark metrics.
- **Risks:** cloud fallback may expose source, and hardware expectations may vary.
- **Acceptance criteria:** provider status is explicit; Ollama failure never invokes OpenAI; no source transfer occurs by surprise; health errors are actionable; hardware/model configuration is validated and documented.
- **Testing strategy:** no-server, model-not-found, timeout, future cloud-routing remains disabled, and configuration validation tests.

### 13.14 Agent UI requirements

The current popup can remain the entry point, but should add a dedicated agent review surface:

- Agent status and selected provider/model.
- Plan summary with affected files and test scope.
- Diff preview with file names and line additions/removals.
- Explicit Approve/Reject buttons.
- Apply progress and test output.
- Existing verification report.
- Rollback action.
- Conversation history limited to visible task turns.

Do not embed terminal execution or unrestricted shell input.

### 13.15 Recommended implementation sequence

1. Complete prerequisite work in this order: SR-1, SR-2, SR-3, SR-4, SM-1, SM-2, SM-3.
2. LA-1 provider-neutral contracts.
3. LA-2 Ollama structured chat provider.
4. LA-3 agent state machine.
5. LA-4 allowlisted repository context tools.
6. LA-5 MCP tool adapter and agent tools.
7. LA-6 patch plan and unified diff validator.
8. LA-7 supervised patch approval and atomic application.
9. LA-8 approved test runner.
10. LA-9 verification and backend report/rollback integration.
11. LA-10 provider privacy/hardware documentation.
12. Complete DS-2, DS-3, and SM-4 where needed, then implement CR-4 popup diff-review and observability UI.

This sequence satisfies every declared LA dependency: LA-5 is implemented before LA-9, LA-9 follows LA-5/LA-7/LA-8 and the SM-2/SM-3 prerequisites, and LA-10 follows LA-1/LA-2 and the privacy work.

Do not expose or enable the agent until every item in the single authoritative enablement gate in Section 13.12 passes. Section 13.16 duplicates that gate as a dependency summary only.

### 13.16 Local Agent Dependency Graph

```text
SR-1 -> SR-2 -> local authentication
SR-1 -> SR-4 -> SM-1 -> SM-2 -> SM-3

SR-2 + SR-3 + SR-4 -> LA-1 -> LA-2
                              |
                              v
                         LA-3 -> LA-4 -> LA-5
                              |       |       |
                              |       v       |
                              +----> LA-6 -> LA-7 -> LA-8 -> LA-9
                              |       |       ^       ^       ^
                              +-------+-------+-------+-------+

LA-10 depends on LA-1, LA-2, and SR-3

DS-2 + DS-3 + SM-4 + LA-7 + LA-9 -> CR-4

Canonical agent enablement gate (Section 13.12):
SR-1 + SR-2 + SR-3 + SM-3 + SR-4 + SM-1 + SM-2 + SM-4
+ LA-4 + LA-6 + LA-7 + LA-8 + LA-9
+ DS-2 + DS-3 + CR-4 + observability
```
