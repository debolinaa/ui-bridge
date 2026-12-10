import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'assert';
import { UIBridgeMCPServer } from './bridge-server/dist/mcp-server.js';
import { wsServer } from './bridge-server/dist/ws-server.js';
import { verificationEngine } from './bridge-server/dist/verification.js';
import { SelectedElement } from './bridge-server/dist/types/index.js';

async function runEndToEndVerification() {
  console.log('🧪 ========================================================');
  console.log('   UI BRIDGE: MCP LAYER & VERIFICATION STAGE TEST SUITE');
  console.log('========================================================\n');

  // 1. Instantiate MCP Server in embedded mode (isStandalone = false)
  const mcpServer = new UIBridgeMCPServer(false);
  const serverInstance = (mcpServer as any).server;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'ai-coding-agent', version: '0.1.0' },
    { capabilities: {} }
  );

  await Promise.all([
    serverInstance.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  // --- PART 1: MCP TOOLS DISCOVERY ---
  console.log('📋 [PART 1] Verifying MCP Tool Discovery...');
  const toolsResult = await client.listTools();
  const toolNames = toolsResult.tools.map((t) => t.name);

  const requiredTools = [
    'get_selected_element',
    'get_source_location',
    'get_computed_styles',
    'get_component_context',
    'get_page_context',
    'get_ui_issues',
    'get_viewport_state',
  ];

  for (const tool of requiredTools) {
    assert.ok(toolNames.includes(tool), `MCP tool "${tool}" must be registered`);
    console.log(`   ✓ Tool registered: ${tool}`);
  }

  // --- PART 2: UNSELECTED STATE HANDLING (ZERO HALLUCINATION) ---
  console.log('\n🔒 [PART 2] Testing Unselected State Handling across MCP tools...');
  wsServer.setLatestElement(null as any);

  const noSelectionResult = await client.callTool({
    name: 'get_selected_element',
    arguments: {},
  });
  const noSelectionData = JSON.parse((noSelectionResult.content[0] as any).text);
  assert.strictEqual(noSelectionData.status, 'no_selection');
  assert.ok(noSelectionData.error.includes('No UI element is currently selected'));
  assert.ok(noSelectionData.actionRequired, 'Must provide actionRequired guidance');
  console.log('   ✓ get_selected_element handled unselected state explicitly');

  const srcNoSelection = await client.callTool({ name: 'get_source_location', arguments: {} });
  const srcNoSelData = JSON.parse((srcNoSelection.content[0] as any).text);
  assert.strictEqual(srcNoSelData.status, 'no_selection');
  console.log('   ✓ get_source_location handled unselected state explicitly');

  // --- PART 3: CONNECTED SESSION INSPECTION (7 MCP TOOLS) ---
  console.log('\n🎯 [PART 3] Testing Connected UI Bridge Session with <DoctorCard />...');

  // Set BEFORE state element on session
  const doctorCardButton: SelectedElement = {
    id: 'selected_btn_book_appointment',
    timestamp: Date.now(),
    element: {
      tagName: 'BUTTON',
      id: 'btn-book-appointment',
      classList: ['btn-book-appointment'],
      attributes: { id: 'btn-book-appointment', class: 'btn-book-appointment' },
      text: 'Book Appointment',
      cssSelector: 'button#btn-book-appointment',
    },
    styles: {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(99, 102, 241)',
      font: {
        family: 'Plus Jakarta Sans, sans-serif',
        size: '14px',
        weight: '600',
        lineHeight: '21px',
        style: 'normal',
      },
      borderRadius: '10px',
      border: 'none',
      position: 'static',
      display: 'inline-flex',
      boxSizing: 'border-box',
      padding: { top: '12px', right: '24px', bottom: '12px', left: '24px', shorthand: '12px 24px 12px 24px' },
      margin: { top: '0px', right: '0px', bottom: '0px', left: '0px', shorthand: '0px 0px 0px 0px' },
      zIndex: 'auto',
      overflow: 'visible',
      opacity: '1',
      boxShadow: '0 4px 14px rgba(99, 102, 241, 0.4)',
      rawComputed: {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(99, 102, 241)',
        fontSize: '14px',
      },
    },
    layout: { width: 184, height: 48, x: 720, y: 840, top: 840, left: 720, right: 904, bottom: 888 },
    hierarchy: [
      { tagName: 'main', classes: ['container'] },
      { tagName: 'section', id: 'doctors', classes: [] },
      { tagName: 'div', classes: ['doctor-card'] },
    ],
    viewport: { width: 1440, height: 900, scrollX: 0, scrollY: 400, devicePixelRatio: 2 },
    page: {
      url: 'http://localhost:5173/doctors',
      pathname: '/doctors',
      hash: '',
      search: '',
      title: 'ApexMetrics Telehealth',
    },
    source: {
      componentName: 'DoctorCard',
      fileName: 'src/components/DoctorCard.tsx',
      lineNumber: 47,
      columnNumber: 9,
      componentHierarchy: ['App', 'DoctorCard'],
    },
  };

  wsServer.setLatestElement(doctorCardButton);

  // Tool 1: get_selected_element
  const elRes = await client.callTool({ name: 'get_selected_element', arguments: {} });
  const elData = JSON.parse((elRes.content[0] as any).text);
  assert.strictEqual(elData.status, 'selected');
  assert.strictEqual(elData.tagName, 'BUTTON');
  assert.strictEqual(elData.id, 'btn-book-appointment');
  assert.strictEqual(elData.layout.width, 184);
  console.log(`   ✓ get_selected_element: <${elData.tagName}#${elData.id}> (${elData.layout.width}x${elData.layout.height}px)`);

  // Tool 2: get_source_location
  const srcRes = await client.callTool({ name: 'get_source_location', arguments: {} });
  const srcData = JSON.parse((srcRes.content[0] as any).text);
  assert.strictEqual(srcData.status, 'mapped');
  assert.strictEqual(srcData.componentName, 'DoctorCard');
  assert.strictEqual(srcData.sourceFile, 'src/components/DoctorCard.tsx');
  assert.strictEqual(srcData.lineNumber, 47);
  assert.strictEqual(srcData.fileExistsOnDisk, true);
  console.log(`   ✓ get_source_location: ${srcData.componentName} -> ${srcData.sourceFile}:${srcData.lineNumber}`);

  // Tool 3: get_computed_styles
  const styleRes = await client.callTool({ name: 'get_computed_styles', arguments: {} });
  const styleData = JSON.parse((styleRes.content[0] as any).text);
  assert.strictEqual(styleData.colors.backgroundColor, 'rgb(99, 102, 241)');
  assert.strictEqual(styleData.boxModel.width, '184px');
  assert.strictEqual(styleData.typography.size, '14px');
  console.log(`   ✓ get_computed_styles: BoxModel ${styleData.boxModel.width}x${styleData.boxModel.height}, Color ${styleData.colors.color}`);

  // Tool 4: get_component_context
  const compRes = await client.callTool({ name: 'get_component_context', arguments: {} });
  const compData = JSON.parse((compRes.content[0] as any).text);
  assert.strictEqual(compData.componentName, 'DoctorCard');
  assert.ok(compData.codeExcerpt.annotatedSource.length > 0);
  console.log(`   ✓ get_component_context: Component <${compData.componentName} />, excerpt lines ${compData.codeExcerpt.startLine}-${compData.codeExcerpt.endLine}`);

  // Tool 5: get_page_context
  const pageRes = await client.callTool({ name: 'get_page_context', arguments: {} });
  const pageData = JSON.parse((pageRes.content[0] as any).text);
  assert.strictEqual(pageData.pathname, '/doctors');
  assert.strictEqual(pageData.title, 'ApexMetrics Telehealth');
  console.log(`   ✓ get_page_context: ${pageData.pathname} ("${pageData.title}")`);

  // Tool 6: get_ui_issues
  const issuesRes = await client.callTool({ name: 'get_ui_issues', arguments: {} });
  const issuesData = JSON.parse((issuesRes.content[0] as any).text);
  assert.ok(typeof issuesData.hasIssueReported === 'boolean');
  console.log(`   ✓ get_ui_issues: hasIssueReported = ${issuesData.hasIssueReported}`);

  // Tool 7: get_viewport_state
  const vpRes = await client.callTool({ name: 'get_viewport_state', arguments: {} });
  const vpData = JSON.parse((vpRes.content[0] as any).text);
  assert.strictEqual(vpData.viewport.width, 1440);
  assert.strictEqual(vpData.viewport.height, 900);
  assert.strictEqual(vpData.isVisibleInViewport, true);
  console.log(`   ✓ get_viewport_state: ${vpData.viewport.width}x${vpData.viewport.height}, visible = ${vpData.isVisibleInViewport}`);

  // Test 8: Source mapping unavailable behavior (Zero Hallucination)
  console.log('\n🔍 [PART 4] Testing Source Mapping Unavailable handling...');
  const unmappedElement: SelectedElement = {
    ...doctorCardButton,
    source: undefined,
  };
  wsServer.setLatestElement(unmappedElement);
  const unmappedRes = await client.callTool({ name: 'get_source_location', arguments: {} });
  const unmappedData = JSON.parse((unmappedRes.content[0] as any).text);
  assert.strictEqual(unmappedData.status, 'unavailable');
  assert.strictEqual(unmappedData.confidence, 'failed');
  assert.ok(unmappedData.message.includes('not found'));
  assert.ok(Array.isArray(unmappedData.possibleCauses));
  console.log('   ✓ Source mapping unavailable returns explicit status: "unavailable"');

  // --- PART 5: DETERMINISTIC VERIFICATION STAGE ---
  console.log('\n🔬 [PART 5] Testing Deterministic Verification Stage (BEFORE vs AFTER)...');

  // Step 1: Set BEFORE Baseline
  verificationEngine.setBaseline(doctorCardButton);
  assert.strictEqual(verificationEngine.getBaseline()?.id, doctorCardButton.id);
  console.log('   ✓ Recorded BEFORE baseline: DoctorCard button (width 184px, padding 12px 24px)');

  // Step 2: Simulate Developer/AI Code Modification & Vite Rebuild -> Re-inspect AFTER
  console.log('\n   Scenario A: Requested property changed (Width & Padding reduced, valid source location)');
  const modifiedButtonAfter: SelectedElement = {
    ...doctorCardButton,
    id: 'after_inspection_01',
    styles: {
      ...doctorCardButton.styles,
      backgroundColor: 'rgb(79, 70, 229)',
      padding: { top: '8px', right: '16px', bottom: '8px', left: '16px', shorthand: '8px 16px 8px 16px' },
    },
    layout: {
      ...doctorCardButton.layout,
      width: 140, // Changed from 184 to 140
      height: 40, // Changed from 48 to 40
      right: 860,
      bottom: 880,
    },
  };

  const reportA = verificationEngine.verifyAgainstBaseline(modifiedButtonAfter);

  // Validate deterministic summary
  console.log('   Deterministic Summary Items:');
  for (const s of reportA.summary) {
    console.log(`     ${s}`);
  }

  assert.strictEqual(reportA.hasDetectedChanges, true);
  assert.strictEqual(reportA.isRemapped, true);
  assert.strictEqual(reportA.sourceLocationValid, true);
  assert.strictEqual(reportA.responsivePreserved, true);

  assert.ok(reportA.summary.includes('✓ Requested property changed'));
  assert.ok(reportA.summary.includes('✓ Source location still valid'));
  assert.ok(reportA.summary.includes('✓ Responsive behavior preserved'));

  // Validate property diffs
  assert.strictEqual(reportA.differences.dimensions.width.before, 184);
  assert.strictEqual(reportA.differences.dimensions.width.after, 140);
  assert.strictEqual(reportA.differences.dimensions.width.delta, -44);
  assert.strictEqual(reportA.differences.padding.changed, true);
  console.log(`   ✓ Property diffs verified: width delta ${reportA.differences.dimensions.width.delta}px, padding changed`);

  // Step 3: Scenario B - Expected change NOT detected (code change failed or didn't alter styles)
  console.log('\n   Scenario B: Expected change NOT detected (Identical properties to before)');
  const unchangedButtonAfter: SelectedElement = {
    ...doctorCardButton,
    id: 'after_inspection_unchanged',
  };

  const reportB = verificationEngine.verifyAgainstBaseline(unchangedButtonAfter);
  for (const s of reportB.summary) {
    console.log(`     ${s}`);
  }

  assert.strictEqual(reportB.hasDetectedChanges, false);
  assert.ok(reportB.summary.includes('⚠ Expected change not detected'));
  assert.ok(reportB.summary.includes('✓ Source location still valid'));
  console.log('   ✓ Expected change not detected flagged deterministically');

  // Step 4: Scenario C - Element could not be remapped
  console.log('\n   Scenario C: Element could not be remapped (React metadata lost)');
  const unmappedButtonAfter: SelectedElement = {
    ...modifiedButtonAfter,
    id: 'after_inspection_unmapped',
    source: undefined,
  };

  const reportC = verificationEngine.verifyAgainstBaseline(unmappedButtonAfter);
  for (const s of reportC.summary) {
    console.log(`     ${s}`);
  }

  assert.strictEqual(reportC.isRemapped, false);
  assert.ok(reportC.summary.includes('⚠ Element could not be remapped'));
  console.log('   ✓ Remapping failure flagged deterministically');

  // Step 5: Test MCP tool `get_verification_report`
  console.log('\n   Scenario D: Retrieval of verification report via MCP tool...');
  // Restore reportA as latest
  verificationEngine.verifyAgainstBaseline(modifiedButtonAfter);

  const verifyToolRes = await client.callTool({ name: 'get_verification_report', arguments: {} });
  const verifyToolData = JSON.parse((verifyToolRes.content[0] as any).text);
  assert.strictEqual(verifyToolData.hasDetectedChanges, true);
  assert.strictEqual(verifyToolData.differences.dimensions.width.delta, -44);
  console.log('   ✓ MCP get_verification_report returned latest deterministic report to agent');

  await client.close();

  console.log('\n🎉 ========================================================');
  console.log('   ALL MCP TOOLS AND VERIFICATION STAGE TESTS PASSED!   ');
  console.log('========================================================\n');
}

runEndToEndVerification().catch((err) => {
  console.error('\n❌ Test Suite Failed:', err);
  process.exit(1);
});
