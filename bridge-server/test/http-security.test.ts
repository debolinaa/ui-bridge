import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { BridgeAuthManager, readMcpAuthFile } from '../src/auth.js';
import { startBridgeServer } from '../src/index.js';
import { UIBridgeWebSocketServer, wsServer } from '../src/ws-server.js';
import { verificationEngine } from '../src/verification.js';
import { SelectedElement } from '../src/types/index.js';

const EXT_A_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EXT_B_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const EXT_A_ORIGIN = `chrome-extension://${EXT_A_ID}`;
const EXT_B_ORIGIN = `chrome-extension://${EXT_B_ID}`;

interface HttpResponseResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: any;
}

function httpRequest(options: {
  host?: string;
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<HttpResponseResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: options.host ?? '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
        agent: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let json: any = null;
          try {
            json = body ? JSON.parse(body) : null;
          } catch {
            json = null;
          }
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json,
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function closeServer(server: http.Server | null): Promise<void> {
  if (!server || !server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}

const sampleElement: SelectedElement = {
  id: 'el-http-sec-1',
  timestamp: Date.now(),
  pageSessionId: 'sess_http_sec_1',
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

async function runHttpSecurityTests() {
  console.log('🛡️ Starting SR-2 Stage 2 HTTP Security Integration Tests...\n');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-http-sec-'));
  const fakeRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-http-repo-'));

  const capturedLogs: string[] = [];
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

  let clock = 1_750_000_000_000;
  const authDir = path.join(tempRoot, 'main-auth');
  const authManager = new BridgeAuthManager({
    authDir,
    projectRoot: fakeRepoRoot,
    allowedExtensionIds: [EXT_A_ID, EXT_B_ID],
    host: '127.0.0.1',
    port: 0,
    pairingTtlMs: 5 * 60 * 1000,
    sessionTtlMs: 2 * 60 * 60 * 1000,
    sessionMaxLifetimeMs: 12 * 60 * 60 * 1000,
    sessionRotationGraceMs: 30 * 1000,
    mcpTokenTtlMs: 4 * 60 * 60 * 1000,
    now: () => clock,
    enableTimers: false,
  });
  const wsInstance = new UIBridgeWebSocketServer();

  let server: http.Server | null = null;
  const sensitiveSecrets: string[] = [];

  try {
    authManager.initialize(0);
    const pairingCode = fs.readFileSync(authManager.getPairingFilePath(), 'utf8').trim();
    const mcpAuth = readMcpAuthFile(authDir, { projectRoot: fakeRepoRoot });
    assert.ok(mcpAuth);
    const mcpToken = mcpAuth.payload.token;
    sensitiveSecrets.push(pairingCode, mcpToken);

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

    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const port = address.port;

    // Reset shared singleton stores cleanly before tests
    wsServer.setLatestElement(null as any);
    wsServer.setLatestPrompt(null as any);
    wsServer.clearStagedTask();
    (verificationEngine as any).baselineElement = null;
    (verificationEngine as any).latestReport = null;

    // 1. Minimal unauthenticated /health + Host DNS-rebinding & Origin checks
    console.log('1. Testing GET /health, Host validation (DNS rebinding), and strict Origin/CORS...');
    const healthIpv4 = await httpRequest({ port, method: 'GET', path: '/health' });
    assert.strictEqual(healthIpv4.statusCode, 200);
    assert.deepStrictEqual(healthIpv4.json, { status: 'ok', service: 'ui-bridge-server' });
    assert.strictEqual(healthIpv4.headers['x-powered-by'], undefined);
    assert.strictEqual(healthIpv4.headers['access-control-allow-origin'], undefined);

    const healthLocalhost = await httpRequest({
      port,
      method: 'GET',
      path: '/health',
      headers: { Host: `localhost:${port}` },
    });
    assert.strictEqual(healthLocalhost.statusCode, 200);

    const dnsRebind = await httpRequest({
      port,
      method: 'GET',
      path: '/health',
      headers: { Host: `attacker.example:${port}` },
    });
    assert.strictEqual(dnsRebind.statusCode, 403);

    for (const badOrigin of [
      'https://evil.example',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'null',
      'chrome-extension://cccccccccccccccccccccccccccccccc',
    ]) {
      const badOriginRes = await httpRequest({
        port,
        method: 'GET',
        path: '/health',
        headers: { Origin: badOrigin },
      });
      assert.strictEqual(badOriginRes.statusCode, 403, `Disallowed Origin ${badOrigin} must get 403`);
      assert.strictEqual(badOriginRes.headers['access-control-allow-origin'], undefined);

      const badPreflight = await httpRequest({
        port,
        method: 'OPTIONS',
        path: '/api/stage-task',
        headers: { Origin: badOrigin },
      });
      assert.strictEqual(badPreflight.statusCode, 403);
      assert.strictEqual(badPreflight.headers['access-control-allow-origin'], undefined);
    }

    const goodPreflight = await httpRequest({
      port,
      method: 'OPTIONS',
      path: '/api/stage-task',
      headers: { Origin: EXT_A_ORIGIN },
    });
    assert.strictEqual(goodPreflight.statusCode, 204);
    assert.strictEqual(goodPreflight.headers['access-control-allow-origin'], EXT_A_ORIGIN);
    assert.notStrictEqual(goodPreflight.headers['access-control-allow-origin'], '*');
    console.log('   ✅ /health, DNS-rebinding Host check, and explicit CORS allowlist passed.');

    // 2. Query-string credentials rejected
    console.log('2. Testing query-string credential rejection...');
    const queryTokenRes = await httpRequest({
      port,
      method: 'GET',
      path: `/api/latest-context?token=${encodeURIComponent(mcpToken)}`,
    });
    assert.strictEqual(queryTokenRes.statusCode, 401);
    assert.ok(!queryTokenRes.body.includes(mcpToken));

    const queryPairRes = await httpRequest({
      port,
      method: 'POST',
      path: `/api/auth/pair?pairingCode=${encodeURIComponent(pairingCode)}`,
      headers: { Origin: EXT_A_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode }),
    });
    assert.strictEqual(queryPairRes.statusCode, 401);
    console.log('   ✅ Query-string credential rejection passed.');

    // 3. Every protected route with missing & invalid tokens (and no state mutation!)
    console.log('3. Testing every protected route with missing/invalid tokens and zero state mutation...');
    const protectedRoutes: Array<{ method: string; path: string; body?: string }> = [
      { method: 'POST', path: '/api/inspect', body: JSON.stringify(sampleElement) },
      { method: 'GET', path: '/api/latest-context' },
      { method: 'POST', path: '/api/analyze', body: JSON.stringify({ elementData: sampleElement, userProblemDescription: 'test' }) },
      { method: 'POST', path: '/api/snapshot', body: JSON.stringify({ id: 's1', label: 'before' }) },
      { method: 'GET', path: '/api/snapshot/compare' },
      { method: 'POST', path: '/api/verify/baseline', body: JSON.stringify({ element: sampleElement }) },
      { method: 'POST', path: '/api/verify/compare', body: JSON.stringify({ beforeElement: sampleElement, afterElement: sampleElement }) },
      { method: 'GET', path: '/api/verify/latest' },
      { method: 'POST', path: '/api/stage-task', body: JSON.stringify({ element: sampleElement }) },
      { method: 'GET', path: '/api/staged-task' },
      { method: 'DELETE', path: '/api/staged-task' },
      { method: 'POST', path: '/api/auth/rotate', body: '{}' },
    ];

    for (const route of protectedRoutes) {
      const noTokenRes = await httpRequest({
        port,
        method: route.method,
        path: route.path,
        headers: route.body ? { 'Content-Type': 'application/json' } : undefined,
        body: route.body,
      });
      assert.strictEqual(noTokenRes.statusCode, 401, `${route.method} ${route.path} without token must return 401`);

      const badTokenRes = await httpRequest({
        port,
        method: route.method,
        path: route.path,
        headers: {
          Authorization: 'Bearer invalid-token-value',
          ...(route.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: route.body,
      });
      assert.strictEqual(badTokenRes.statusCode, 401, `${route.method} ${route.path} with invalid token must return 401`);
    }

    assert.strictEqual(wsServer.getLatestElement(), null, 'Rejected requests must not mutate latestElement');
    assert.strictEqual(wsServer.getLatestPrompt(), null, 'Rejected requests must not mutate latestPrompt');
    assert.strictEqual(wsServer.getLatestStagedTask(), null, 'Rejected requests must not mutate stagedTask');
    assert.strictEqual(verificationEngine.getBaseline(), null, 'Rejected requests must not mutate baseline');
    console.log('   ✅ All 12 protected routes rejected missing/invalid tokens without mutating state.');

    // 4. MCP token scope enforcement (read-only MCP succeeds; all write/non-MCP rejected 403)
    console.log('4. Testing MCP token read-only scope vs extension write prohibition...');
    for (const mcpAllowedPath of ['/api/latest-context', '/api/staged-task', '/api/verify/latest']) {
      const res = await httpRequest({
        port,
        method: 'GET',
        path: mcpAllowedPath,
        headers: { Authorization: `Bearer ${mcpToken}` },
      });
      assert.strictEqual(res.statusCode, 200, `MCP token must be allowed on GET ${mcpAllowedPath}`);

      // MCP token presented with a browser Origin header must be rejected
      const browserOriginMcp = await httpRequest({
        port,
        method: 'GET',
        path: mcpAllowedPath,
        headers: { Authorization: `Bearer ${mcpToken}`, Origin: EXT_A_ORIGIN },
      });
      assert.strictEqual(browserOriginMcp.statusCode, 403, 'MCP token must not be usable with browser Origin');
    }

    const mcpForbiddenRoutes: Array<{ method: string; path: string; body?: string }> = [
      { method: 'POST', path: '/api/inspect', body: JSON.stringify(sampleElement) },
      { method: 'POST', path: '/api/analyze', body: JSON.stringify({ elementData: sampleElement, userProblemDescription: 'test' }) },
      { method: 'POST', path: '/api/snapshot', body: JSON.stringify({ id: 's1', label: 'before' }) },
      { method: 'GET', path: '/api/snapshot/compare' },
      { method: 'POST', path: '/api/verify/baseline', body: JSON.stringify({ element: sampleElement }) },
      { method: 'POST', path: '/api/verify/compare', body: JSON.stringify({ beforeElement: sampleElement, afterElement: sampleElement }) },
      { method: 'POST', path: '/api/stage-task', body: JSON.stringify({ element: sampleElement }) },
      { method: 'DELETE', path: '/api/staged-task' },
      { method: 'POST', path: '/api/auth/rotate', body: '{}' },
    ];
    for (const route of mcpForbiddenRoutes) {
      const res = await httpRequest({
        port,
        method: route.method,
        path: route.path,
        headers: {
          Authorization: `Bearer ${mcpToken}`,
          ...(route.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: route.body,
      });
      assert.strictEqual(res.statusCode, 403, `MCP token must be forbidden (403) on ${route.method} ${route.path}`);
    }
    assert.strictEqual(wsServer.getLatestElement(), null, 'Rejected MCP writes must not mutate server state');
    console.log('   ✅ MCP token strictly enforced as read-only.');

    // 5. Pairing over HTTP: missing/bad Origin, non-JSON 415, success, replay rejection
    console.log('5. Testing POST /api/auth/pair over HTTP...');
    const pairNoOrigin = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode }),
    });
    assert.strictEqual(pairNoOrigin.statusCode, 403);

    const pairBadContentType = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/pair',
      headers: { Origin: EXT_A_ORIGIN, 'Content-Type': 'text/plain' },
      body: pairingCode,
    });
    assert.strictEqual(pairBadContentType.statusCode, 415);

    const pairSuccess = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/pair',
      headers: { Origin: EXT_A_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode }),
    });
    assert.strictEqual(pairSuccess.statusCode, 200);
    assert.strictEqual(pairSuccess.headers['cache-control'], 'no-store');
    assert.strictEqual(pairSuccess.json.success, true);
    const t1 = pairSuccess.json.token as string;
    assert.ok(t1 && t1.length >= 32);
    sensitiveSecrets.push(t1);
    assert.strictEqual(fs.existsSync(authManager.getPairingFilePath()), false);

    // Replay with same pairing code fails uniformly with 401
    const pairReplay = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/pair',
      headers: { Origin: EXT_A_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode }),
    });
    assert.strictEqual(pairReplay.statusCode, 401);
    assert.deepStrictEqual(pairReplay.json, { error: 'Unauthorized' });
    console.log('   ✅ HTTP pairing, single-use replay rejection, and Content-Type checks passed.');

    // 6. Valid extension workflows + cross-extension Origin binding + 415/413/400 checks
    console.log('6. Testing authenticated extension workflows, Origin binding, 415, 413, and 400...');
    const crossOriginAttempt = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Origin: EXT_B_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sampleElement),
    });
    assert.strictEqual(crossOriginAttempt.statusCode, 403, 'Token bound to EXT_A must be rejected from EXT_B');

    const missingOriginExtAttempt = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sampleElement),
    });
    assert.strictEqual(missingOriginExtAttempt.statusCode, 403, 'Extension token requires matching Origin header');

    const nonJsonPost = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'foo=bar',
    });
    assert.strictEqual(nonJsonPost.statusCode, 415);

    const malformedJson = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: '{invalid-json',
    });
    assert.strictEqual(malformedJson.statusCode, 400);

    const oversizedBody = JSON.stringify({ padding: 'x'.repeat(300 * 1024) });
    const oversizedRes = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: oversizedBody,
    });
    assert.strictEqual(oversizedRes.statusCode, 413, 'Payloads over 256kb must return 413');

    // Full valid Mode B flow over authenticated HTTP
    const inspectOk = await httpRequest({
      port,
      method: 'POST',
      path: '/api/inspect',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sampleElement),
    });
    assert.strictEqual(inspectOk.statusCode, 200);
    assert.strictEqual(inspectOk.json.success, true);

    const analyzeOk = await httpRequest({
      port,
      method: 'POST',
      path: '/api/analyze',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        elementData: sampleElement,
        userProblemDescription: 'White text on light gray button',
      }),
    });
    assert.strictEqual(analyzeOk.statusCode, 200);
    assert.ok(analyzeOk.json.prompt?.fullPromptText?.includes('### TARGET'));

    const stageOk = await httpRequest({
      port,
      method: 'POST',
      path: '/api/stage-task',
      headers: {
        Origin: EXT_A_ORIGIN,
        Authorization: `Bearer ${t1}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        element: sampleElement,
        prompt: { ...analyzeOk.json.prompt, elementId: sampleElement.id, pageSessionId: sampleElement.pageSessionId },
        pageSessionId: sampleElement.pageSessionId,
      }),
    });
    assert.strictEqual(stageOk.statusCode, 200);
    assert.strictEqual(stageOk.json.success, true);

    // MCP read-only retrieval sees the newly staged task
    const mcpReadStaged = await httpRequest({
      port,
      method: 'GET',
      path: '/api/staged-task',
      headers: { Authorization: `Bearer ${mcpToken}` },
    });
    assert.strictEqual(mcpReadStaged.statusCode, 200);
    assert.strictEqual(mcpReadStaged.json.hasStagedTask, true);

    const deleteStagedOk = await httpRequest({
      port,
      method: 'DELETE',
      path: '/api/staged-task',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}` },
    });
    assert.strictEqual(deleteStagedOk.statusCode, 200);
    console.log('   ✅ Extension Mode B flow, Origin binding, 415/400/413, and MCP read parity passed.');

    // 7. Serialized HTTP rotation, concurrent rotation, grace window, and expiry
    console.log('7. Testing POST /api/auth/rotate, concurrent rotation, grace window, and expiry...');
    const [rotA, rotB] = await Promise.all([
      httpRequest({
        port,
        method: 'POST',
        path: '/api/auth/rotate',
        headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}`, 'Content-Type': 'application/json' },
        body: '{}',
      }),
      httpRequest({
        port,
        method: 'POST',
        path: '/api/auth/rotate',
        headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}`, 'Content-Type': 'application/json' },
        body: '{}',
      }),
    ]);
    const rotStatuses = [rotA.statusCode, rotB.statusCode].sort();
    assert.deepStrictEqual(rotStatuses, [200, 401], 'Concurrent rotation must allow exactly one 200 and one 401');
    const rotWinner = rotA.statusCode === 200 ? rotA : rotB;
    const t2 = rotWinner.json.token as string;
    sensitiveSecrets.push(t2);
    assert.notStrictEqual(t2, t1);

    // Within 30s grace window: T1 works for GET /api/latest-context, rejected on /api/auth/rotate
    clock += 15_000;
    const t1GraceGet = await httpRequest({
      port,
      method: 'GET',
      path: '/api/latest-context',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}` },
    });
    assert.strictEqual(t1GraceGet.statusCode, 200);

    const t1GraceRotate = await httpRequest({
      port,
      method: 'POST',
      path: '/api/auth/rotate',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.strictEqual(t1GraceRotate.statusCode, 401);

    // After 30s grace window: T1 rejected, T2 still valid
    clock += 16_000;
    const t1AfterGrace = await httpRequest({
      port,
      method: 'GET',
      path: '/api/latest-context',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t1}` },
    });
    assert.strictEqual(t1AfterGrace.statusCode, 401);

    const t2StillValid = await httpRequest({
      port,
      method: 'GET',
      path: '/api/latest-context',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t2}` },
    });
    assert.strictEqual(t2StillValid.statusCode, 200);

    // After T2 expiry: T2 rejected with 401
    clock = rotWinner.json.expiresAt + 1;
    const t2Expired = await httpRequest({
      port,
      method: 'GET',
      path: '/api/latest-context',
      headers: { Origin: EXT_A_ORIGIN, Authorization: `Bearer ${t2}` },
    });
    assert.strictEqual(t2Expired.statusCode, 401);
    console.log('   ✅ Serialized HTTP rotation, grace window, and expiry enforcement passed.');

    // 8. Expired pairing over HTTP + Rate limiting (429 + Retry-After)
    console.log('8. Testing expired pairing over HTTP and 429 rate limiting...');
    let rlClock = 1_800_000_000_000;
    const rlAuthDir = path.join(tempRoot, 'rl-auth');
    const rlAuthMgr = new BridgeAuthManager({
      authDir: rlAuthDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      host: '127.0.0.1',
      port: 0,
      pairingTtlMs: 5_000,
      now: () => rlClock,
      enableTimers: false,
    });
    const rlWs = new UIBridgeWebSocketServer();
    let rlServer: http.Server | null = null;
    try {
      rlAuthMgr.initialize(0);
      const expiringCode = fs.readFileSync(rlAuthMgr.getPairingFilePath(), 'utf8').trim();
      sensitiveSecrets.push(expiringCode);

      rlServer = startBridgeServer({
        port: 0,
        host: '127.0.0.1',
        wsServerInstance: rlWs,
        authManager: rlAuthMgr,
        rateLimitOverrides: {
          general: { maxRequests: 2, windowMs: 60_000 },
          pair: { maxRequests: 2, windowMs: 60_000 },
          now: () => rlClock,
        },
      });
      await new Promise<void>((resolve, reject) => {
        if (rlServer!.listening) return resolve();
        rlServer!.once('listening', () => resolve());
        rlServer!.once('error', reject);
      });
      const rlPort = (rlServer.address() as any).port;

      // Advance past 5s pairing TTL -> 401
      rlClock += 6_000;
      const expiredPairRes = await httpRequest({
        port: rlPort,
        method: 'POST',
        path: '/api/auth/pair',
        headers: { Origin: EXT_A_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: expiringCode }),
      });
      assert.strictEqual(expiredPairRes.statusCode, 401);

      // Exhaust general rate limit (max 2) -> 3rd gets 429 + Retry-After
      assert.strictEqual((await httpRequest({ port: rlPort, method: 'GET', path: '/health' })).statusCode, 200);
      assert.strictEqual((await httpRequest({ port: rlPort, method: 'GET', path: '/health' })).statusCode, 200);
      const rateLimited = await httpRequest({ port: rlPort, method: 'GET', path: '/health' });
      assert.strictEqual(rateLimited.statusCode, 429);
      assert.ok(Number(rateLimited.headers['retry-after']) >= 1, '429 response must include Retry-After');
    } finally {
      await closeServer(rlServer);
      rlWs.closeServer();
      rlAuthMgr.dispose();
    }
    console.log('   ✅ Expired pairing and 429 rate limiting passed.');

    // 9. Verify ZERO credential leakage in captured server logs
    console.log('9. Checking logs for zero credential leakage...');
    const allLogsJoined = capturedLogs.join('\n');
    for (const secret of sensitiveSecrets) {
      assert.ok(
        !allLogsJoined.includes(secret),
        'Sensitive credential must NEVER appear in server logs'
      );
    }
    console.log('   ✅ Zero secrets found in server logs.');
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

  console.log('\n🎉 ALL SR-2 STAGE 2 HTTP SECURITY INTEGRATION TESTS PASSED!\n');
}

runHttpSecurityTests().catch((err) => {
  console.error('❌ SR-2 Stage 2 HTTP security test failed:', err);
  process.exitCode = 1;
});
