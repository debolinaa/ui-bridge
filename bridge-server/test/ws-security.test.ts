import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { WebSocket } from 'ws';
import { BridgeAuthManager, readMcpAuthFile } from '../src/auth.js';
import { startBridgeServer } from '../src/index.js';
import {
  UIBridgeWebSocketServer,
  WS_CLOSE_FORBIDDEN,
  WS_CLOSE_UNAUTHORIZED,
} from '../src/ws-server.js';
import { verificationEngine } from '../src/verification.js';
import { SelectedElement, WebSocketMessage } from '../src/types/index.js';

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

function expectUpgradeRejected(
  url: string,
  headers?: Record<string, string>
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      done(() => resolve(res.statusCode ?? 0));
    });
    ws.once('open', () => {
      ws.terminate();
      done(() => reject(new Error(`Expected upgrade rejection for ${url}, but connection opened`)));
    });
    ws.once('error', () => {
      // ws emits error right after unexpected-response if no listener handles it; ignore once settled
    });
  });
}

interface TrackedSocket {
  ws: WebSocket;
  messages: WebSocketMessage[];
  waitForMessage: (predicate: (msg: WebSocketMessage) => boolean, timeoutMs?: number) => Promise<WebSocketMessage>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
  closeClean: () => Promise<void>;
}

function openTrackedSocket(
  url: string,
  headers?: Record<string, string>
): Promise<TrackedSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages: WebSocketMessage[] = [];
    const waiters: Array<{
      predicate: (msg: WebSocketMessage) => boolean;
      resolve: (msg: WebSocketMessage) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }> = [];

    let closedInfo: { code: number; reason: string } | null = null;
    const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as WebSocketMessage;
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      }
    });

    ws.on('close', (code, reasonBuf) => {
      closedInfo = { code, reason: reasonBuf.toString() };
      while (closeWaiters.length > 0) {
        closeWaiters.shift()!(closedInfo);
      }
    });

    const waitForMessage = (
      predicate: (msg: WebSocketMessage) => boolean,
      timeoutMs: number = 2000
    ): Promise<WebSocketMessage> => {
      const existing = messages.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        waiters.push({ predicate, resolve: res, reject: rej, timer });
      });
    };

    const waitForClose = (timeoutMs: number = 2000): Promise<{ code: number; reason: string }> => {
      if (closedInfo) return Promise.resolve(closedInfo);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WebSocket close')), timeoutMs);
        closeWaiters.push((info) => {
          clearTimeout(timer);
          res(info);
        });
      });
    };

    const closeClean = async (): Promise<void> => {
      if (ws.readyState === WebSocket.CLOSED) return;
      const p = waitForClose(1000).catch(() => ({ code: 1000, reason: '' }));
      ws.close();
      await p;
    };

    ws.once('open', () => {
      resolve({ ws, messages, waitForMessage, waitForClose, closeClean });
    });
    ws.once('error', (err) => {
      reject(err);
    });
  });
}

const sampleElement: SelectedElement = {
  id: 'el-ws-sec-1',
  timestamp: Date.now(),
  pageSessionId: 'sess_ws_sec_1',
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

async function runWsSecurityTests() {
  console.log('🔌 Starting SR-2 Stage 3 WebSocket Security Integration Tests...\n');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-ws-sec-'));
  const fakeRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-ws-repo-'));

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

  let clock = 1_760_000_000_000;
  const authDir = path.join(tempRoot, 'main-auth');
  const authManager = new BridgeAuthManager({
    authDir,
    projectRoot: fakeRepoRoot,
    allowedExtensionIds: [EXT_A_ID, EXT_B_ID],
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
    authManager.initialize(0);
    const pairingCode = fs.readFileSync(authManager.getPairingFilePath(), 'utf8').trim();
    const mcpAuth = readMcpAuthFile(authDir, { projectRoot: fakeRepoRoot });
    assert.ok(mcpAuth);
    const mcpToken = mcpAuth.payload.token;

    const paired = authManager.consumePairingCode(pairingCode, EXT_A_ORIGIN);
    assert.strictEqual(paired.ok, true);
    if (!paired.ok) throw new Error('Pairing failed in test setup');
    const extToken = paired.token;
    const extSessionId = paired.sessionId;
    secrets.push(pairingCode, mcpToken, extToken);

    server = startBridgeServer({
      port: 0,
      host: '127.0.0.1',
      wsServerInstance: wsInstance,
      authManager,
      wsMaxClients: 3,
      wsAuthTimeoutMs: 2000,
    });
    await new Promise<void>((resolve, reject) => {
      if (server!.listening) return resolve();
      server!.once('listening', () => resolve());
      server!.once('error', reject);
    });
    const port = (server.address() as any).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    (verificationEngine as any).baselineElement = null;
    (verificationEngine as any).latestReport = null;

    // 1. Upgrade rejections: missing Origin, disallowed Origins, DNS-rebinding Host, query-string token
    console.log('1. Testing WS upgrade Origin, DNS-rebinding Host, and query-string rejections...');
    assert.strictEqual(await expectUpgradeRejected(wsUrl), 403, 'Missing Origin must be rejected 403');
    for (const badOrigin of [
      'https://evil.example',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'null',
      'chrome-extension://cccccccccccccccccccccccccccccccc',
    ]) {
      assert.strictEqual(
        await expectUpgradeRejected(wsUrl, { Origin: badOrigin }),
        403,
        `Disallowed Origin ${badOrigin} must be rejected 403`
      );
    }

    assert.strictEqual(
      await expectUpgradeRejected(wsUrl, {
        Origin: EXT_A_ORIGIN,
        Host: `attacker.example:${port}`,
      }),
      403,
      'DNS-rebinding Host must be rejected 403'
    );

    assert.strictEqual(
      await expectUpgradeRejected(`${wsUrl}?token=${encodeURIComponent(extToken)}`, {
        Origin: EXT_A_ORIGIN,
      }),
      401,
      'Tokens in WebSocket URL query strings must be rejected 401'
    );
    console.log('   ✅ Upgrade Origin, Host, and query-string rejections passed.');

    // 2. Missing, malformed, invalid, MCP, and Origin-mismatched AUTH frames
    console.log('2. Testing missing, malformed, invalid, MCP, and Origin-mismatched tokens...');
    // Missing token
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      // Confirm NO CONNECTION_ACK is pushed prior to AUTH
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual(sock.messages.length, 0, 'Server must NOT send CONNECTION_ACK before AUTH');

      sock.ws.send(JSON.stringify({ type: 'AUTH', payload: {}, timestamp: Date.now() }));
      const errMsg = await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual((errMsg.payload as any).error, 'Unauthorized');
      assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
    }

    // Malformed JSON
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      sock.ws.send('{malformed-json');
      await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
    }

    // Invalid token
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      sock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: 'invalid-ws-token' }, timestamp: Date.now() }));
      await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
    }

    // MCP read-only token MUST NEVER authenticate WS
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      sock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: mcpToken }, timestamp: Date.now() }));
      const errMsg = await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual((errMsg.payload as any).error, 'Forbidden');
      assert.strictEqual(closeInfo.code, WS_CLOSE_FORBIDDEN);
    }

    // Origin mismatch: EXT_A token presented over allowlisted EXT_B connection
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_B_ORIGIN });
      sock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: extToken }, timestamp: Date.now() }));
      const errMsg = await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual((errMsg.payload as any).error, 'Forbidden');
      assert.strictEqual(closeInfo.code, WS_CLOSE_FORBIDDEN);
    }
    console.log('   ✅ Missing, malformed, invalid, MCP, and Origin-mismatch auth rejections passed.');

    // 3. Unauthenticated message injection causes zero state mutation
    console.log('3. Testing unauthenticated message injection rejection & zero state mutation...');
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      sock.ws.send(
        JSON.stringify({
          type: 'ELEMENT_SELECTED',
          payload: sampleElement,
          timestamp: Date.now(),
        })
      );
      await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
      assert.strictEqual(wsInstance.getLatestElement(), null, 'Unauthenticated WS message must not mutate state');
      assert.strictEqual(wsInstance.getLatestPrompt(), null);
    }
    console.log('   ✅ Unauthenticated message injection blocked with zero state mutation.');

    // 4. Valid authentication (including Host: localhost:<port>), CONNECTION_ACK, broadcast isolation & protocol compatibility
    console.log('4. Testing valid AUTH, CONNECTION_ACK, broadcast isolation, and existing protocol compatibility...');
    const authClient = await openTrackedSocket(wsUrl, {
      Origin: EXT_A_ORIGIN,
      Host: `localhost:${port}`,
    });
    const pendingClient = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });

    authClient.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: extToken }, timestamp: Date.now() }));
    const authOk = await authClient.waitForMessage((m) => m.type === 'AUTH_OK');
    assert.strictEqual((authOk.payload as any).status, 'authenticated');
    const connAck = await authClient.waitForMessage((m) => m.type === 'CONNECTION_ACK');
    assert.strictEqual((connAck.payload as any).status, 'connected');
    assert.strictEqual(wsInstance.getConnectedClientCount(), 1, 'Only authenticated clients count as connected');

    // Existing protocol: CONNECTION_INIT, HEARTBEAT, INSPECT_MODE_TOGGLE, ELEMENT_SELECTED, ANALYSIS_REQUEST, VERIFICATION_RUN
    authClient.ws.send(JSON.stringify({ type: 'CONNECTION_INIT', clientType: 'extension', payload: {}, timestamp: Date.now() }));
    authClient.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
    const hbAck = await authClient.waitForMessage((m) => m.type === 'HEARTBEAT_ACK');
    assert.strictEqual((hbAck.payload as any).status, 'alive');

    authClient.ws.send(JSON.stringify({ type: 'INSPECT_MODE_TOGGLE', payload: { active: true }, timestamp: Date.now() }));
    const inspectStatus = await authClient.waitForMessage((m) => m.type === 'INSPECT_MODE_STATUS');
    assert.strictEqual((inspectStatus.payload as any).active, true);

    authClient.ws.send(JSON.stringify({ type: 'ELEMENT_SELECTED', payload: sampleElement, timestamp: Date.now() }));
    const selectedBroadcast = await authClient.waitForMessage((m) => m.type === 'ELEMENT_SELECTED');
    assert.strictEqual((selectedBroadcast.payload as any).id, sampleElement.id);

    authClient.ws.send(
      JSON.stringify({
        type: 'ANALYSIS_REQUEST',
        payload: { elementData: sampleElement, userProblemDescription: 'Zero contrast CTA button' },
        timestamp: Date.now(),
      })
    );
    const analysisRes = await authClient.waitForMessage((m) => m.type === 'ANALYSIS_RESULT');
    assert.ok((analysisRes.payload as any).fullPromptText?.includes('### TARGET'));

    authClient.ws.send(
      JSON.stringify({
        type: 'VERIFICATION_RUN',
        payload: {
          beforeElement: sampleElement,
          afterElement: {
            ...sampleElement,
            id: 'el-ws-sec-after',
            styles: { ...sampleElement.styles, backgroundColor: 'rgb(79, 70, 229)' },
          },
        },
        timestamp: Date.now(),
      })
    );
    const verifyRes = await authClient.waitForMessage((m) => m.type === 'VERIFICATION_RESULT');
    assert.strictEqual((verifyRes.payload as any).hasDetectedChanges, true);

    // Confirm unauthenticated pendingClient received ZERO broadcasts!
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(
      pendingClient.messages.length,
      0,
      'Unauthenticated clients must NEVER receive broadcasts'
    );
    console.log('   ✅ Valid AUTH, CONNECTION_ACK, broadcast isolation, and Mode B protocol compatibility passed.');

    // 5. Connection limit (wsMaxClients = 3; currently 2 open: authClient + pendingClient)
    console.log('5. Testing WebSocket max concurrent connection limit...');
    const thirdClient = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
    assert.strictEqual(
      await expectUpgradeRejected(wsUrl, { Origin: EXT_A_ORIGIN }),
      503,
      'Exceeding wsMaxClients must reject upgrade with 503'
    );
    await pendingClient.closeClean();
    await thirdClient.closeClean();
    console.log('   ✅ Max concurrent connection limit enforced.');

    // 6. Payload limit (1009)
    console.log('6. Testing WebSocket 256 KiB maxPayload enforcement (close 1009)...');
    {
      const bigClient = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      bigClient.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: extToken }, timestamp: Date.now() }));
      await bigClient.waitForMessage((m) => m.type === 'CONNECTION_ACK');
      const oversizedPayload = JSON.stringify({
        type: 'HEARTBEAT',
        payload: { blob: 'a'.repeat(300 * 1024) },
        timestamp: Date.now(),
      });
      bigClient.ws.send(oversizedPayload);
      const closeInfo = await bigClient.waitForClose();
      assert.strictEqual(closeInfo.code, 1009, 'Oversized WS message must close with 1009');
    }
    console.log('   ✅ Payload limit (1009) enforced.');

    // 7. In-band token refresh & session expiry/revocation on an already-open connection
    console.log('7. Testing in-band token refresh and session expiry/revocation on already-open connection...');
    clock += 5_000;
    const rotated = authManager.rotateExtensionSession(extToken, EXT_A_ORIGIN);
    assert.strictEqual(rotated.ok, true);
    if (!rotated.ok) throw new Error('Rotation failed');
    assert.ok(rotated.expiresAt > paired.expiresAt, 'Rotated token must have a newer expiresAt');
    secrets.push(rotated.token);

    // Open socket stays valid across rotation (same sessionId) and supports in-band AUTH refresh
    authClient.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: rotated.token }, timestamp: Date.now() }));
    await authClient.waitForMessage((m) => m.type === 'AUTH_OK' && (m.payload as any).expiresAt === rotated.expiresAt);
    const prevHbCount = authClient.messages.filter((m) => m.type === 'HEARTBEAT_ACK').length;
    authClient.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
    await authClient.waitForMessage(
      () => authClient.messages.filter((m) => m.type === 'HEARTBEAT_ACK').length > prevHbCount
    );

    // Advance clock past rotated token expiry -> next inbound message on already-open socket closes 4401!
    clock = rotated.expiresAt + 1;
    assert.strictEqual(authManager.isSessionActive(extSessionId), false);
    authClient.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
    await authClient.waitForMessage((m) => m.type === 'AUTH_ERROR');
    const expiredClose = await authClient.waitForClose();
    assert.strictEqual(expiredClose.code, WS_CLOSE_UNAUTHORIZED, 'Expired open session must close 4401');

    // New connection with expired token fails 4401
    {
      const sock = await openTrackedSocket(wsUrl, { Origin: EXT_A_ORIGIN });
      sock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: rotated.token }, timestamp: Date.now() }));
      await sock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const closeInfo = await sock.waitForClose();
      assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
    }

    // Revoked session check on already-open connection
    clock = 1_760_000_000_000;
    const revAuthDir = path.join(tempRoot, 'rev-auth');
    const revAuthMgr = new BridgeAuthManager({
      authDir: revAuthDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      host: '127.0.0.1',
      port: 0,
      now: () => clock,
      enableTimers: false,
    });
    const revWs = new UIBridgeWebSocketServer();
    let revServer: http.Server | null = null;
    try {
      revAuthMgr.initialize(0);
      const revCode = fs.readFileSync(revAuthMgr.getPairingFilePath(), 'utf8').trim();
      const revPair = revAuthMgr.consumePairingCode(revCode, EXT_A_ORIGIN);
      assert.strictEqual(revPair.ok, true);
      if (!revPair.ok) throw new Error('Revocation pairing failed');
      secrets.push(revCode, revPair.token);

      revServer = startBridgeServer({
        port: 0,
        host: '127.0.0.1',
        wsServerInstance: revWs,
        authManager: revAuthMgr,
        wsAuthTimeoutMs: 120,
        wsRateLimitOverrides: {
          general: { maxRequests: 3, windowMs: 60_000 },
          now: () => clock,
        },
      });
      await new Promise<void>((resolve, reject) => {
        if (revServer!.listening) return resolve();
        revServer!.once('listening', () => resolve());
        revServer!.once('error', reject);
      });
      const revPort = (revServer.address() as any).port;
      const revWsUrl = `ws://127.0.0.1:${revPort}/ws`;

      // 8. Authentication timeout test (120ms)
      console.log('8. Testing WebSocket authentication timeout...');
      {
        const slowSock = await openTrackedSocket(revWsUrl, { Origin: EXT_A_ORIGIN });
        await slowSock.waitForMessage((m) => m.type === 'AUTH_ERROR', 1000);
        const closeInfo = await slowSock.waitForClose(1000);
        assert.strictEqual(closeInfo.code, WS_CLOSE_UNAUTHORIZED);
      }
      console.log('   ✅ Authentication timeout enforced (4401).');

      // 9. Rate limiting test (max 3 messages: AUTH + 2 HEARTBEATs -> 4th gets ERROR)
      console.log('9. Testing WebSocket rate limiting...');
      const rlSock = await openTrackedSocket(revWsUrl, { Origin: EXT_A_ORIGIN });
      rlSock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: revPair.token }, timestamp: Date.now() }));
      await rlSock.waitForMessage((m) => m.type === 'CONNECTION_ACK');

      rlSock.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
      await rlSock.waitForMessage((m) => m.type === 'HEARTBEAT_ACK');
      rlSock.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
      // Wait briefly for 2nd HEARTBEAT_ACK
      await new Promise((r) => setTimeout(r, 30));
      // 4th message exceeds general limit of 3
      rlSock.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
      const rlErr = await rlSock.waitForMessage((m) => m.type === 'ERROR');
      assert.strictEqual((rlErr.payload as any).error, 'Rate limit exceeded');
      assert.ok((rlErr.payload as any).retryAfterSeconds >= 1);
      await rlSock.closeClean();
      console.log('   ✅ WebSocket rate limiting enforced.');

      // Revocation on already-open connection
      const revSock = await openTrackedSocket(revWsUrl, { Origin: EXT_A_ORIGIN });
      revSock.ws.send(JSON.stringify({ type: 'AUTH', payload: { token: revPair.token }, timestamp: Date.now() }));
      await revSock.waitForMessage((m) => m.type === 'CONNECTION_ACK');
      revAuthMgr.revokeSession(revPair.sessionId);
      revSock.ws.send(JSON.stringify({ type: 'HEARTBEAT', payload: {}, timestamp: Date.now() }));
      await revSock.waitForMessage((m) => m.type === 'AUTH_ERROR');
      const revClose = await revSock.waitForClose();
      assert.strictEqual(revClose.code, WS_CLOSE_UNAUTHORIZED, 'Revoked open session must close 4401');
      assert.strictEqual(revAuthMgr.isSessionActive(revPair.sessionId), false);
    } finally {
      await closeServer(revServer);
      revWs.closeServer();
      revAuthMgr.dispose();
    }
    console.log('   ✅ Session expiry, revocation on live socket, timeout, and rate limiting passed.');

    // 10. Zero credential leakage in logs
    console.log('10. Verifying zero credential leakage in server logs...');
    const allLogs = capturedLogs.join('\n');
    for (const secret of secrets) {
      assert.ok(!allLogs.includes(secret), 'Credential must NEVER appear in WebSocket server logs');
    }
    console.log('   ✅ Zero secrets found in logs.');
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;

    await closeServer(server);
    wsInstance.closeServer();
    authManager.dispose();
    (verificationEngine as any).baselineElement = null;
    (verificationEngine as any).latestReport = null;
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(fakeRepoRoot, { recursive: true, force: true });
  }

  console.log('\n🎉 ALL SR-2 STAGE 3 WEBSOCKET SECURITY INTEGRATION TESTS PASSED!\n');
}

runWsSecurityTests().catch((err) => {
  console.error('❌ SR-2 Stage 3 WebSocket security test failed:', err);
  process.exitCode = 1;
});
