import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  BridgeAuthManager,
  MCP_AUTH_FILENAME,
  readMcpAuthFile,
  writeSecureFileAtomic,
} from '../src/auth.js';
import { startBridgeServer } from '../src/index.js';
import { UIBridgeMCPServer } from '../src/mcp-server.js';
import { UIBridgeWebSocketServer, wsServer } from '../src/ws-server.js';
import { verificationEngine } from '../src/verification.js';
import { SelectedElement, StagedTask, StructuredAIPrompt } from '../src/types/index.js';

const EXT_A_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EXT_A_ORIGIN = `chrome-extension://${EXT_A_ID}`;

async function closeServer(server: http.Server | null): Promise<void> {
  if (!server || !server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}

async function connectMcpClient(mcpServer: UIBridgeMCPServer): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const serverInstance = (mcpServer as any).server;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'sr2-stage4-mcp-test', version: '0.1.0' },
    { capabilities: {} }
  );
  await Promise.all([
    serverInstance.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    client,
    close: async () => {
      await client.close();
      await serverInstance.close();
    },
  };
}

const sampleElement: SelectedElement = {
  id: 'el-mcp-auth-1',
  timestamp: Date.now(),
  pageSessionId: 'sess_mcp_auth_1',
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

const samplePrompt: StructuredAIPrompt = {
  target: 'Component: <CtaButton />',
  sourceLocation: 'src/components/CtaButton.tsx:12',
  currentState: 'White text on light gray',
  problem: 'Zero contrast',
  requestedChange: 'Set dark indigo background',
  implementationGuidance: 'Update backgroundColor',
  constraints: 'Preserve dimensions',
  verificationRequirements: 'Re-inspect contrast',
  fullPromptText: '### TARGET\n<CtaButton />\n### PROBLEM\nZero contrast',
  generatedAt: Date.now(),
  usedEngine: 'heuristic-local',
  elementId: sampleElement.id,
  pageSessionId: sampleElement.pageSessionId,
};

const sampleTask: StagedTask = {
  taskId: 'task_mcp_auth_1',
  elementId: sampleElement.id,
  selectedElement: sampleElement,
  component: 'CtaButton',
  sourceFile: 'src/components/CtaButton.tsx',
  sourceLine: 12,
  sourceColumn: 5,
  pageUrl: 'http://127.0.0.1:5173/',
  pageSessionId: 'sess_mcp_auth_1',
  problemDescription: 'Zero contrast',
  generatedAIPrompt: samplePrompt.fullPromptText,
  codeContext: '>> 12 | <button>Deploy Cluster Now</button>',
  constraints: 'Preserve dimensions',
  verificationRequirements: 'Re-inspect contrast',
  stagedAt: Date.now(),
};

async function runMcpAuthTests() {
  console.log('🤖 Starting SR-2 Stage 4 Standalone MCP Authentication Tests...\n');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-mcp-auth-'));
  const fakeRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-mcp-repo-'));

  const capturedLogs: string[] = [];
  const capturedOutputs: string[] = [];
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

  let clock = 1_770_000_000_000;
  const authDir = path.join(tempRoot, 'mcp-auth');
  const authManager = new BridgeAuthManager({
    authDir,
    projectRoot: fakeRepoRoot,
    allowedExtensionIds: [EXT_A_ID],
    host: '127.0.0.1',
    port: 0,
    mcpTokenTtlMs: 4 * 60 * 60 * 1000,
    mcpRotationGraceMs: 60 * 1000,
    now: () => clock,
    enableTimers: false,
  });
  const wsInstance = new UIBridgeWebSocketServer();
  let server: http.Server | null = null;
  const secrets: string[] = [];

  try {
    authManager.initialize(0);
    const pairingCode = fs.readFileSync(authManager.getPairingFilePath(), 'utf8').trim();
    const initialMcpFile = readMcpAuthFile(authDir, { projectRoot: fakeRepoRoot });
    assert.ok(initialMcpFile);
    const mcpToken1 = initialMcpFile.payload.token;

    const paired = authManager.consumePairingCode(pairingCode, EXT_A_ORIGIN);
    assert.strictEqual(paired.ok, true);
    if (!paired.ok) throw new Error('Pairing failed in MCP test setup');
    const extToken = paired.token;
    secrets.push(pairingCode, mcpToken1, extToken);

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

    // Seed server state for MCP read endpoints
    wsServer.setLatestElement(sampleElement);
    wsServer.setLatestPrompt(samplePrompt);
    wsServer.setStagedTask(sampleTask);
    verificationEngine.setBaseline(sampleElement);
    verificationEngine.verifyAgainstBaseline({
      ...sampleElement,
      id: 'el-mcp-auth-after',
      styles: { ...sampleElement.styles, backgroundColor: 'rgb(79, 70, 229)' },
    });

    // 1. Valid MCP token access across all 3 read-only endpoints + all 9 tools + ui_bridge_task prompt
    console.log('1. Testing valid standalone MCP token access across all tools and prompt...');
    const standaloneMcp = new UIBridgeMCPServer(true, {
      host: '127.0.0.1',
      port,
      authDir,
      projectRoot: fakeRepoRoot,
    });
    const conn = await connectMcpClient(standaloneMcp);
    try {
      const elRes = await conn.client.callTool({ name: 'get_selected_element', arguments: {} });
      const elText = (elRes.content[0] as any).text;
      capturedOutputs.push(elText);
      const elData = JSON.parse(elText);
      assert.strictEqual(elData.status, 'selected');
      assert.strictEqual(elData.id, 'hero-cta-button');

      const srcRes = await conn.client.callTool({ name: 'get_source_location', arguments: {} });
      assert.strictEqual(JSON.parse((srcRes.content[0] as any).text).componentName, 'CtaButton');

      const styleRes = await conn.client.callTool({ name: 'get_computed_styles', arguments: {} });
      assert.strictEqual(JSON.parse((styleRes.content[0] as any).text).colors.color, 'rgb(255, 255, 255)');

      const compRes = await conn.client.callTool({ name: 'get_component_context', arguments: {} });
      assert.strictEqual(JSON.parse((compRes.content[0] as any).text).componentName, 'CtaButton');

      const pageRes = await conn.client.callTool({ name: 'get_page_context', arguments: {} });
      assert.strictEqual(JSON.parse((pageRes.content[0] as any).text).title, 'ApexMetrics');

      const issuesRes = await conn.client.callTool({ name: 'get_ui_issues', arguments: {} });
      assert.strictEqual(JSON.parse((issuesRes.content[0] as any).text).hasIssueReported, true);

      const vpRes = await conn.client.callTool({ name: 'get_viewport_state', arguments: {} });
      assert.strictEqual(JSON.parse((vpRes.content[0] as any).text).viewport.width, 1440);

      const verifyRes = await conn.client.callTool({ name: 'get_verification_report', arguments: {} });
      const verifyText = (verifyRes.content[0] as any).text;
      capturedOutputs.push(verifyText);
      assert.strictEqual(JSON.parse(verifyText).hasDetectedChanges, true);

      const stagedRes = await conn.client.callTool({ name: 'get_staged_task', arguments: {} });
      const stagedText = (stagedRes.content[0] as any).text;
      capturedOutputs.push(stagedText);
      const stagedData = JSON.parse(stagedText);
      assert.strictEqual(stagedData.status, 'staged_task_ready');
      assert.strictEqual(stagedData.task.taskId, 'task_mcp_auth_1');

      const promptRes = await conn.client.getPrompt({ name: 'ui_bridge_task', arguments: {} });
      const promptText = (promptRes.messages[0].content as any).text;
      capturedOutputs.push(promptText);
      assert.ok(promptText.includes('task_mcp_auth_1'));

      // 2. Verify MCP token is accepted ONLY for the 3 read-only routes (write routes return 403)
      console.log('2. Verifying MCP token is rejected on write-capable routes...');
      const writeAttempt = await fetch(`http://127.0.0.1:${port}/api/stage-task`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mcpToken1}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ element: sampleElement }),
      });
      assert.strictEqual(writeAttempt.status, 403, 'MCP token must be rejected 403 on write routes');

      // 3. Credential rotation: mtime/file change detection & bounded single retry on 401
      console.log('3. Testing MCP credential rotation (mtime detection & bounded 401 retry)...');
      clock += 10_000;
      authManager.rotateMcpToken(port);
      const rotatedMcpFile = readMcpAuthFile(authDir, { projectRoot: fakeRepoRoot });
      assert.ok(rotatedMcpFile);
      const mcpToken2 = rotatedMcpFile.payload.token;
      secrets.push(mcpToken2);
      assert.notStrictEqual(mcpToken2, mcpToken1);

      // Advance past 60s grace window so mcpToken1 is completely expired
      clock += 61_000;
      assert.strictEqual(authManager.verifyMcpToken(mcpToken1).ok, false);

      // Simulate stale cached token with unchanged mtime to exercise the bounded 401 reload+retry path!
      const currentStat = fs.lstatSync(path.join(authDir, MCP_AUTH_FILENAME));
      (standaloneMcp as any).cachedMcpAuth = {
        token: mcpToken1,
        expiresAt: clock + 60_000,
        mtimeMs: currentStat.mtimeMs,
        size: currentStat.size,
      };

      const retryElRes = await conn.client.callTool({ name: 'get_selected_element', arguments: {} });
      const retryElData = JSON.parse((retryElRes.content[0] as any).text);
      assert.strictEqual(retryElData.status, 'selected', 'Standalone MCP must recover via bounded 401 reload & retry');

      // Rotate again and let mtime/size change trigger proactive reload before request
      await new Promise((r) => setTimeout(r, 25));
      clock += 5_000;
      authManager.rotateMcpToken(port);
      const rotatedMcpFile3 = readMcpAuthFile(authDir, { projectRoot: fakeRepoRoot });
      assert.ok(rotatedMcpFile3);
      secrets.push(rotatedMcpFile3.payload.token);
      clock += 61_000;

      const mtimeRes = await conn.client.callTool({ name: 'get_staged_task', arguments: {} });
      assert.strictEqual(JSON.parse((mtimeRes.content[0] as any).text).status, 'staged_task_ready');
      console.log('   ✅ Valid MCP access, read-only enforcement, and credential rotation passed.');

      // 4. Expired MCP token returns explicit sanitized auth_failed (401) — never silent no_selection
      console.log('4. Testing expired, invalid, missing, and extension-substituted credentials...');
      clock = rotatedMcpFile3.payload.expiresAt + 1;
      const expiredRes = await conn.client.callTool({ name: 'get_selected_element', arguments: {} });
      const expiredText = (expiredRes.content[0] as any).text;
      capturedOutputs.push(expiredText);
      const expiredData = JSON.parse(expiredText);
      assert.strictEqual(expiredData.status, 'auth_failed');
      assert.strictEqual(expiredData.httpStatus, 401);

      const expiredVerify = await conn.client.callTool({ name: 'get_verification_report', arguments: {} });
      assert.strictEqual(JSON.parse((expiredVerify.content[0] as any).text).status, 'auth_failed');

      const expiredPrompt = await conn.client.getPrompt({ name: 'ui_bridge_task', arguments: {} });
      const expiredPromptText = (expiredPrompt.messages[0].content as any).text;
      capturedOutputs.push(expiredPromptText);
      assert.ok(expiredPromptText.includes('HTTP 401'));

      // Reset clock into valid range for remaining negative credential tests
      clock = rotatedMcpFile3.payload.issuedAt + 1000;

      // Invalid token in a separate auth dir -> auth_failed (401) with bounded retry (no infinite loop)
      const badAuthDir = path.join(tempRoot, 'bad-token-dir');
      const fakeBadToken = 'invalid_mcp_token_value_that_is_at_least_32_characters_long';
      secrets.push(fakeBadToken);
      writeSecureFileAtomic(
        badAuthDir,
        MCP_AUTH_FILENAME,
        JSON.stringify({
          token: fakeBadToken,
          tokenType: 'mcp-readonly',
          issuedAt: clock,
          expiresAt: clock + 60_000,
          host: '127.0.0.1',
          port,
          pid: process.pid,
        }),
        { projectRoot: fakeRepoRoot }
      );
      const badMcp = new UIBridgeMCPServer(true, {
        host: '127.0.0.1',
        port,
        authDir: badAuthDir,
        projectRoot: fakeRepoRoot,
      });
      const badConn = await connectMcpClient(badMcp);
      try {
        const badRes = await badConn.client.callTool({ name: 'get_selected_element', arguments: {} });
        const badText = (badRes.content[0] as any).text;
        capturedOutputs.push(badText);
        const badData = JSON.parse(badText);
        assert.strictEqual(badData.status, 'auth_failed');
        assert.strictEqual(badData.httpStatus, 401);
      } finally {
        await badConn.close();
      }

      // Extension session token MUST NOT substitute for MCP token:
      // Case A: wrong tokenType ('extension') rejected locally as auth_unavailable
      const extTypeDir = path.join(tempRoot, 'ext-type-dir');
      writeSecureFileAtomic(
        extTypeDir,
        MCP_AUTH_FILENAME,
        JSON.stringify({
          token: extToken,
          tokenType: 'extension',
          issuedAt: clock,
          expiresAt: clock + 60_000,
          host: '127.0.0.1',
          port,
          pid: process.pid,
        }),
        { projectRoot: fakeRepoRoot }
      );
      const extTypeMcp = new UIBridgeMCPServer(true, {
        host: '127.0.0.1',
        port,
        authDir: extTypeDir,
        projectRoot: fakeRepoRoot,
      });
      const extTypeConn = await connectMcpClient(extTypeMcp);
      try {
        const r = await extTypeConn.client.callTool({ name: 'get_selected_element', arguments: {} });
        const txt = (r.content[0] as any).text;
        capturedOutputs.push(txt);
        assert.strictEqual(JSON.parse(txt).status, 'auth_unavailable');
      } finally {
        await extTypeConn.close();
      }

      // Case B: valid extension token disguised with tokenType='mcp-readonly' rejected by server with 403 (auth_forbidden)
      const disguisedExtDir = path.join(tempRoot, 'disguised-ext-dir');
      writeSecureFileAtomic(
        disguisedExtDir,
        MCP_AUTH_FILENAME,
        JSON.stringify({
          token: extToken,
          tokenType: 'mcp-readonly',
          issuedAt: clock,
          expiresAt: clock + 60_000,
          host: '127.0.0.1',
          port,
          pid: process.pid,
        }),
        { projectRoot: fakeRepoRoot }
      );
      const disguisedMcp = new UIBridgeMCPServer(true, {
        host: '127.0.0.1',
        port,
        authDir: disguisedExtDir,
        projectRoot: fakeRepoRoot,
      });
      const disguisedConn = await connectMcpClient(disguisedMcp);
      try {
        const r = await disguisedConn.client.callTool({ name: 'get_selected_element', arguments: {} });
        const txt = (r.content[0] as any).text;
        capturedOutputs.push(txt);
        const parsed = JSON.parse(txt);
        assert.strictEqual(parsed.status, 'auth_forbidden');
        assert.strictEqual(parsed.httpStatus, 403);
      } finally {
        await disguisedConn.close();
      }

      // Missing credential file -> auth_unavailable
      const missingAuthDir = path.join(tempRoot, 'missing-auth-dir');
      fs.mkdirSync(missingAuthDir, { recursive: true });
      const missingMcp = new UIBridgeMCPServer(true, {
        host: '127.0.0.1',
        port,
        authDir: missingAuthDir,
        projectRoot: fakeRepoRoot,
      });
      const missingConn = await connectMcpClient(missingMcp);
      try {
        const r = await missingConn.client.callTool({ name: 'get_staged_task', arguments: {} });
        const txt = (r.content[0] as any).text;
        capturedOutputs.push(txt);
        assert.strictEqual(JSON.parse(txt).status, 'auth_unavailable');
      } finally {
        await missingConn.close();
      }

      // Revoked credentials (bridge auth disposed -> file removed + token cleared) -> auth_unavailable
      authManager.dispose();
      const revokedRes = await conn.client.callTool({ name: 'get_selected_element', arguments: {} });
      const revokedData = JSON.parse((revokedRes.content[0] as any).text);
      assert.strictEqual(revokedData.status, 'auth_unavailable');
      console.log('   ✅ Missing, invalid, expired, revoked, and extension-substituted credential checks passed.');
    } finally {
      await conn.close();
    }

    // 5. Embedded MCP mode preserved without requiring bridge-auth.json
    console.log('5. Testing embedded MCP mode preservation...');
    const embeddedMcp = new UIBridgeMCPServer(false);
    const embConn = await connectMcpClient(embeddedMcp);
    try {
      const embRes = await embConn.client.callTool({ name: 'get_selected_element', arguments: {} });
      assert.strictEqual(JSON.parse((embRes.content[0] as any).text).status, 'selected');
    } finally {
      await embConn.close();
    }
    console.log('   ✅ Embedded MCP mode preserved.');

    // 6. IPv6 (::1) loopback standalone MCP compatibility
    console.log('6. Testing IPv6 (::1) loopback standalone MCP compatibility...');
    const ipv6AuthDir = path.join(tempRoot, 'ipv6-auth');
    const ipv6AuthMgr = new BridgeAuthManager({
      authDir: ipv6AuthDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      host: '::1',
      port: 0,
      enableTimers: false,
    });
    const ipv6Ws = new UIBridgeWebSocketServer();
    let ipv6Server: http.Server | null = null;
    const ipv6UnavailableCodes = new Set([
      'EADDRNOTAVAIL',
      'EAFNOSUPPORT',
      'EPROTONOSUPPORT',
      'ENETUNREACH',
      'EINVAL',
    ]);

    try {
      ipv6AuthMgr.initialize(0);
      const ipv6McpFile = readMcpAuthFile(ipv6AuthDir, { projectRoot: fakeRepoRoot });
      assert.ok(ipv6McpFile);
      secrets.push(ipv6McpFile.payload.token);

      ipv6Server = startBridgeServer({
        port: 0,
        host: '::1',
        wsServerInstance: ipv6Ws,
        authManager: ipv6AuthMgr,
      });

      const listenResult = await new Promise<
        { status: 'listening'; port: number } | { status: 'skipped'; code: string; message: string }
      >((resolve, reject) => {
        if (ipv6Server!.listening) {
          resolve({ status: 'listening', port: (ipv6Server!.address() as any).port });
          return;
        }
        ipv6Server!.once('listening', () =>
          resolve({ status: 'listening', port: (ipv6Server!.address() as any).port })
        );
        ipv6Server!.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code && ipv6UnavailableCodes.has(err.code)) {
            resolve({ status: 'skipped', code: err.code, message: err.message });
          } else {
            reject(err);
          }
        });
      });

      if (listenResult.status === 'skipped') {
        console.log(
          `   ⚠️ SKIPPED IPv6 standalone MCP test: IPv6 loopback unavailable (${listenResult.code}: ${listenResult.message}).`
        );
      } else {
        const ipv6Mcp = new UIBridgeMCPServer(true, {
          host: '::1',
          port: listenResult.port,
          authDir: ipv6AuthDir,
          projectRoot: fakeRepoRoot,
        });
        assert.strictEqual(ipv6Mcp.getBridgeBaseUrl(), `http://[::1]:${listenResult.port}`);
        const ipv6Conn = await connectMcpClient(ipv6Mcp);
        try {
          const ipv6El = await ipv6Conn.client.callTool({ name: 'get_selected_element', arguments: {} });
          assert.strictEqual(JSON.parse((ipv6El.content[0] as any).text).status, 'selected');
          const ipv6Staged = await ipv6Conn.client.callTool({ name: 'get_staged_task', arguments: {} });
          assert.strictEqual(JSON.parse((ipv6Staged.content[0] as any).text).status, 'staged_task_ready');
          const ipv6Verify = await ipv6Conn.client.callTool({ name: 'get_verification_report', arguments: {} });
          assert.strictEqual(JSON.parse((ipv6Verify.content[0] as any).text).hasDetectedChanges, true);
        } finally {
          await ipv6Conn.close();
        }
        console.log('   ✅ IPv6 (::1) standalone MCP authenticated access passed.');
      }
    } finally {
      await closeServer(ipv6Server);
      ipv6Ws.closeServer();
      ipv6AuthMgr.dispose();
    }

    // 7. Zero token leakage in logs or MCP tool/prompt outputs
    console.log('7. Verifying zero token leakage in logs and MCP outputs...');
    const combinedText = [...capturedLogs, ...capturedOutputs].join('\n');
    for (const secret of secrets) {
      assert.ok(
        !combinedText.includes(secret),
        'Secret credential must NEVER appear in MCP responses or server logs'
      );
    }
    console.log('   ✅ Zero secrets found in logs or MCP outputs.');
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

  console.log('\n🎉 ALL SR-2 STAGE 4 STANDALONE MCP AUTHENTICATION TESTS PASSED!\n');
}

runMcpAuthTests().catch((err) => {
  console.error('❌ SR-2 Stage 4 MCP authentication test failed:', err);
  process.exitCode = 1;
});
