import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';
import { BridgeAuthManager } from '../src/auth.js';
import { startBridgeServer } from '../src/index.js';
import { UIBridgeWebSocketServer, wsServer } from '../src/ws-server.js';
import { verificationEngine } from '../src/verification.js';
import { SelectedElement, WebSocketMessage } from '../src/types/index.js';
import {
  AUTH_SESSION_STORAGE_KEY,
  BridgeAuthClient,
  isTrustedExtensionSender,
  PRIVILEGED_EXTENSION_ACTIONS,
  SessionStorageLike,
  WebSocketLike,
} from '../../chrome-extension/src/bridge-auth.js';
import { BridgeAuthStatus } from '../../chrome-extension/src/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const EXT_A_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EXT_B_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const EXT_A_ORIGIN = `chrome-extension://${EXT_A_ID}`;
const EXT_B_ORIGIN = `chrome-extension://${EXT_B_ID}`;

async function closeServer(server: http.Server | null): Promise<void> {
  if (!server || !server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}

function createMockSessionStorage(delayMs: number = 0): SessionStorageLike & {
  store: Record<string, any>;
  accessLevels: string[];
} {
  const store: Record<string, any> = {};
  const accessLevels: string[] = [];

  const maybeDelay = async () => {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  };

  return {
    store,
    accessLevels,
    async get(keys: string[]) {
      await maybeDelay();
      const out: Record<string, any> = {};
      for (const k of keys) {
        if (k in store) out[k] = store[k];
      }
      return out;
    },
    async set(items: Record<string, any>) {
      await maybeDelay();
      Object.assign(store, items);
    },
    async remove(keys: string[]) {
      await maybeDelay();
      for (const k of keys) {
        delete store[k];
      }
    },
    async setAccessLevel(opts) {
      accessLevels.push(opts.accessLevel);
    },
  };
}

function createNodeWsFactory(origin: string, recordUrls?: string[], counter?: { count: number }) {
  return (url: string): WebSocketLike => {
    if (recordUrls) recordUrls.push(url);
    if (counter) counter.count += 1;
    const realWs = new WebSocket(url, { headers: { Origin: origin } });
    const adapter: WebSocketLike = {
      get readyState() {
        return realWs.readyState;
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data: string) => realWs.send(data),
      close: (code?: number, reason?: string) => realWs.close(code, reason),
    };
    realWs.on('open', () => adapter.onopen?.());
    realWs.on('message', (data) => adapter.onmessage?.({ data: data.toString() }));
    realWs.on('close', (code, reason) =>
      adapter.onclose?.({ code, reason: reason.toString() })
    );
    realWs.on('error', (err) => adapter.onerror?.(err));
    return adapter;
  };
}

function createOriginFetch(origin: string) {
  return (input: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers as any);
    headers.set('Origin', origin);
    return fetch(input, { ...init, headers });
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs: number = 2500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

const sampleElement: SelectedElement = {
  id: 'el-ext-auth-1',
  timestamp: Date.now(),
  pageSessionId: 'sess_ext_auth_1',
  element: {
    tagName: 'BUTTON',
    id: 'hero-cta-button',
    classList: ['btn-cta'],
    attributes: { id: 'hero-cta-button', class: 'btn-cta' },
    text: 'Deploy Cluster Now',
    cssSelector: 'button#hero-cta-button',
  },
  layout: { width: 180, height: 44, x: 100, y: 200, top: 200, left: 100, right: 280, bottom: 244 },
  viewport: { width: 1440, height: 900, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
  styles: {
    display: 'inline-flex',
    position: 'static',
    boxSizing: 'border-box',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    backgroundColor: 'rgb(241, 245, 249)',
    color: 'rgb(255, 255, 255)',
    font: { family: 'sans-serif', size: '15px', weight: '600', lineHeight: '24px', style: 'normal' },
    padding: { top: '12px', right: '28px', bottom: '12px', left: '28px', shorthand: '12px 28px 12px 28px' },
    margin: { top: '0px', right: '0px', bottom: '0px', left: '0px', shorthand: '0px 0px 0px 0px' },
    zIndex: 'auto',
    overflow: 'visible',
    opacity: '1',
    boxShadow: 'none',
    rawComputed: { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(241, 245, 249)' },
  },
  hierarchy: [{ tagName: 'main', classes: ['container'] }],
  page: {
    url: 'http://127.0.0.1:5173/',
    pathname: '/',
    hash: '',
    search: '',
    title: 'ApexMetrics',
  },
  source: {
    componentName: 'CtaButton',
    fileName: 'src/components/CtaButton.tsx',
    lineNumber: 12,
    columnNumber: 5,
    componentHierarchy: ['App', 'CtaButton'],
  },
};

async function runExtensionAuthTests() {
  console.log('🧩 Starting SR-2 Stage 5 Chrome Extension Auth & Recovery Tests...\n');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-ext-auth-'));
  const fakeRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-ext-repo-'));

  const capturedLogs: string[] = [];
  const statusHistory: BridgeAuthStatus[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
    origLog(...args);
  };
  console.warn = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
    origWarn(...args);
  };
  console.error = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
    origError(...args);
  };

  let clock = 1_780_000_000_000;
  const authDir = path.join(tempRoot, 'ext-auth');
  const authManager = new BridgeAuthManager({
    authDir,
    projectRoot: fakeRepoRoot,
    allowedExtensionIds: [EXT_A_ID],
    host: '127.0.0.1',
    port: 0,
    pairingTtlMs: 5 * 60 * 1000,
    sessionTtlMs: 60 * 60 * 1000,
    sessionMaxLifetimeMs: 12 * 60 * 60 * 1000,
    sessionRotationGraceMs: 30 * 1000,
    now: () => clock,
    enableTimers: false,
  });

  const wsInstance = new UIBridgeWebSocketServer();
  let server: http.Server | null = null;
  const secrets: string[] = [];

  try {
    // 1. Untrusted sender validation + static storage/content-script isolation checks
    console.log('1. Testing untrusted sender rejection & storage/content-script isolation...');
    assert.strictEqual(
      isTrustedExtensionSender(
        { id: EXT_A_ID, url: `chrome-extension://${EXT_A_ID}/index.html` },
        EXT_A_ID
      ),
      true,
      'Popup sender from matching extension must be trusted'
    );
    assert.strictEqual(
      isTrustedExtensionSender(
        { id: EXT_A_ID, tab: { id: 12 }, url: 'http://127.0.0.1:5173/' },
        EXT_A_ID
      ),
      false,
      'Content script sender (with tab) must be rejected for privileged actions'
    );
    assert.strictEqual(
      isTrustedExtensionSender(
        { id: EXT_B_ID, url: `chrome-extension://${EXT_B_ID}/index.html` },
        EXT_A_ID
      ),
      false,
      'External extension sender must be rejected'
    );
    assert.strictEqual(
      isTrustedExtensionSender({ url: 'https://evil.example/' }, EXT_A_ID),
      false,
      'Webpage sender must be rejected'
    );
    for (const action of ['PAIR_BRIDGE', 'CLEAR_AUTH', 'GET_STATUS', 'STAGE_TASK', 'REQUEST_ANALYSIS', 'TRIGGER_VERIFY']) {
      assert.ok(PRIVILEGED_EXTENSION_ACTIONS.has(action), `${action} must require trusted sender`);
    }

    // Static isolation assertions: zero localStorage calls, zero tokens in content scripts or URLs
    const extSrcRoot = path.resolve(__dirname, '../../chrome-extension/src');
    for (const rel of ['bridge-auth.ts', 'background.ts', 'panel/App.tsx', 'content/inspector.ts', 'content/fiber-hook.ts']) {
      const content = fs.readFileSync(path.join(extSrcRoot, rel), 'utf8');
      assert.ok(!/\blocalStorage\s*(?:\.[A-Za-z_$]|\[)/.test(content), `${rel} must never access localStorage`);
      assert.ok(!content.includes('?token='), `${rel} must never put tokens in URLs`);
    }
    const inspectorSource = fs.readFileSync(path.join(extSrcRoot, 'content/inspector.ts'), 'utf8');
    assert.ok(!inspectorSource.includes('uiBridgeAuthSession') && !inspectorSource.includes('PAIR_BRIDGE'));
    console.log('   ✅ Sender validation and storage/content-script isolation passed.');

    // Start live authenticated bridge server
    authManager.initialize(0);
    const pairingCode = fs.readFileSync(authManager.getPairingFilePath(), 'utf8').trim();
    secrets.push(pairingCode);

    server = startBridgeServer({
      port: 0,
      host: '127.0.0.1',
      wsServerInstance: wsInstance,
      authManager,
    });
    await new Promise<void>((resolve, reject) => {
      if (server!.listening) return resolve();
      server!.once('listening', () => resolve());
      server!.once('error', reject);
    });
    const port = (server.address() as any).port;
    const httpUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    // 2. Startup hydration ordering + TRUSTED_CONTEXTS + expired-token hydration cleanup
    console.log('2. Testing startup hydration promise, TRUSTED_CONTEXTS, and expired session cleanup...');
    const expiredStorage = createMockSessionStorage(25);
    expiredStorage.store[AUTH_SESSION_STORAGE_KEY] = {
      token: 'expired_stored_token_placeholder_with_sufficient_length_1234',
      sessionId: 'ext_sess_old',
      expiresAt: clock - 1000,
      absoluteExpiresAt: clock + 10_000,
    };
    const expiredWsCount = { count: 0 };
    const expiredClient = new BridgeAuthClient({
      wsUrl,
      httpUrl,
      extensionId: EXT_A_ID,
      sessionStorage: expiredStorage,
      fetchImpl: createOriginFetch(EXT_A_ORIGIN),
      createWebSocket: createNodeWsFactory(EXT_A_ORIGIN, undefined, expiredWsCount),
      now: () => clock,
    });
    await expiredClient.connect(); // must wait for async hydration and NOT connect!
    assert.deepStrictEqual(expiredStorage.accessLevels, ['TRUSTED_CONTEXTS']);
    assert.strictEqual(expiredStorage.store[AUTH_SESSION_STORAGE_KEY], undefined, 'Expired session must be cleared on hydration');
    assert.strictEqual(expiredWsCount.count, 0, 'Must never open WebSocket with expired hydrated token');
    assert.strictEqual(expiredClient.getPublicStatus().state, 'pairing_required');
    expiredClient.dispose();
    console.log('   ✅ Startup hydration, TRUSTED_CONTEXTS, and expired cleanup passed.');

    // 3. Pairing failure (403 disallowed extension ID, 401 wrong code) -> stops reconnect loops
    console.log('3. Testing pairing failures (403 disallowed extension, 401 wrong code)...');
    const badExtStorage = createMockSessionStorage();
    const badExtWsCount = { count: 0 };
    const badExtClient = new BridgeAuthClient({
      wsUrl,
      httpUrl,
      extensionId: EXT_B_ID,
      sessionStorage: badExtStorage,
      fetchImpl: createOriginFetch(EXT_B_ORIGIN),
      createWebSocket: createNodeWsFactory(EXT_B_ORIGIN, undefined, badExtWsCount),
      now: () => clock,
    });
    const forbiddenPair = await badExtClient.pair(pairingCode);
    assert.strictEqual(forbiddenPair.success, false);
    assert.strictEqual(badExtClient.getPublicStatus().state, 'auth_error');
    assert.strictEqual(badExtClient.isReconnectSuppressed(), true);
    await badExtClient.tickHeartbeat();
    assert.strictEqual(badExtWsCount.count, 0, 'Heartbeat must not reconnect after 403 pairing failure');
    badExtClient.dispose();

    const sessionStorage = createMockSessionStorage(15);
    const wsUrlsOpened: string[] = [];
    const wsOpenCounter = { count: 0 };
    const receivedProtocolMessages: WebSocketMessage[] = [];
    const client = new BridgeAuthClient({
      wsUrl,
      httpUrl,
      extensionId: EXT_A_ID,
      sessionStorage,
      fetchImpl: createOriginFetch(EXT_A_ORIGIN),
      createWebSocket: createNodeWsFactory(EXT_A_ORIGIN, wsUrlsOpened, wsOpenCounter),
      onStatusChange: (s) => statusHistory.push(s),
      onProtocolMessage: (m) => receivedProtocolMessages.push(m),
      now: () => clock,
      baseReconnectDelayMs: 40,
      maxReconnectDelayMs: 80,
    });

    const wrongCodeRes = await client.pair('wrong-pairing-code');
    assert.strictEqual(wrongCodeRes.success, false);
    assert.strictEqual(client.getPublicStatus().state, 'auth_error');
    assert.strictEqual(client.isReconnectSuppressed(), true);
    await client.tickHeartbeat();
    assert.strictEqual(wsOpenCounter.count, 0, 'Heartbeat must not open socket after 401 pairing failure');
    console.log('   ✅ Pairing 403/401 failures and reconnect suppression passed.');

    // 4. Pairing success -> chrome.storage.session -> WS first-frame AUTH -> Mode B workflows
    console.log('4. Testing pairing success, WS first-frame AUTH, and Mode B extension workflows...');
    const pairOk = await client.pair(pairingCode);
    assert.strictEqual(pairOk.success, true);
    assert.ok(!('token' in pairOk), 'pair() return payload must never expose raw token to popup');
    assert.ok(!('token' in pairOk.status), 'Public authStatus must never expose raw token');

    const storedAfterPair = sessionStorage.store[AUTH_SESSION_STORAGE_KEY];
    assert.ok(storedAfterPair?.token && storedAfterPair.token.length >= 32);
    secrets.push(storedAfterPair.token);

    await waitUntil(() => client.getPublicStatus().state === 'connected');
    assert.strictEqual(wsUrlsOpened.every((u) => !u.includes('token') && !u.includes('?')), true);

    // Existing workflows after authentication: ELEMENT_SELECTED, ANALYSIS_REQUEST, STAGE_TASK, VERIFY
    assert.strictEqual(
      client.sendProtocolMessage({ type: 'ELEMENT_SELECTED', payload: sampleElement, timestamp: clock }),
      true
    );
    await waitUntil(() => receivedProtocolMessages.some((m) => m.type === 'ELEMENT_SELECTED'));

    assert.strictEqual(
      client.sendProtocolMessage({
        type: 'ANALYSIS_REQUEST',
        payload: { elementData: sampleElement, userProblemDescription: 'Zero contrast CTA button' },
        timestamp: clock,
      }),
      true
    );
    await waitUntil(() => receivedProtocolMessages.some((m) => m.type === 'ANALYSIS_RESULT'));
    const analysisMsg = receivedProtocolMessages.find((m) => m.type === 'ANALYSIS_RESULT')!;
    const generatedPrompt = analysisMsg.payload as any;
    assert.ok(generatedPrompt.fullPromptText?.includes('### TARGET'));

    // Authenticated HTTP POST /api/stage-task
    wsServer.setLatestElement(sampleElement);
    const stageRes = await client.authenticatedPost('/api/stage-task', {
      element: sampleElement,
      prompt: { ...generatedPrompt, elementId: sampleElement.id, pageSessionId: sampleElement.pageSessionId },
      pageSessionId: sampleElement.pageSessionId,
    });
    assert.strictEqual(stageRes.ok, true, `Expected /api/stage-task to succeed, got: ${stageRes.error}`);
    assert.strictEqual(stageRes.data.success, true);

    // Authenticated HTTP POST /api/verify/compare
    const verifyHttpRes = await client.authenticatedPost('/api/verify/compare', {
      beforeElement: sampleElement,
      afterElement: {
        ...sampleElement,
        id: 'el-ext-auth-after',
        styles: { ...sampleElement.styles, backgroundColor: 'rgb(79, 70, 229)' },
      },
    });
    assert.strictEqual(verifyHttpRes.ok, true);
    assert.strictEqual(verifyHttpRes.data.report.hasDetectedChanges, true);
    console.log('   ✅ Pairing, WS first-frame AUTH, Mode B analysis, staging, and verification passed.');

    // 5. Service-worker restart hydration + proactive silent rotation on heartbeat
    console.log('5. Testing MV3 service-worker restart hydration & proactive silent rotation...');
    client.dispose();
    const sw2WsCount = { count: 0 };
    const sw2Client = new BridgeAuthClient({
      wsUrl,
      httpUrl,
      extensionId: EXT_A_ID,
      sessionStorage, // same chrome.storage.session surviving SW sleep/wake
      fetchImpl: createOriginFetch(EXT_A_ORIGIN),
      createWebSocket: createNodeWsFactory(EXT_A_ORIGIN, undefined, sw2WsCount),
      onStatusChange: (s) => statusHistory.push(s),
      now: () => clock,
      baseReconnectDelayMs: 40,
      maxReconnectDelayMs: 80,
    });
    await sw2Client.connect();
    await waitUntil(() => sw2Client.getPublicStatus().state === 'connected');
    assert.strictEqual(sw2WsCount.count, 1, 'SW wake should hydrate from chrome.storage.session and connect once');

    // Advance clock to within 10 minutes of expiry -> tickHeartbeat silently rotates token!
    const oldToken = sessionStorage.store[AUTH_SESSION_STORAGE_KEY].token;
    clock = storedAfterPair.expiresAt - 10 * 60 * 1000;
    await sw2Client.tickHeartbeat();
    const rotatedToken = sessionStorage.store[AUTH_SESSION_STORAGE_KEY].token;
    secrets.push(rotatedToken);
    assert.notStrictEqual(rotatedToken, oldToken, 'Proactive heartbeat rotation must issue and persist new token');
    assert.strictEqual(sw2Client.getPublicStatus().state, 'connected');
    console.log('   ✅ MV3 SW hydration and proactive silent rotation passed.');

    // 6. WS 4401 revocation stops reconnect loop (heartbeat interval MUST NOT override!)
    console.log('6. Testing WS 4401 revocation, credential wipe, and halted reconnect loop...');
    authManager.revokeSession(storedAfterPair.sessionId);
    const opensBeforeRevoke = sw2WsCount.count;
    await sw2Client.tickHeartbeat(); // triggers HEARTBEAT on revoked socket -> server closes 4401!
    await waitUntil(() => sw2Client.getPublicStatus().state === 'auth_error');
    assert.strictEqual(sessionStorage.store[AUTH_SESSION_STORAGE_KEY], undefined, '4401 must clear chrome.storage.session');
    assert.strictEqual(sw2Client.isReconnectSuppressed(), true);

    // Calling tickHeartbeat repeatedly must NOT open new sockets!
    await sw2Client.tickHeartbeat();
    await sw2Client.tickHeartbeat();
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(
      sw2WsCount.count,
      opensBeforeRevoke,
      '5-second heartbeat / backoff must NEVER reconnect after 4401 auth failure'
    );
    sw2Client.dispose();
    console.log('   ✅ WS 4401 credential wipe and reconnect halt passed.');

    // 7. HTTP 401, HTTP 403, and WS 4403 handling + transient 1006 controlled reconnect
    console.log('7. Testing HTTP 401/403, WS 4403, and transient 1006 controlled backoff...');
    // Re-issue a fresh pairing code via a second server instance to test HTTP 401/403 & transient reconnect
    const authDir2 = path.join(tempRoot, 'ext-auth-2');
    const authMgr2 = new BridgeAuthManager({
      authDir: authDir2,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      host: '127.0.0.1',
      port: 0,
      now: () => clock,
      enableTimers: false,
    });
    const ws2 = new UIBridgeWebSocketServer();
    let server2: http.Server | null = null;
    try {
      authMgr2.initialize(0);
      const code2 = fs.readFileSync(authMgr2.getPairingFilePath(), 'utf8').trim();
      secrets.push(code2);
      server2 = startBridgeServer({
        port: 0,
        host: '127.0.0.1',
        wsServerInstance: ws2,
        authManager: authMgr2,
      });
      await new Promise<void>((resolve, reject) => {
        if (server2!.listening) return resolve();
        server2!.once('listening', () => resolve());
        server2!.once('error', reject);
      });
      const port2 = (server2.address() as any).port;

      const store2 = createMockSessionStorage();
      const counter2 = { count: 0 };
      const client2 = new BridgeAuthClient({
        wsUrl: `ws://127.0.0.1:${port2}/ws`,
        httpUrl: `http://127.0.0.1:${port2}`,
        extensionId: EXT_A_ID,
        sessionStorage: store2,
        fetchImpl: createOriginFetch(EXT_A_ORIGIN),
        createWebSocket: createNodeWsFactory(EXT_A_ORIGIN, undefined, counter2),
        onStatusChange: (s) => statusHistory.push(s),
        now: () => clock,
        baseReconnectDelayMs: 30,
        maxReconnectDelayMs: 60,
      });
      const p2 = await client2.pair(code2);
      assert.strictEqual(p2.success, true);
      const sess2 = store2.store[AUTH_SESSION_STORAGE_KEY];
      secrets.push(sess2.token);
      await waitUntil(() => client2.getPublicStatus().state === 'connected');

      // Transient disconnect (simulate server dropping socket without 4401/4403 -> client reconnects!)
      const opensBeforeDrop = counter2.count;
      for (const sock of ((ws2 as any).wss?.clients || [])) {
        sock.terminate();
      }
      await waitUntil(() => counter2.count > opensBeforeDrop && client2.getPublicStatus().state === 'connected');

      // HTTP 401 on authenticatedPost after revocation wipes credentials & suppresses reconnects
      authMgr2.revokeSession(sess2.sessionId);
      const opensBefore401 = counter2.count;
      const http401Res = await client2.authenticatedPost('/api/stage-task', { element: sampleElement });
      assert.strictEqual(http401Res.ok, false);
      assert.strictEqual(http401Res.status, 401);
      assert.strictEqual(client2.getPublicStatus().state, 'auth_error');
      assert.strictEqual(store2.store[AUTH_SESSION_STORAGE_KEY], undefined);
      assert.strictEqual(client2.isReconnectSuppressed(), true);
      await client2.tickHeartbeat();
      await new Promise((r) => setTimeout(r, 80));
      assert.strictEqual(counter2.count, opensBefore401, 'Must not reconnect after HTTP 401');
      client2.dispose();

      // Synthetic WS 4403 & HTTP 403 handling verification
      const store403 = createMockSessionStorage();
      store403.store[AUTH_SESSION_STORAGE_KEY] = {
        token: 'valid_looking_token_for_403_test_with_at_least_32_chars_1234',
        sessionId: 'ext_sess_403',
        expiresAt: clock + 60_000,
        absoluteExpiresAt: clock + 120_000,
      };
      let mockSockRef: WebSocketLike | null = null;
      const counter403 = { count: 0 };
      const client403 = new BridgeAuthClient({
        wsUrl: 'ws://127.0.0.1:49152/ws',
        httpUrl: 'http://127.0.0.1:49152',
        extensionId: EXT_A_ID,
        sessionStorage: store403,
        fetchImpl: async () => new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
        createWebSocket: () => {
          counter403.count += 1;
          mockSockRef = {
            readyState: 1,
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            send: () => {},
            close: () => {},
          };
          return mockSockRef;
        },
        now: () => clock,
      });
      await client403.connect();
      assert.strictEqual(counter403.count, 1);
      mockSockRef!.onclose?.({ code: 4403, reason: 'Forbidden' });
      await waitUntil(() => client403.getPublicStatus().state === 'auth_error');
      assert.strictEqual(store403.store[AUTH_SESSION_STORAGE_KEY], undefined, 'WS 4403 must clear chrome.storage.session');
      assert.strictEqual(client403.isReconnectSuppressed(), true);
      await client403.tickHeartbeat();
      assert.strictEqual(counter403.count, 1, 'Must not reconnect after WS 4403');

      // HTTP 403 test
      store403.store[AUTH_SESSION_STORAGE_KEY] = {
        token: 'valid_looking_token_for_http_403_test_with_32_plus_chars_123',
        sessionId: 'ext_sess_http_403',
        expiresAt: clock + 60_000,
        absoluteExpiresAt: clock + 120_000,
      };
      const clientHttp403 = new BridgeAuthClient({
        wsUrl: 'ws://127.0.0.1:49152/ws',
        httpUrl: 'http://127.0.0.1:49152',
        extensionId: EXT_A_ID,
        sessionStorage: store403,
        fetchImpl: async () => new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
        createWebSocket: () => mockSockRef!,
        now: () => clock,
      });
      const res403 = await clientHttp403.authenticatedPost('/api/stage-task', {});
      assert.strictEqual(res403.status, 403);
      assert.strictEqual(clientHttp403.getPublicStatus().state, 'auth_error');
      assert.strictEqual(store403.store[AUTH_SESSION_STORAGE_KEY], undefined, 'HTTP 403 must clear chrome.storage.session');
      assert.strictEqual(clientHttp403.isReconnectSuppressed(), true);
      client403.dispose();
      clientHttp403.dispose();
    } finally {
      await closeServer(server2);
      ws2.closeServer();
      authMgr2.dispose();
    }
    console.log('   ✅ Transient 1006 reconnect and HTTP 401/403 + WS 4403 auth-failure handling passed.');

    // 8. Zero token leakage across status updates, protocol messages, and logs
    console.log('8. Verifying zero credential leakage across status updates, messages, and logs...');
    const serialized = JSON.stringify({ statusHistory, receivedProtocolMessages }) + '\n' + capturedLogs.join('\n');
    for (const secret of secrets) {
      assert.ok(!serialized.includes(secret), 'No token or pairing code may ever leak into status, messages, or logs');
    }
    console.log('   ✅ Zero secrets found in status updates, protocol messages, or logs.');
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;

    await closeServer(server);
    wsInstance.closeServer();
    authManager.dispose();
    wsServer.setLatestElement(null as any);
    wsServer.setLatestPrompt(null as any);
    wsServer.clearStagedTask();
    (verificationEngine as any).baselineElement = null;
    (verificationEngine as any).latestReport = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(fakeRepoRoot, { recursive: true, force: true });
  }

  console.log('\n🎉 ALL SR-2 STAGE 5 CHROME EXTENSION AUTH & RECOVERY TESTS PASSED!\n');
}

runExtensionAuthTests().catch((err) => {
  console.error('❌ SR-2 Stage 5 extension auth test failed:', err);
  process.exitCode = 1;
});
