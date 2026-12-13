# UI Bridge 🌉

> A local developer productivity tool connecting what you see in a React web application directly to the exact source code responsible for that UI, diagnosing visual/styling issues, and generating IDE-ready coding agent prompts.

---

## 🚀 Architecture Overview

```text
Chrome Browser (localhost:5173)             Local Bridge Server (localhost:49152)
┌─────────────────────────────────┐        ┌────────────────────────────────────┐
│  React + Vite Demo Application  │        │  Node.js + Express REST API        │
│  Main-world React Fiber Hook    │        │  WebSocket Server (/ws)            │
│  Inspector Overlay & Highlighter│◄──────►│  Source Mapper (React / Vite)      │
│  UI Bridge Extension Panel      │        │  Source Analyzer (Disk Context)    │
└─────────────────────────────────┘        │  AI Engine (OpenAI + Heuristics)   │
                                           │  Model Context Protocol (MCP)      │
                                           └────────────────────────────────────┘
```

1. **Chrome Extension (Manifest V3)**:
   - Injects `fiber-hook.ts` into page execution realm (`world: "MAIN"`) to read React Fiber `__reactFiber$` and `_debugSource`.
   - Injects `inspector.ts` overlay to highlight elements on hover and capture computed CSS, dimensions, DOM hierarchy, and React component names.
   - Provides an interactive popup panel to trigger inspection, view captured data, enter problem descriptions, and generate structured prompts.
2. **Local Bridge Server (Node.js + Express + WS)**:
   - Hosts WebSocket at `ws://localhost:49152/ws` with auto-reconnect.
   - REST API at `http://localhost:49152` (`/health`, `/api/inspect`, `/api/analyze`, `/api/latest-context`).
   - Maps React Fiber source locations to real files on disk (`src/source-mapper.ts`).
   - Slices code windows with line numbers (`src/source-analyzer.ts`).
   - Produces the strict 8-section coding agent prompt (`src/ai-engine.ts`).
   - Compares before/after element snapshots (`src/snapshot-diff.ts`).
3. **Model Context Protocol (MCP) Server**:
   - Exposes UI Bridge inspection context, prompts, and snapshots to AI coding agents over stdio.
4. **Demo React + Vite Application**:
   - SaaS dashboard ("ApexMetrics") containing 4 intentional UI bugs for testing:
     1. Pricing card badge misalignment (`PricingCard.tsx`)
     2. Call-to-Action button contrast defect (`CtaButton.tsx`)
     3. Dropdown menu clipping (`UserDropdown.tsx`)
     4. Stats card inconsistent padding (`StatsGrid.tsx`)

---

## 🛠️ Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Start the Demo Application (Vite)
```bash
npm run dev:demo
```
The demo application will be running at **`http://127.0.0.1:5173`** and is configured to bind only to IPv4 loopback.

### 3. Start the UI Bridge Local Server
```bash
npm run dev:bridge
```
The server will start on **`http://127.0.0.1:49152`** (WebSocket at `/ws`) and listens only on the loopback interface. `HOST` may be `127.0.0.1` or `::1`; wildcard values are rejected.

### 4. Build and Configure the Chrome Extension
```bash
npm run build:extension
```
Load the unpacked extension in Chrome:
1. Open Chrome and navigate to `chrome://extensions`.
2. Toggle on **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the directory:
   `chrome-extension/dist`
4. Copy the extension's 32-character ID from `chrome://extensions` (or the UI Bridge popup) and add it to `bridge-server/.env`:
   ```env
   ALLOWED_EXTENSION_IDS=<your-32-character-extension-id>
   ```
5. Restart `npm run dev:bridge`, read the one-time pairing code from the `Pairing File` path printed on startup (`%LOCALAPPDATA%\ui-bridge\pairing-code.txt` on Windows or `~/.config/ui-bridge/pairing-code.txt` on POSIX), and paste it into the **Bridge Authentication** panel in the extension popup.

---

## 🔒 Local Security & Authentication

UI Bridge enforces loopback-only transport and explicit local authentication across HTTP, WebSocket, and standalone MCP:

- **Loopback-Only Binding & Host Validation:** The bridge server binds strictly to `127.0.0.1` or `::1` (wildcards are rejected) and validates the HTTP/WebSocket `Host` header against the bound loopback port to block DNS rebinding.
- **Explicit Extension Allowlist (`ALLOWED_EXTENSION_IDS`):** Wildcard CORS is disabled. Only `chrome-extension://<id>` origins listed in `ALLOWED_EXTENSION_IDS` in `bridge-server/.env` may pair or connect. If unset, browser extension access fails closed.
- **One-Time Pairing Flow:** On startup, the bridge generates a single-use 192-bit pairing code (5-minute TTL, max 5 failed attempts) in `pairing-code.txt` without printing secrets to logs. Submitting it via the popup calls `POST /api/auth/pair`, immediately consumes and deletes `pairing-code.txt`, and issues an origin-bound extension session token.
- **Credential Storage & Isolation:**
  - **Runtime credential directory:** `%LOCALAPPDATA%\ui-bridge\` on Windows (hardened with SID-based NTFS ACLs via `icacls` and verified via SDDL to allow only the current user SID and `SYSTEM`) or `~/.config/ui-bridge/` (`0700`/`0600`) on POSIX, outside the repository.
  - **Extension session token (`sessionToken`):** Stored only in bridge server RAM and Chrome `chrome.storage.session` (`TRUSTED_CONTEXTS`), never written to `chrome.storage.local`, `localStorage`, URLs, logs, or content scripts. Authenticated over WebSockets via a first-frame `AUTH` message and silently rotated before its 2-hour TTL (up to a 12-hour max session lifetime).
  - **Standalone MCP read-only token (`mcpToken`):** Stored in `bridge-auth.json` (`tokenType: "mcp-readonly"`, 4-hour auto-rotating TTL) and accepted **only** on the three read-only MCP endpoints (`GET /api/latest-context`, `GET /api/staged-task`, `GET /api/verify/latest`). It is rejected (`403`) on all write-capable routes and WebSockets.
  - **Minimal Health Endpoint:** `GET /health` remains accessible locally (with `Host` validation) and returns only `{ "status": "ok", "service": "ui-bridge-server" }`.
- **Session Recovery:**
  - **Service worker sleep/wake:** Reconnects automatically from `chrome.storage.session`.
  - **Expired, revoked, or restarted bridge / browser:** The extension clears `chrome.storage.session`, halts reconnect loops, and displays **Pairing Required** or **Auth Error** in the popup. Restart `bridge-server` to issue a fresh one-time `pairing-code.txt` and pair again. Standalone MCP automatically reloads `bridge-auth.json` on file change or a bounded single `401` retry.
- **Known Limitations:** Any malicious process already executing under the **same local OS user account** (or Administrator/`SYSTEM`) shares OS file/memory privileges; blast radius is reduced by read-only MCP token scoping, immediate deletion of `pairing-code.txt` after pairing, and RAM-only extension session tokens. Workspace-root path containment in `source-mapper.ts` is tracked separately under later roadmap tasks.

---

## 🧪 Testing the Workflow

1. Open `http://localhost:5173` in Chrome.
2. Click the **UI Bridge** extension icon in your Chrome toolbar.
3. Observe the green **Bridge Online** status pill.
4. Click **Inspect UI Element**.
5. Hover over the **"Deploy Cluster Now"** button (Bug 2) and click it.
6. The extension panel will immediately show:
   - Component: `<CtaButton />`
   - Source: `src/components/CtaButton.tsx:12`
   - Computed Color: `rgb(255, 255, 255)`
   - Background Color: `rgb(241, 245, 249)`
7. Enter a problem description:
   > *"The button text has zero contrast against the light gray background; change the background to dark indigo (#4f46e5) with white text."*
8. Click **Generate AI Coding Agent Prompt**.
9. Click **Copy Prompt** and paste it directly to your AI coding assistant!

---

## 🤖 Model Context Protocol (MCP) Layer

UI Bridge includes a dedicated Node.js **MCP Server** that allows any MCP-capable AI coding agent (e.g., Cursor, Claude Desktop, Antigravity IDE) to retrieve UI Bridge context directly from the active browser session over standard stdio transport.

### Architecture & Workflow

```text
Browser (React + Vite App)
        │
        ▼ (Inspect UI element)
UI Bridge (Chrome Extension)
        │
        ▼ (WebSocket & REST API at :49152)
UI Bridge Server (Node.js)
        │
        ▼ (Stdio Transport / Process)
UI Bridge MCP Server
        │
        ▼ (Direct tool invocation)
AI Coding Agent
```

Instead of relying exclusively on copying and pasting prompts, the coding agent can query the current visual element, source location, computed styles, and code context directly through MCP tool calls.

### Starting the Local MCP Server

The MCP server runs as a standalone process communicating over `stdio`:

```bash
# Build bridge-server first
npm run build:bridge

# Run standalone MCP server over stdio
npm run mcp
# or:
node bridge-server/dist/mcp-server.js
```

### Connecting an AI Coding Agent

Add the following to your AI coding agent's MCP configuration file (e.g. `claude_desktop_config.json`, `.cursor/mcp.json`, or Antigravity MCP config):

```json
{
  "mcpServers": {
    "ui-bridge": {
      "command": "node",
      "args": [
        "<path-to-repo>\\bridge-server\\dist\\mcp-server.js"
      ]
    }
  }
}
```

### Exposed MCP Tools

The MCP server exposes the following 7 core tools (plus verification tool):

| Tool | Purpose | Output Details |
|---|---|---|
| `get_selected_element` | Retrieves DOM & layout data | `tagName`, `id`, `classList`, `text`, `cssSelector`, `attributes`, `layout` (width, height, bounding box), `hierarchy` (ancestor chain). |
| `get_source_location` | Retrieves React component & source | React `componentName`, `sourceFile`, `lineNumber`, `columnNumber`, and `fileExistsOnDisk`. Returns explicit `status: "unavailable"` if unmapped. |
| `get_computed_styles` | Retrieves structured computed CSS | Box model (`width`, `height`, `padding`, `margin`, `border`, `borderRadius`), colors (`color`, `backgroundColor`), typography (`fontFamily`, `fontSize`, `fontWeight`), layout rules (`display`, `position`, `flexDirection`, `gap`, `boxShadow`). |
| `get_component_context` | Retrieves source code excerpt | Component hierarchy and annotated source code excerpt directly from disk around the target line. |
| `get_page_context` | Retrieves page routing & document info | Current `url`, `pathname`, `hash`, `search`, `title`, and inspection timestamp. |
| `get_ui_issues` | Retrieves reported issue & diagnosis | Developer problem description, 7-part AI diagnostic breakdown, and generated 8-section agent prompt. |
| `get_viewport_state` | Retrieves viewport metrics & visibility | Viewport `width`, `height`, scroll offsets, device pixel ratio, and element viewport visibility (`isVisibleInViewport`). |
| `get_verification_report` | Retrieves before vs after report | Deterministic comparison between baseline BEFORE and re-inspected AFTER states. |

### Error Handling & Zero-Hallucination Guarantees

The MCP layer **never invents data**:
- **No Selected Element**: If no element has been inspected yet, all tools return an explicit meaningful state:
  ```json
  {
    "status": "no_selection",
    "error": "No UI element is currently selected in UI Bridge.",
    "actionRequired": "Open the local React app in Chrome, activate 'Inspect UI' in UI Bridge, and click the element to inspect."
  }
  ```
- **Source Mapping Unavailable**: If React Fiber debug metadata is absent on an element, `get_source_location` communicates that clearly without guessing:
  ```json
  {
    "status": "unavailable",
    "confidence": "failed",
    "componentName": "button",
    "message": "React Fiber dev metadata (_debugSource) was not found on this element.",
    "possibleCauses": [
      "Element is a native DOM element not rendered directly by React",
      "Application was built without React dev tooling or debug transform",
      "Vite dev server module boundary did not attach _debugSource"
    ]
  }
  ```

---

## 🔬 Deterministic Verification Stage

UI Bridge provides a closed-loop verification workflow that verifies code modifications after React/Vite rebuilds:

```text
BEFORE ──► Developer / AI Agent ──► React / Vite ──► Browser ──► UI Bridge Re-inspects ──► AFTER
State      Changes Source Code      Server Rebuilds   Updates     Target Element           Comparison
```

### Verification Workflow

1. **BEFORE Baseline Recorded**:
   When an element is inspected and analyzed, its relevant properties are locked in as the BEFORE baseline:
   - Width & Height dimensions
   - Padding & Margin box spacing
   - Position & Display rules
   - Relevant Typography (font-family, size, weight, line-height)
   - Relevant Colors & Background (color, background-color, box-shadow)
   - Border Radius & Border
   - Selected element identity & React source mapping
   - Viewport dimensions & responsive containment
2. **Code Edit Applied**:
   The developer or AI coding agent edits the source file (e.g. `DoctorCard.tsx` or `CtaButton.tsx`).
3. **Vite Rebuild & Browser Update**:
   Vite Hot Module Replacement (HMR) or page reload rebuilds the module.
4. **UI Bridge Re-inspects**:
   UI Bridge re-locates the element on the updated page and captures the AFTER state.
5. **Deterministic Comparison**:
   The engine compares the before and after states and displays concise, deterministic results:

```text
✓ Requested property changed (width: 184px → 140px, padding: 12px 24px → 8px 16px)
✓ Source location still valid (src/components/DoctorCard.tsx:47)
✓ Responsive behavior preserved (140px fits within 1440px viewport)
```

or in failure/negative scenarios:

```text
⚠ Expected change not detected (dimensions and styles unchanged)
⚠ Element could not be remapped
⚠ Responsive overflow detected
```

### Deterministic Verification Principles

- The system evaluates purely deterministic measurements (computed styles, bounding rects, AST/source mapping validity).
- It **does not pretend to understand whether a visual change is aesthetically correct** unless the data directly supports that conclusion.
- Can be triggered directly in the Chrome Extension UI panel via **[Verify Changes]** or programmatically via the `/api/verify/compare` endpoint and MCP tool `get_verification_report`.

---

## 🧪 Automated Verification & Security Test Suites

Run the core unit and loopback integration suite:

```bash
npm test
```

Run the SR-2 security test suites:

```bash
# Stage 1: Auth manager, Windows/POSIX ACLs, pairing, rotation & rate limiting
npx tsx bridge-server/test/auth.test.ts

# Stage 2: HTTP Host/CORS/Origin, route authorization, pairing & rotation
npx tsx bridge-server/test/http-security.test.ts

# Stage 3: WebSocket upgrade gate, first-frame AUTH, timeouts, limits & expiry
npx tsx bridge-server/test/ws-security.test.ts

# Stage 4: Standalone MCP read-only Bearer auth, rotation & IPv4/IPv6 loopback
npx tsx bridge-server/test/mcp-auth.test.ts

# Stage 5: Chrome extension session storage isolation, hydration & recovery
npx tsx bridge-server/test/extension-auth.test.ts
```

Run the end-to-end embedded MCP and Verification test suite (build bridge first):

```bash
npm run build:bridge
npm run test:mcp
```

