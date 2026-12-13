import assert from 'assert';
import path from 'path';
import fs from 'fs';
import http from 'http';
import os from 'os';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { ViteReactSourceMapper } from '../src/source-mapper.js';
import { SourceAnalyzer } from '../src/source-analyzer.js';
import { AIEngine } from '../src/ai-engine.js';
import { SnapshotDiffEngine } from '../src/snapshot-diff.js';
import { SelectedElement } from '../src/types/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { UIBridgeMCPServer } from '../src/mcp-server.js';
import { UIBridgeWebSocketServer, wsServer } from '../src/ws-server.js';
import { apiRouter } from '../src/api-routes.js';
import { BridgeAuthManager } from '../src/auth.js';
import {
  buildLoopbackUrl,
  config,
  formatLoopbackHostForUrl,
  LoopbackHost,
  validateLoopbackHost,
} from '../src/config.js';
import { startBridgeServer } from '../src/index.js';

async function runTests() {
  console.log('🧪 Starting UI Bridge Server Unit Tests...\n');

  // 1. Test ViteReactSourceMapper
  console.log('1. Testing ViteReactSourceMapper path normalization...');
  const mapper = new ViteReactSourceMapper();
  assert.strictEqual(
    mapper.normalizeViteFilePath('/src/components/CtaButton.tsx?t=12345'),
    'src/components/CtaButton.tsx'
  );
  assert.strictEqual(
    mapper.normalizeViteFilePath('/@fs/C:/Users/project/src/App.tsx'),
    'C:/Users/project/src/App.tsx'
  );
  assert.strictEqual(
    mapper.normalizeViteFilePath('C:\\Users\\project\\src\\App.tsx'),
    'C:/Users/project/src/App.tsx'
  );
  console.log('   ✅ Normalization passed.');

  // 2. Test SourceAnalyzer with a temporary test file
  console.log('2. Testing SourceAnalyzer context extraction...');
  const analyzer = new SourceAnalyzer();
  const tempTestFile = path.resolve(__dirname, 'temp-component.tsx');
  const fileLines = [
    'import React from "react";',
    'export const MockButton = () => {',
    '  return (',
    '    <button className="bg-blue-500 text-white p-2">',
    '      Click Me',
    '    </button>',
    '  );',
    '};',
  ];
  fs.writeFileSync(tempTestFile, fileLines.join('\n'));

  const mockMapping = {
    componentName: 'MockButton',
    originalFileName: 'temp-component.tsx',
    resolvedAbsolutePath: tempTestFile,
    lineNumber: 4,
    columnNumber: 5,
    fileExists: true,
  };

  const context = analyzer.extractContext(mockMapping, 3);
  assert.ok(context, 'Context should not be null');
  assert.strictEqual(context.targetLine, 4);
  assert.ok(context.surroundingCode.includes('>>    4 |'), 'Surrounding code should mark target line');
  assert.ok(context.targetLineContent.includes('<button'), 'Target line content should match');
  console.log('   ✅ Context extraction passed.');

  // Clean up temp file
  fs.unlinkSync(tempTestFile);

  // 3. Test AIEngine (Standardized SelectedElement structure)
  console.log('3. Testing AIEngine with standardized SelectedElement (all 8 sections)...');
  const ai = new AIEngine();
  const mockElement: SelectedElement = {
    id: 'el-1',
    timestamp: Date.now(),
    element: {
      tagName: 'BUTTON',
      id: 'hero-cta-button',
      classList: ['btn-cta', 'btn-primary'],
      attributes: { class: 'btn-cta btn-primary', id: 'hero-cta-button' },
      text: 'Deploy Cluster Now',
      cssSelector: 'button#hero-cta-button',
    },
    layout: {
      width: 180,
      height: 44,
      x: 100,
      y: 200,
      top: 200,
      left: 100,
      right: 280,
      bottom: 244,
    },
    viewport: { width: 1440, height: 900, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
    styles: {
      display: 'inline-flex',
      position: 'static',
      boxSizing: 'border-box',
      borderRadius: '10px',
      border: '1px solid #e2e8f0',
      backgroundColor: 'rgb(241, 245, 249)',
      color: 'rgb(255, 255, 255)',
      font: {
        family: 'Plus Jakarta Sans',
        size: '15px',
        weight: '600',
        lineHeight: '24px',
        style: 'normal',
      },
      padding: { top: '12px', right: '28px', bottom: '12px', left: '28px', shorthand: '12px 28px 12px 28px' },
      margin: { top: '0px', right: '0px', bottom: '0px', left: '0px', shorthand: '0px 0px 0px 0px' },
      zIndex: 'auto',
      overflow: 'visible',
      opacity: '1',
      boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
      rawComputed: {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(241, 245, 249)',
      },
    },
    hierarchy: [
      { tagName: 'main', classes: ['container'] },
      { tagName: 'section', classes: ['hero'] },
      { tagName: 'div', classes: ['btn-group'] },
    ],
    page: {
      url: 'http://localhost:5173/',
      pathname: '/',
      hash: '',
      search: '',
      title: 'ApexMetrics Cloud',
    },
    source: {
      componentName: 'CtaButton',
      fileName: 'src/components/CtaButton.tsx',
      lineNumber: 12,
      columnNumber: 7,
      componentHierarchy: ['App', 'HeroSection', 'CtaButton'],
    },
  };

  const prompt = await ai.generateCodingPrompt(
    mockElement,
    context,
    'The button text is white on light gray, making it completely unreadable.'
  );

  assert.ok(prompt.target, 'Prompt must contain TARGET');
  assert.ok(prompt.sourceLocation, 'Prompt must contain SOURCE LOCATION');
  assert.ok(prompt.currentState, 'Prompt must contain CURRENT STATE');
  assert.ok(prompt.problem, 'Prompt must contain PROBLEM');
  assert.ok(prompt.requestedChange, 'Prompt must contain REQUESTED CHANGE');
  assert.ok(prompt.implementationGuidance, 'Prompt must contain IMPLEMENTATION GUIDANCE');
  assert.ok(prompt.constraints, 'Prompt must contain CONSTRAINTS');
  assert.ok(prompt.verificationRequirements, 'Prompt must contain VERIFICATION REQUIREMENTS');

  assert.ok(prompt.fullPromptText.includes('### TARGET'), 'Full text should have markdown header TARGET');
  assert.ok(prompt.fullPromptText.includes('### PROBLEM'), 'Full text should have markdown header PROBLEM');
  console.log('   ✅ AI Engine 8-section prompt generation passed.');

  // 4. Test SnapshotDiffEngine
  console.log('4. Testing SnapshotDiffEngine diff calculation...');
  const diffEngine = new SnapshotDiffEngine();

  diffEngine.recordSnapshot({
    id: 'snap-before',
    label: 'before',
    timestamp: Date.now() - 1000,
    selector: 'button.btn-cta',
    tagName: 'BUTTON',
    layout: { x: 0, y: 0, width: 180, height: 44, top: 0, left: 0, right: 180, bottom: 44 },
    styles: {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(241, 245, 249)',
    },
    htmlSnippet: '<button class="btn-cta">Get Started</button>',
  });

  diffEngine.recordSnapshot({
    id: 'snap-after',
    label: 'after',
    timestamp: Date.now(),
    selector: 'button.btn-cta',
    tagName: 'BUTTON',
    layout: { x: 0, y: 0, width: 190, height: 48, top: 0, left: 0, right: 190, bottom: 48 },
    styles: {
      color: 'rgb(15, 23, 42)',
      backgroundColor: 'rgb(59, 130, 246)',
    },
    htmlSnippet: '<button class="btn-cta">Get Started</button>',
  });

  const diffResult = diffEngine.compareSnapshots('snap-before', 'snap-after');
  assert.ok(diffResult, 'Diff result must not be null');
  assert.strictEqual(diffResult.hasChanges, true);
  assert.strictEqual(diffResult.dimensionDifferences.widthDelta, 10);
  assert.strictEqual(diffResult.dimensionDifferences.heightDelta, 4);
  assert.strictEqual(diffResult.styleDifferences.length, 2);
  console.log('   ✅ Snapshot comparison passed.');

  // 5. Test VerificationEngine resilience & property diff
  console.log('5. Testing VerificationEngine comparison & null safety...');
  const { VerificationEngine } = await import('../src/verification.js');
  const verifier = new VerificationEngine();

  // Test 5a: Normal element comparison
  const elBefore: any = {
    id: 'el-before',
    element: { tagName: 'BUTTON', cssSelector: '#hero-cta-button' },
    layout: { width: 180, height: 44, top: 0, left: 0, bottom: 44, right: 180 },
    styles: {
      color: '#ffffff',
      backgroundColor: '#f1f5f9',
      padding: { top: '12px', right: '28px', bottom: '12px', left: '28px', shorthand: '12px 28px' },
      margin: { top: '0', right: '0', bottom: '0', left: '0', shorthand: '0' },
      position: 'static',
      font: { family: 'sans-serif', size: '15px', weight: '600', lineHeight: '1.5', style: 'normal' },
      borderRadius: '10px',
      border: '1px solid #e2e8f0',
      boxShadow: 'none',
    },
    source: { componentName: 'CtaButton', fileName: 'src/components/CtaButton.tsx', lineNumber: 12 },
  };

  const elAfter: any = {
    id: 'el-after',
    element: { tagName: 'BUTTON', cssSelector: '#hero-cta-button' },
    layout: { width: 180, height: 44, top: 0, left: 0, bottom: 44, right: 180 },
    styles: {
      color: '#ffffff',
      backgroundColor: '#6366f1',
      padding: { top: '12px', right: '28px', bottom: '12px', left: '28px', shorthand: '12px 28px' },
      margin: { top: '0', right: '0', bottom: '0', left: '0', shorthand: '0' },
      position: 'static',
      font: { family: 'sans-serif', size: '15px', weight: '600', lineHeight: '1.5', style: 'normal' },
      borderRadius: '10px',
      border: '1px solid rgba(255, 255, 255, 0.15)',
      boxShadow: '0 4px 14px rgba(99, 102, 241, 0.4)',
    },
    source: { componentName: 'CtaButton', fileName: 'src/components/CtaButton.tsx', lineNumber: 12 },
  };

  const report = verifier.compareElements(elBefore, elAfter);
  assert.ok(report, 'Verification report must not be null');
  assert.strictEqual(report.hasDetectedChanges, true, 'Changes must be detected');
  assert.ok(report.checks.some((c) => c.status === 'passed'), 'Checks should have passed items');

  // Test 5b: Resilient comparison when layout is undefined on before/after
  const elNoLayoutBefore: any = {
    id: 'el-nolayout',
    element: { tagName: 'BUTTON', cssSelector: '#hero-cta-button' },
  };
  const elNoLayoutAfter: any = {
    id: 'el-after-nolayout',
    element: { tagName: 'BUTTON', cssSelector: '#hero-cta-button' },
  };

  const safeReport = verifier.compareElements(elNoLayoutBefore, elNoLayoutAfter);
  assert.ok(safeReport, 'Report should be produced even when layout/styles are undefined');
  assert.strictEqual(typeof safeReport.hasDetectedChanges, 'boolean');
  console.log('   ✅ VerificationEngine null safety passed.');

  // 6. Test Inspection Session State Lifecycle & Invalidation (Requirements 14a - 14e)
  console.log('6. Testing Inspection Session State Lifecycle & Invalidation (Req 14a-14e)...');
  const {
    createEmptySession,
    handlePageReloadOrNavigate,
    handleElementSelected,
    handleAnalysisResult,
    handleVerificationResult,
    isAnalysisSynchronizedWithElement,
    isSessionValidForTab,
  } = await import('../../chrome-extension/src/session-state.js');

  const ctaElement: any = {
    id: 'el-cta-1',
    timestamp: Date.now(),
    element: { tagName: 'BUTTON', cssSelector: 'button#hero-cta-button', text: 'Deploy Cluster Now' },
    source: { componentName: 'CtaButton', fileName: 'src/components/CtaButton.tsx', lineNumber: 12 },
    page: { url: 'http://localhost:5173/', title: 'ApexMetrics' },
    layout: { width: 180, height: 44, top: 0, left: 0, bottom: 44, right: 180 },
  };

  const pricingElement: any = {
    id: 'el-pricing-2',
    timestamp: Date.now(),
    element: { tagName: 'BUTTON', cssSelector: 'button.pricing-tier-btn', text: 'Select Tier' },
    source: { componentName: 'PricingCard', fileName: 'src/components/PricingCard.tsx', lineNumber: 85 },
    page: { url: 'http://localhost:5173/', title: 'ApexMetrics' },
    layout: { width: 220, height: 40, top: 200, left: 0, bottom: 240, right: 220 },
  };

  const ctaPrompt: any = {
    target: 'Component: <CtaButton />\nSource: src/components/CtaButton.tsx:12',
    sourceLocation: 'src/components/CtaButton.tsx:12',
    elementId: 'el-cta-1',
    problem: 'Poor contrast ratio',
    diagnosis: {
      problem: 'Poor contrast ratio on CtaButton',
      likelyCause: 'White text on light gray background',
      affectedFile: 'src/components/CtaButton.tsx',
      affectedLocation: 'Line 12',
      recommendedChange: 'Change background color',
      constraints: 'Preserve dimensions',
      verification: 'Re-inspect',
    },
    fullPromptText: 'Fix contrast in CtaButton.tsx',
  };

  const pricingPrompt: any = {
    target: 'Component: <PricingCard />\nSource: src/components/PricingCard.tsx:85',
    sourceLocation: 'src/components/PricingCard.tsx:85',
    elementId: 'el-pricing-2',
    problem: 'Padding mismatch',
    diagnosis: {
      problem: 'Padding mismatch on PricingCard',
      likelyCause: 'Incorrect spacing',
      affectedFile: 'src/components/PricingCard.tsx',
      affectedLocation: 'Line 85',
      recommendedChange: 'Update padding',
      constraints: 'Preserve layout',
      verification: 'Re-inspect',
    },
    fullPromptText: 'Fix padding in PricingCard.tsx',
  };

  const ctaVerificationReport: any = {
    beforeId: 'el-cta-1',
    afterId: 'el-cta-1-after',
    selector: 'button#hero-cta-button',
    componentName: 'CtaButton',
    hasDetectedChanges: true,
    checks: [{ id: 'c1', status: 'passed', message: 'Color contrast improved' }],
  };

  // Test 14a: Page reload invalidates stale state
  console.log('   - 14a. Page reload invalidates stale state...');
  let session = createEmptySession(1, 'http://localhost:5173/', 'sess-1');
  session = handleElementSelected(session, ctaElement, 1);
  session = handleAnalysisResult(session, ctaPrompt);
  session = handleVerificationResult(session, ctaVerificationReport);

  assert.strictEqual(session.selectedElement?.id, 'el-cta-1');
  assert.strictEqual(session.generatedPrompt?.elementId, 'el-cta-1');
  assert.strictEqual(session.verificationReport?.beforeId, 'el-cta-1');

  // Page reloads
  const reloadedSession = handlePageReloadOrNavigate(session, 1, 'http://localhost:5173/', 'sess-2');
  assert.strictEqual(reloadedSession.selectedElement, null, 'selectedElement must be null on page reload');
  assert.strictEqual(reloadedSession.generatedPrompt, null, 'analysis prompt must be null on page reload');
  assert.strictEqual(reloadedSession.verificationReport, null, 'verification report must be null on page reload');
  assert.strictEqual(reloadedSession.pageSessionId, 'sess-2');
  console.log('     ✅ Page reload invalidation passed.');

  // Test 14b: Navigation invalidates stale state
  console.log('   - 14b. Navigation invalidates stale state...');
  let navSession = handleElementSelected(createEmptySession(1, 'http://localhost:5173/'), ctaElement, 1);
  navSession = handleAnalysisResult(navSession, ctaPrompt);
  assert.ok(navSession.selectedElement);
  assert.ok(navSession.generatedPrompt);

  // User navigates to /pricing
  const navigatedSession = handlePageReloadOrNavigate(navSession, 1, 'http://localhost:5173/pricing', 'sess-pricing');
  assert.strictEqual(navigatedSession.selectedElement, null, 'selectedElement must be null on navigation');
  assert.strictEqual(navigatedSession.generatedPrompt, null, 'analysis prompt must be null on navigation');
  assert.strictEqual(navigatedSession.url, 'http://localhost:5173/pricing');
  console.log('     ✅ Navigation invalidation passed.');

  // Test 14c: Selecting a new element clears old analysis
  console.log('   - 14c. Selecting a new element clears old analysis...');
  let switchSession = handleElementSelected(createEmptySession(1, 'http://localhost:5173/'), ctaElement, 1);
  switchSession = handleAnalysisResult(switchSession, ctaPrompt);
  switchSession = handleVerificationResult(switchSession, ctaVerificationReport);
  assert.strictEqual(switchSession.selectedElement?.id, 'el-cta-1');
  assert.ok(switchSession.generatedPrompt, 'Initial CtaButton prompt present');
  assert.ok(switchSession.verificationReport, 'Initial CtaButton report present');

  // User selects PricingCard
  switchSession = handleElementSelected(switchSession, pricingElement, 1);
  assert.strictEqual(switchSession.selectedElement?.id, 'el-pricing-2', 'New element must be selected');
  assert.strictEqual(switchSession.generatedPrompt, null, 'Old CtaButton analysis prompt MUST be cleared');
  assert.strictEqual(switchSession.verificationReport, null, 'Old CtaButton verification report MUST be cleared');
  assert.strictEqual(switchSession.problemDescription, '', 'Problem description must be reset for new element');
  console.log('     ✅ Selecting new element cleared old analysis and verification.');

  // Test 14d: Old verification result cannot appear for a new element
  console.log('   - 14d. Old verification result cannot appear for a new element...');
  // Attempting to apply ctaVerificationReport (beforeId: 'el-cta-1') to switchSession (current: 'el-pricing-2')
  const rejectedVerificationSession = handleVerificationResult(switchSession, ctaVerificationReport);
  assert.strictEqual(
    rejectedVerificationSession.verificationReport,
    null,
    'Mismatched verification report must be rejected'
  );

  // Applying matching verification report
  const pricingVerificationReport: any = {
    beforeId: 'el-pricing-2',
    afterId: 'el-pricing-2-after',
    selector: 'button.pricing-tier-btn',
    componentName: 'PricingCard',
    hasDetectedChanges: true,
    checks: [],
  };
  const acceptedVerificationSession = handleVerificationResult(switchSession, pricingVerificationReport);
  assert.strictEqual(
    acceptedVerificationSession.verificationReport?.beforeId,
    'el-pricing-2',
    'Matching verification report must be accepted'
  );
  console.log('     ✅ Old verification prevented from appearing for new element.');

  // Test 14e: Current element + current analysis remain synchronized
  console.log('   - 14e. Current element + current analysis remain synchronized...');
  // Mismatched check: Cta prompt on PricingCard element
  assert.strictEqual(
    isAnalysisSynchronizedWithElement(pricingElement, ctaPrompt),
    false,
    'PricingCard element + CtaButton prompt must NOT be considered synchronized'
  );
  // Matched check: Pricing prompt on PricingCard element
  assert.strictEqual(
    isAnalysisSynchronizedWithElement(pricingElement, pricingPrompt),
    true,
    'PricingCard element + PricingCard prompt must be considered synchronized'
  );
  // Matched check: Cta prompt on CtaButton element
  assert.strictEqual(
    isAnalysisSynchronizedWithElement(ctaElement, ctaPrompt),
    true,
    'CtaButton element + CtaButton prompt must be considered synchronized'
  );
  // Null element check
  assert.strictEqual(
    isAnalysisSynchronizedWithElement(null, ctaPrompt),
    false,
    'Null element + prompt must NOT be considered synchronized'
  );

  // Session rejection of unsynchronized analysis
  const sessionWithPricing = handleElementSelected(createEmptySession(1), pricingElement);
  const resultAfterStalePrompt = handleAnalysisResult(sessionWithPricing, ctaPrompt);
  assert.strictEqual(
    resultAfterStalePrompt.generatedPrompt,
    null,
    'Session must reject analysis belonging to a different element'
  );

  const resultAfterCorrectPrompt = handleAnalysisResult(sessionWithPricing, pricingPrompt);
  assert.strictEqual(
    resultAfterCorrectPrompt.generatedPrompt?.elementId,
    'el-pricing-2',
    'Session must accept synchronized analysis for current element'
  );
  console.log('     ✅ Current element and current analysis synchronization validated.');

  // SR-1. Test loopback-only listener configuration
  console.log('\n16. Testing loopback-only listener configuration...');

  // 16a. Host validation (valid IPv4/IPv6 loopback + rejected wildcards, LAN/public IPs, hostnames, whitespace)
  assert.strictEqual(validateLoopbackHost(), '127.0.0.1');
  assert.strictEqual(validateLoopbackHost(''), '127.0.0.1');
  assert.strictEqual(validateLoopbackHost('127.0.0.1'), '127.0.0.1');
  assert.strictEqual(validateLoopbackHost(' 127.0.0.1 '), '127.0.0.1');
  assert.strictEqual(validateLoopbackHost('::1'), '::1');
  assert.strictEqual(validateLoopbackHost(' ::1 '), '::1');

  const invalidHosts = [
    '0.0.0.0',
    '::',
    '192.168.1.10',
    '10.0.0.5',
    '172.16.0.1',
    '8.8.8.8',
    '127.0.0.2',
    'localhost',
    'example.com',
    'dev.local',
    '[::1]',
    ' ',
    '   ',
    '\t\n',
  ];
  for (const unsafeHost of invalidHosts) {
    assert.throws(
      () => validateLoopbackHost(unsafeHost),
      /Unsafe UI Bridge host/,
      `Expected host ${JSON.stringify(unsafeHost)} to be rejected`
    );
  }
  assert.strictEqual(config.httpHost, validateLoopbackHost(process.env.HOST));

  // 16b. Loopback URL & standalone MCP host alignment formatting (IPv4 & IPv6)
  assert.strictEqual(formatLoopbackHostForUrl('127.0.0.1'), '127.0.0.1');
  assert.strictEqual(formatLoopbackHostForUrl('::1'), '[::1]');
  assert.strictEqual(
    buildLoopbackUrl('http', '127.0.0.1', 49152),
    'http://127.0.0.1:49152'
  );
  assert.strictEqual(
    buildLoopbackUrl('ws', '127.0.0.1', 49152, '/ws'),
    'ws://127.0.0.1:49152/ws'
  );
  assert.strictEqual(
    buildLoopbackUrl('http', '::1', 49152),
    'http://[::1]:49152'
  );
  assert.strictEqual(
    buildLoopbackUrl('ws', '::1', 49152, '/ws'),
    'ws://[::1]:49152/ws'
  );

  const ipv4StandaloneMcp = new UIBridgeMCPServer(true, {
    host: '127.0.0.1',
    port: 49152,
  });
  assert.strictEqual(ipv4StandaloneMcp.getBridgeBaseUrl(), 'http://127.0.0.1:49152');
  const ipv6StandaloneMcp = new UIBridgeMCPServer(true, {
    host: '::1',
    port: 49152,
  });
  assert.strictEqual(ipv6StandaloneMcp.getBridgeBaseUrl(), 'http://[::1]:49152');

  const mcpServerSource = fs.readFileSync(
    path.resolve(__dirname, '../src/mcp-server.ts'),
    'utf-8'
  );
  assert.ok(
    !mcpServerSource.includes('http://localhost:'),
    'Standalone MCP server must use configured loopback host instead of hardcoded localhost'
  );

  const bridgeIndexSource = fs.readFileSync(
    path.resolve(__dirname, '../src/index.ts'),
    'utf-8'
  );
  assert.ok(
    bridgeIndexSource.includes('runtimeServer.listen(port, host'),
    'Bridge HTTP/WebSocket server must listen with an explicit loopback host'
  );

  // 16c. Strengthened Vite host assertion (rejects quoted/unquoted wildcards and host: true)
  const demoViteSource = fs.readFileSync(
    path.resolve(__dirname, '../../demo-app/vite.config.ts'),
    'utf-8'
  );
  const wildcardHostPattern = /\bhost\s*:\s*(?:true|['"`]?(?:0\.0\.0\.0|::|\[::\])['"`]?)/i;
  assert.ok(
    !wildcardHostPattern.test(demoViteSource),
    'Demo Vite configuration must not use a wildcard or boolean true host'
  );
  for (const forbiddenSample of [
    "host: '0.0.0.0'",
    'host: "0.0.0.0"',
    'host: 0.0.0.0',
    "host: '::'",
    'host: "::"',
    'host: true',
  ]) {
    assert.ok(
      wildcardHostPattern.test(forbiddenSample),
      `Vite wildcard regex must catch ${forbiddenSample}`
    );
  }

  const viteHostAssignments = [...demoViteSource.matchAll(/\bhost\s*:\s*([^,\r\n}]+)/g)];
  assert.ok(
    viteHostAssignments.length >= 2,
    'Demo Vite config must explicitly set loopback host for both server and preview'
  );
  for (const match of viteHostAssignments) {
    const rawValue = match[1].trim();
    const unquoted = rawValue.replace(/^['"`]|['"`]$/g, '');
    assert.strictEqual(
      validateLoopbackHost(unquoted),
      '127.0.0.1',
      `Demo Vite host assignment "${rawValue}" must resolve to 127.0.0.1`
    );
  }

  // Runtime test helpers with deterministic cleanup
  const closeHttpServer = async (server: http.Server): Promise<void> => {
    if (!server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
  };

  const fetchHealth = (
    host: LoopbackHost,
    port: number
  ): Promise<{ statusCode?: number; body: string }> =>
    new Promise((resolve, reject) => {
      http
        .get({ host, port, path: '/health', agent: false }, (response) => {
          let body = '';
          response.setEncoding('utf-8');
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () => {
            resolve({ statusCode: response.statusCode, body });
          });
        })
        .on('error', reject);
    });

  const verifyWebSocketOpenAndClose = (
    wsUrl: string,
    origin: string,
    sessionToken: string
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl, { headers: { Origin: origin } });
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      socket.once('open', () => {
        socket.send(
          JSON.stringify({
            type: 'AUTH',
            payload: { token: sessionToken },
            timestamp: Date.now(),
          })
        );
      });
      socket.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'CONNECTION_ACK') {
            socket.once('close', () => finish());
            socket.close();
          } else if (msg.type === 'AUTH_ERROR') {
            finish(new Error(`WebSocket authentication rejected: ${msg.payload?.error || 'unknown'}`));
          }
        } catch (err: any) {
          finish(err);
        }
      });
      socket.once('error', (err) => finish(err));
    });

  const verifyStandaloneMcpLoopback = async (
    host: LoopbackHost,
    port: number,
    authDir: string,
    projectRoot: string
  ): Promise<void> => {
    const previousElement = wsServer.getLatestElement();
    wsServer.setLatestElement(mockElement);

    const standaloneMcp = new UIBridgeMCPServer(true, {
      host,
      port,
      authDir,
      projectRoot,
    });
    const standaloneServerInstance = (standaloneMcp as any).server;
    const [standaloneClientTransport, standaloneServerTransport] =
      InMemoryTransport.createLinkedPair();
    const standaloneClient = new Client(
      { name: 'sr1-standalone-mcp-test', version: '0.1.0' },
      { capabilities: {} }
    );

    try {
      await Promise.all([
        standaloneServerInstance.connect(standaloneServerTransport),
        standaloneClient.connect(standaloneClientTransport),
      ]);
      const result = await standaloneClient.callTool({
        name: 'get_selected_element',
        arguments: {},
      });
      const parsed = JSON.parse((result.content[0] as any).text);
      assert.strictEqual(parsed.status, 'selected');
      assert.strictEqual(parsed.id, 'hero-cta-button');
    } finally {
      await standaloneClient.close();
      await standaloneServerInstance.close();
      wsServer.setLatestElement(previousElement as any);
    }
  };

  const captureStartupLogs = async <T>(fn: () => Promise<T>): Promise<{ result: T; logs: string[] }> => {
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: any[]) => {
      logs.push(args.map(String).join(' '));
      originalLog(...args);
    };
    try {
      const result = await fn();
      return { result, logs };
    } finally {
      console.log = originalLog;
    }
  };

  // Isolated temporary auth directories so unit tests NEVER touch %LOCALAPPDATA%\ui-bridge
  const testExtId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const testExtOrigin = `chrome-extension://${testExtId}`;
  const sr1TempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-index-auth-'));
  const sr1FakeRepoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bridge-index-repo-'));

  try {
    // 16d. IPv4 runtime listener, HTTP /health, authenticated WebSocket, standalone MCP, EADDRINUSE conflict & isolated cleanup
    const ipv4AuthDir = path.join(sr1TempRoot, 'ipv4-auth');
    const conflictAuthDir = path.join(sr1TempRoot, 'conflict-auth');
    const ipv4AuthManager = new BridgeAuthManager({
      authDir: ipv4AuthDir,
      projectRoot: sr1FakeRepoRoot,
      allowedExtensionIds: [testExtId],
      host: '127.0.0.1',
      port: 0,
      enableTimers: false,
    });
    const conflictAuthManager = new BridgeAuthManager({
      authDir: conflictAuthDir,
      projectRoot: sr1FakeRepoRoot,
      allowedExtensionIds: [testExtId],
      host: '127.0.0.1',
      port: 0,
      enableTimers: false,
    });
    const ipv4WsServer = new UIBridgeWebSocketServer();
    const conflictWsServer = new UIBridgeWebSocketServer();
    let runtimeServer: http.Server | null = null;
    let conflictServer: http.Server | null = null;

    try {
      ipv4AuthManager.initialize(0);
      const ipv4PairingCode = fs.readFileSync(ipv4AuthManager.getPairingFilePath(), 'utf-8').trim();
      const ipv4Paired = ipv4AuthManager.consumePairingCode(ipv4PairingCode, testExtOrigin);
      assert.strictEqual(ipv4Paired.ok, true, 'IPv4 test pairing must succeed');
      if (!ipv4Paired.ok) throw new Error('IPv4 test pairing failed');

      const { result: startedServer, logs: ipv4Logs } = await captureStartupLogs(async () => {
        const server = startBridgeServer({
          port: 0,
          host: '127.0.0.1',
          wsServerInstance: ipv4WsServer,
          authManager: ipv4AuthManager,
        });
        await new Promise<void>((resolve, reject) => {
          if (server.listening) {
            resolve();
            return;
          }
          server.once('listening', () => resolve());
          server.once('error', (error) => reject(error));
        });
        return server;
      });
      runtimeServer = startedServer;

      const runtimeAddress = runtimeServer.address();
      assert.ok(runtimeAddress && typeof runtimeAddress === 'object');
      assert.strictEqual(
        runtimeAddress.address,
        '127.0.0.1',
        'Bridge HTTP/WebSocket server must be bound to IPv4 loopback'
      );
      const runtimePort = runtimeAddress.port;
      assert.ok(
        ipv4Logs.some((line) => line.includes(`http://127.0.0.1:${runtimePort}`)),
        'IPv4 startup log must preserve unbracketed HTTP URL'
      );
      assert.ok(
        ipv4Logs.some((line) => line.includes(`ws://127.0.0.1:${runtimePort}/ws`)),
        'IPv4 startup log must preserve unbracketed WebSocket URL'
      );

      const health = await fetchHealth('127.0.0.1', runtimePort);
      assert.strictEqual(health.statusCode, 200);
      assert.ok(health.body.includes('"status":"ok"'));

      await verifyWebSocketOpenAndClose(
        `ws://127.0.0.1:${runtimePort}/ws`,
        testExtOrigin,
        ipv4Paired.token
      );
      await verifyStandaloneMcpLoopback('127.0.0.1', runtimePort, ipv4AuthDir, sr1FakeRepoRoot);

      // Occupied port failure must not leak singleton WebSocket state or leave conflict resources open
      conflictServer = startBridgeServer({
        port: runtimePort,
        host: '127.0.0.1',
        wsServerInstance: conflictWsServer,
        authManager: conflictAuthManager,
      });
      const conflictErrorCode = await new Promise<string>((resolve, reject) => {
        conflictServer!.once('error', (error: any) => {
          resolve(error.code || 'UNKNOWN');
        });
        conflictServer!.once('listening', () => {
          reject(new Error('Occupied loopback port unexpectedly opened'));
        });
      });
      assert.strictEqual(
        conflictErrorCode,
        'EADDRINUSE',
        'Listener startup failure must be reported without wildcard fallback'
      );
      assert.strictEqual(
        (conflictWsServer as any).wss,
        null,
        'Failed conflict server must clean up its WebSocketServer instance'
      );
      assert.strictEqual(
        (wsServer as any).wss,
        null,
        'Global singleton wsServer must remain untouched by isolated runtime tests'
      );
    } finally {
      if (conflictServer) {
        await closeHttpServer(conflictServer);
      }
      conflictWsServer.closeServer();
      conflictAuthManager.dispose();
      if (runtimeServer) {
        await closeHttpServer(runtimeServer);
      }
      ipv4WsServer.closeServer();
      ipv4AuthManager.dispose();
    }
    assert.strictEqual(
      (ipv4WsServer as any).wss,
      null,
      'Closed IPv4 runtime server must clean up its WebSocketServer instance'
    );
    console.log('   ✅ IPv4 loopback host, HTTP health, authenticated WebSocket, standalone MCP, and failure cleanup verified.');

    // 16e. IPv6 (::1) runtime coverage (explicitly reports skipped if IPv6 loopback is unavailable)
    const ipv6UnavailableCodes = new Set([
      'EADDRNOTAVAIL',
      'EAFNOSUPPORT',
      'EPROTONOSUPPORT',
      'ENETUNREACH',
      'EINVAL',
    ]);
    const ipv6AuthDir = path.join(sr1TempRoot, 'ipv6-auth');
    const ipv6AuthManager = new BridgeAuthManager({
      authDir: ipv6AuthDir,
      projectRoot: sr1FakeRepoRoot,
      allowedExtensionIds: [testExtId],
      host: '::1',
      port: 0,
      enableTimers: false,
    });
    const ipv6WsServer = new UIBridgeWebSocketServer();
    let ipv6Server: http.Server | null = null;

    try {
      ipv6AuthManager.initialize(0);
      const ipv6PairingCode = fs.readFileSync(ipv6AuthManager.getPairingFilePath(), 'utf-8').trim();
      const ipv6Paired = ipv6AuthManager.consumePairingCode(ipv6PairingCode, testExtOrigin);
      assert.strictEqual(ipv6Paired.ok, true, 'IPv6 test pairing must succeed');
      if (!ipv6Paired.ok) throw new Error('IPv6 test pairing failed');

      const ipv6Attempt = await captureStartupLogs(async () => {
        const server = startBridgeServer({
          port: 0,
          host: '::1',
          wsServerInstance: ipv6WsServer,
          authManager: ipv6AuthManager,
        });
        ipv6Server = server;
        return await new Promise<
          { status: 'listening'; server: http.Server } | { status: 'skipped'; code: string; message: string }
        >((resolve, reject) => {
          if (server.listening) {
            resolve({ status: 'listening', server });
            return;
          }
          server.once('listening', () => resolve({ status: 'listening', server }));
          server.once('error', (error: NodeJS.ErrnoException) => {
            if (error.code && ipv6UnavailableCodes.has(error.code)) {
              resolve({
                status: 'skipped',
                code: error.code,
                message: error.message,
              });
            } else {
              reject(error);
            }
          });
        });
      });

      if (ipv6Attempt.result.status === 'skipped') {
        console.log(
          `   ⚠️ SKIPPED IPv6 (::1) runtime test: IPv6 loopback unavailable (${ipv6Attempt.result.code}: ${ipv6Attempt.result.message}).`
        );
      } else {
        const ipv6Address = ipv6Attempt.result.server.address();
        assert.ok(ipv6Address && typeof ipv6Address === 'object');
        assert.strictEqual(
          ipv6Address.address,
          '::1',
          'Bridge HTTP/WebSocket server must be bound to IPv6 loopback'
        );
        const ipv6Port = ipv6Address.port;
        assert.ok(
          ipv6Attempt.logs.some((line) => line.includes(`http://[::1]:${ipv6Port}`)),
          'IPv6 startup log must bracket HTTP URL as http://[::1]:<port>'
        );
        assert.ok(
          ipv6Attempt.logs.some((line) => line.includes(`ws://[::1]:${ipv6Port}/ws`)),
          'IPv6 startup log must bracket WebSocket URL as ws://[::1]:<port>/ws'
        );
        assert.ok(
          !ipv6Attempt.logs.some((line) => line.includes(`http://::1:${ipv6Port}`)),
          'IPv6 startup log must not emit unbracketed http://::1 URL'
        );

        const ipv6Health = await fetchHealth('::1', ipv6Port);
        assert.strictEqual(ipv6Health.statusCode, 200);
        assert.ok(ipv6Health.body.includes('"status":"ok"'));

        await verifyWebSocketOpenAndClose(
          `ws://[::1]:${ipv6Port}/ws`,
          testExtOrigin,
          ipv6Paired.token
        );
        await verifyStandaloneMcpLoopback('::1', ipv6Port, ipv6AuthDir, sr1FakeRepoRoot);
        console.log('   ✅ IPv6 (::1) loopback host, bracketed startup logs, HTTP health, authenticated WebSocket, and standalone MCP verified.');
      }
    } finally {
      if (ipv6Server) {
        await closeHttpServer(ipv6Server);
      }
      ipv6WsServer.closeServer();
      ipv6AuthManager.dispose();
    }
    assert.strictEqual(
      (ipv6WsServer as any).wss,
      null,
      'Closed IPv6 runtime server must clean up its WebSocketServer instance'
    );
    assert.strictEqual(
      (wsServer as any).wss,
      null,
      'Global singleton wsServer must remain clean after IPv6 runtime test'
    );
  } finally {
    fs.rmSync(sr1TempRoot, { recursive: true, force: true });
    fs.rmSync(sr1FakeRepoRoot, { recursive: true, force: true });
  }

  // 15. Testing UI Bridge Staged Task & Antigravity MCP Integration
  console.log('\n15. Testing Staged Task & Antigravity MCP Integration...');

  function callRouter(method: 'get' | 'post' | 'delete', routePath: string, body: any = {}, query: any = {}): Promise<{ status: number; data: any }> {
    return new Promise((resolve) => {
      const req: any = {
        method: method.toUpperCase(),
        url: routePath,
        originalUrl: routePath,
        path: routePath,
        body,
        query,
        headers: {},
      };
      let statusCode = 200;
      const res: any = {
        status: (code: number) => {
          statusCode = code;
          return res;
        },
        json: (data: any) => {
          resolve({ status: statusCode, data });
          return res;
        },
        send: (data: any) => {
          resolve({ status: statusCode, data });
          return res;
        },
      };
      apiRouter.handle(req, res, () => {
        resolve({ status: 404, data: { error: 'Not Found' } });
      });
    });
  }

  const testElement: SelectedElement = {
    ...ctaElement,
    pageSessionId: 'session_test_42',
    page: {
      url: 'http://localhost:5173/dashboard',
      pathname: '/dashboard',
      hash: '',
      search: '',
      title: 'ApexMetrics Dashboard',
    },
    source: {
      componentName: 'CtaButton',
      fileName: 'src/components/CtaButton.tsx',
      lineNumber: 12,
      columnNumber: 5,
      componentHierarchy: ['App', 'Dashboard', 'CtaButton'],
    },
  };

  const aiEngineInstance = new AIEngine();
  const generatedTestPrompt = await aiEngineInstance.generateCodingPrompt(
    testElement,
    null,
    'The button text has zero contrast against the light gray background; change background to dark indigo with white text.'
  );

  const testPrompt: any = {
    ...generatedTestPrompt,
    elementId: 'el-cta-1',
    pageSessionId: 'session_test_42',
  };

  // Test 15a: Missing prompt rejected
  console.log('   - 15a. Missing prompt rejected...');
  wsServer.setLatestElement(testElement);
  wsServer.setLatestPrompt(null as any);
  const missingPromptRes = await callRouter('post', '/api/stage-task', {
    element: testElement,
    prompt: null,
  });
  assert.strictEqual(missingPromptRes.status, 400, 'Missing prompt must return 400');
  assert.strictEqual(missingPromptRes.data.success, false);
  assert.ok(missingPromptRes.data.error.includes('Missing generated AI prompt'));
  console.log('     ✅ Missing prompt correctly rejected.');

  // Test 15b: Stale element rejected (prompt elementId mismatch)
  console.log('   - 15b. Stale element rejected...');
  const mismatchedElementPrompt = {
    ...testPrompt,
    elementId: 'el-pricing-2',
  };
  const staleElementRes = await callRouter('post', '/api/stage-task', {
    element: testElement,
    prompt: mismatchedElementPrompt,
  });
  assert.strictEqual(staleElementRes.status, 400, 'Stale element must return 400');
  assert.strictEqual(staleElementRes.data.success, false);
  assert.ok(staleElementRes.data.error.toLowerCase().includes('stale element'));
  console.log('     ✅ Stale element correctly rejected.');

  // Test 15c: Stale page session rejected
  console.log('   - 15c. Stale page session rejected...');
  const staleSessionRes = await callRouter('post', '/api/stage-task', {
    element: testElement,
    prompt: testPrompt,
    pageSessionId: 'session_different_99',
  });
  assert.strictEqual(staleSessionRes.status, 400, 'Stale page session must return 400');
  assert.strictEqual(staleSessionRes.data.success, false);
  assert.ok(staleSessionRes.data.error.toLowerCase().includes('stale page session'));
  console.log('     ✅ Stale page session correctly rejected.');

  // Test 15d: Valid task staging
  console.log('   - 15d. Valid task staging...');
  wsServer.setLatestElement(testElement);
  wsServer.setLatestPrompt(testPrompt);
  const stageRes = await callRouter('post', '/api/stage-task', {
    element: testElement,
    prompt: testPrompt,
    userProblemDescription: 'Change button background to dark indigo and text to white',
    pageSessionId: 'session_test_42',
  });
  assert.strictEqual(stageRes.status, 200, 'Valid staging must return 200');
  assert.strictEqual(stageRes.data.success, true);
  assert.strictEqual(stageRes.data.message, 'Task staged for Antigravity.');

  const stagedTask = stageRes.data.task;
  assert.ok(stagedTask, 'Staged task must exist');

  // Verify all 13 required properties in Requirement 3
  assert.ok(stagedTask.taskId, 'Must contain taskId');
  assert.ok(stagedTask.selectedElement || stagedTask['selected element'], 'Must contain selected element');
  assert.strictEqual(stagedTask.elementId, 'el-cta-1', 'Must contain elementId');
  assert.strictEqual(stagedTask.component, 'CtaButton', 'Must contain component');
  assert.ok(stagedTask.sourceFile || stagedTask['source file'], 'Must contain source file');
  assert.ok(stagedTask.sourceLine != null && stagedTask.sourceColumn != null, 'Must contain source line/column');
  assert.strictEqual(stagedTask.pageUrl, 'http://localhost:5173/dashboard', 'Must contain page URL');
  assert.strictEqual(stagedTask.pageSessionId, 'session_test_42', 'Must contain pageSessionId');
  assert.ok(stagedTask.problemDescription, 'Must contain problem description');
  assert.strictEqual(stagedTask.generatedAIPrompt, testPrompt.fullPromptText, 'Must contain generated AI prompt');
  assert.ok(stagedTask.codeContext != null, 'Must contain code context');
  assert.ok(stagedTask.constraints, 'Must contain constraints');
  assert.ok(stagedTask.verificationRequirements, 'Must contain verification requirements');
  console.log('     ✅ Valid task staging and required properties verified.');

  // Test 15e: Task contains current element/session
  console.log('   - 15e. Task contains current element and session...');
  assert.strictEqual(stagedTask.elementId, testElement.id);
  assert.strictEqual(stagedTask.pageSessionId, testElement.pageSessionId);
  assert.strictEqual(stagedTask.pageUrl, testElement.page.url);
  console.log('     ✅ Current element and session confirmed in staged task.');

  // Test 15f: Staged task retrieval through MCP
  console.log('   - 15f. Staged task retrieval through MCP (prompts and tools)...');
  const mcpServer = new UIBridgeMCPServer(false);
  const serverInstance = (mcpServer as any).server;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client(
    { name: 'antigravity-test-client', version: '0.1.0' },
    { capabilities: {} }
  );

  await Promise.all([
    serverInstance.connect(serverTransport),
    mcpClient.connect(clientTransport),
  ]);

  // 1. Prompts discovery: ui_bridge_task
  const promptsResult = await mcpClient.listPrompts();
  const promptNames = promptsResult.prompts.map((p) => p.name);
  assert.ok(promptNames.includes('ui_bridge_task'), 'MCP prompt "ui_bridge_task" must be registered');

  // 2. Prompt retrieval: ui_bridge_task
  const promptContent = await mcpClient.getPrompt({
    name: 'ui_bridge_task',
    arguments: {},
  });
  assert.ok(promptContent.messages.length > 0, 'Prompt must return messages');
  const promptText = (promptContent.messages[0].content as any).text;
  assert.ok(promptText.includes('CtaButton'), 'Prompt must mention component');
  assert.ok(promptText.includes('Staged Task Context'), 'Prompt must contain staged task JSON context');

  // 3. Tools discovery: get_staged_task
  const toolsResult = await mcpClient.listTools();
  const toolNames = toolsResult.tools.map((t) => t.name);
  assert.ok(toolNames.includes('get_staged_task'), 'MCP tool "get_staged_task" must be registered');

  // 4. Tool invocation: get_staged_task
  const toolCallResult = await mcpClient.callTool({
    name: 'get_staged_task',
    arguments: {},
  });
  const toolData = JSON.parse((toolCallResult.content[0] as any).text);
  assert.strictEqual(toolData.status, 'staged_task_ready', 'Tool must return staged_task_ready');
  assert.strictEqual(toolData.task.taskId, stagedTask.taskId);
  assert.strictEqual(toolData.task.component, 'CtaButton');
  assert.strictEqual(toolData.task.elementId, 'el-cta-1');

  // 5. Unstaged / cleared behavior
  wsServer.clearStagedTask();
  const unstagedToolResult = await mcpClient.callTool({
    name: 'get_staged_task',
    arguments: {},
  });
  const unstagedData = JSON.parse((unstagedToolResult.content[0] as any).text);
  assert.strictEqual(unstagedData.status, 'no_staged_task');
  console.log('     ✅ MCP prompt and tool staged task retrieval validated.');

  // Test 15g: Copy Prompt still works
  console.log('   - 15g. Copy Prompt still works...');
  assert.ok(testPrompt.fullPromptText, 'fullPromptText must exist');
  assert.ok(testPrompt.fullPromptText.includes('### TARGET'), 'Must contain TARGET section');
  assert.ok(testPrompt.fullPromptText.includes('### VERIFICATION REQUIREMENTS'), 'Must contain VERIFICATION REQUIREMENTS section');
  assert.ok(testPrompt.fullPromptText.length > 50, 'Prompt body must be non-trivial for clipboard copying');
  console.log('     ✅ Copy Prompt format and preservation verified.');

  await mcpClient.close();
  await serverInstance.close();

  console.log('\n🎉 ALL UNIT TESTS PASSED SUCCESSFULLY!\n');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exitCode = 1;
});
