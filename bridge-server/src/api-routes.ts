import { Router, Request, Response } from 'express';
import { wsServer } from './ws-server.js';
import { sourceMapper } from './source-mapper.js';
import { sourceAnalyzer } from './source-analyzer.js';
import { aiEngine } from './ai-engine.js';
import { snapshotDiffEngine } from './snapshot-diff.js';
import { BridgeAuthManager } from './auth.js';
import { AuthenticatedRequestContext } from './http-security.js';
import { ProblemReportRequest, SelectedElement, StagedTask, StageTaskRequest, StructuredAIPrompt } from './types/index.js';

export const apiRouter = Router();

/**
 * Creates the SR-2 pairing and session rotation router backed by BridgeAuthManager.
 */
export function createAuthRouter(authManager: BridgeAuthManager): Router {
  const authRouter = Router();

  authRouter.post('/api/auth/pair', (req: Request, res: Response) => {
    const pairingCode = typeof req.body?.pairingCode === 'string' ? req.body.pairingCode : '';
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

    const result = authManager.consumePairingCode(pairingCode, originHeader);
    if (!result.ok) {
      console.warn(`[Bridge Auth] Pairing rejected (reason=${result.reason})`);
      if (result.reason === 'origin_not_allowed') {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      sessionId: result.sessionId,
      token: result.token,
      expiresAt: result.expiresAt,
      absoluteExpiresAt: result.absoluteExpiresAt,
    });
  });

  authRouter.post('/api/auth/rotate', (req: Request, res: Response) => {
    const authContext = res.locals.auth as AuthenticatedRequestContext | undefined;
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

    if (!authContext || authContext.scope !== 'extension') {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const result = authManager.rotateExtensionSession(authContext.rawToken, originHeader);
    if (!result.ok) {
      console.warn(`[Bridge Auth] Rotation rejected (reason=${result.reason})`);
      if (result.reason === 'origin_not_allowed' || result.reason === 'origin_mismatch') {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      sessionId: result.sessionId,
      token: result.token,
      expiresAt: result.expiresAt,
      graceExpiresAt: result.graceExpiresAt,
      absoluteExpiresAt: result.absoluteExpiresAt,
    });
  });

  return authRouter;
}

/**
 * Validates whether an analysis prompt belongs to and matches the currently selected element.
 */
export function isAnalysisSynchronizedWithElement(
  element: SelectedElement | null,
  prompt: StructuredAIPrompt | null
): boolean {
  if (!element && !prompt) return true;
  if (!element || !prompt) return false;

  // Check elementId if attached to prompt
  if (prompt.elementId && element.id && prompt.elementId !== element.id) {
    return false;
  }

  // Check component name mismatch
  const elementComp = element.source?.componentName;
  if (elementComp && prompt.target) {
    const targetCompMatch = prompt.target.match(/<([A-Za-z0-9_]+)\s*\/>/);
    if (targetCompMatch && targetCompMatch[1]) {
      if (targetCompMatch[1].toLowerCase() !== elementComp.toLowerCase()) {
        return false;
      }
    }
  }

  // Check source file mismatch
  const elementFile = element.source?.fileName;
  const promptFile = prompt.diagnosis?.affectedFile;
  if (elementFile && promptFile) {
    const cleanElementFile = elementFile.replace(/\\/g, '/').split('/').pop();
    const cleanPromptFile = promptFile.replace(/\\/g, '/').split('/').pop();
    if (cleanElementFile && cleanPromptFile && cleanElementFile !== cleanPromptFile) {
      return false;
    }
  }

  return true;
}

/**
 * Minimal unauthenticated loopback health check endpoint (Host-validated in HTTP middleware)
 */
apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'ui-bridge-server',
  });
});

/**
 * Ingest element inspection payload
 */
apiRouter.post('/api/inspect', (req: Request, res: Response) => {
  const elementData: SelectedElement = req.body;

  if (!elementData || (!elementData.element && !(elementData as any).tagName)) {
    res.status(400).json({ error: 'Invalid inspection payload' });
    return;
  }

  wsServer.setLatestElement(elementData);

  // Broadcast to WS clients
  wsServer.broadcast({
    type: 'ELEMENT_SELECTED',
    payload: elementData,
    timestamp: Date.now(),
  });

  // Resolve source mapping preview
  const sourceInfo = elementData.source || (elementData as any).reactMetadata;
  const mapping = sourceMapper.resolveSourceLocation(sourceInfo);
  const context = mapping ? sourceAnalyzer.extractContext(mapping) : null;

  res.json({
    success: true,
    elementId: elementData.id,
    mapping,
    hasSourceContext: !!context,
  });
});

/**
 * Retrieve latest active UI and prompt context (for MCP or extension)
 */
apiRouter.get('/api/latest-context', (_req: Request, res: Response) => {
  const element = wsServer.getLatestElement();
  const prompt = wsServer.getLatestPrompt();
  const sourceInfo = element ? element.source || (element as any).reactMetadata : null;
  const mapping = sourceInfo ? sourceMapper.resolveSourceLocation(sourceInfo) : null;
  const context = mapping ? sourceAnalyzer.extractContext(mapping) : null;

  res.json({
    hasContext: !!element,
    element,
    sourceMapping: mapping,
    sourceContext: context,
    latestPrompt: prompt,
  });
});

/**
 * Trigger problem analysis and prompt generation
 */
apiRouter.post('/api/analyze', async (req: Request, res: Response) => {
  const { elementData, userProblemDescription }: ProblemReportRequest = req.body;
  const targetElement = elementData || wsServer.getLatestElement();

  if (!targetElement) {
    res.status(400).json({ error: 'No target element available for analysis' });
    return;
  }

  const sourceInfo = targetElement.source || (targetElement as any).reactMetadata;
  const mapping = sourceMapper.resolveSourceLocation(sourceInfo);
  const sourceContext = mapping ? sourceAnalyzer.extractContext(mapping) : null;

  try {
    const promptResult = await aiEngine.generateCodingPrompt(
      targetElement,
      sourceContext,
      userProblemDescription || 'Visual defect'
    );

    wsServer.setLatestPrompt(promptResult);

    // Broadcast result
    wsServer.broadcast({
      type: 'ANALYSIS_RESULT',
      payload: promptResult,
      timestamp: Date.now(),
    });

    res.json({
      success: true,
      prompt: promptResult,
      sourceMapping: mapping,
    });
  } catch (error) {
    console.error('[API] Analysis failed:', error);
    res.status(500).json({ error: 'Failed to generate prompt' });
  }
});

import { verificationEngine } from './verification.js';

/**
 * Record a snapshot
 */
apiRouter.post('/api/snapshot', (req: Request, res: Response) => {
  const snapshot = req.body;
  if (!snapshot || !snapshot.id || !snapshot.label) {
    res.status(400).json({ error: 'Invalid snapshot data' });
    return;
  }

  snapshotDiffEngine.recordSnapshot(snapshot);
  res.json({ success: true, snapshotId: snapshot.id });
});

/**
 * Compare snapshots
 */
apiRouter.get('/api/snapshot/compare', (req: Request, res: Response) => {
  const beforeId = req.query.beforeId as string;
  const afterId = req.query.afterId as string;

  if (beforeId && afterId) {
    const result = snapshotDiffEngine.compareSnapshots(beforeId, afterId);
    res.json(result || { error: 'Snapshots not found' });
    return;
  }

  const latest = snapshotDiffEngine.getLatestPair();
  if (latest.before && latest.after) {
    const result = snapshotDiffEngine.compareSnapshots(latest.before.id, latest.after.id);
    res.json(result);
  } else {
    res.status(404).json({ error: 'Insufficient snapshots for comparison' });
  }
});

/**
 * Set verification baseline (BEFORE state)
 */
apiRouter.post('/api/verify/baseline', (req: Request, res: Response) => {
  const element: SelectedElement = req.body?.element || wsServer.getLatestElement();
  if (!element) {
    res.status(400).json({ error: 'No element provided or available in session for baseline' });
    return;
  }

  verificationEngine.setBaseline(element);

  // Broadcast baseline recording
  wsServer.broadcast({
    type: 'VERIFICATION_BASELINE_RECORD',
    payload: { elementId: element.id, selector: element.element.cssSelector, timestamp: Date.now() },
    timestamp: Date.now(),
  });

  res.json({ success: true, elementId: element.id, selector: element.element.cssSelector });
});

/**
 * Execute verification compare (AFTER state vs BEFORE baseline)
 */
apiRouter.post('/api/verify/compare', (req: Request, res: Response) => {
  if (req.body?.beforeElement) {
    verificationEngine.setBaseline(req.body.beforeElement);
  }
  const afterElement: SelectedElement = req.body?.afterElement || wsServer.getLatestElement();
  const baseline = verificationEngine.getBaseline();

  if (!baseline) {
    res.status(400).json({ error: 'No baseline element recorded. Set baseline first.' });
    return;
  }
  if (!afterElement) {
    res.status(400).json({ error: 'No afterElement provided or active in session.' });
    return;
  }

  try {
    const report = verificationEngine.verifyAgainstBaseline(afterElement);

    // Broadcast verification report to all connected clients (panel, agents)
    wsServer.broadcast({
      type: 'VERIFICATION_RESULT',
      payload: report,
      timestamp: Date.now(),
    });

    res.json({ success: true, report });
  } catch (err: any) {
    console.error('[API] Verification failed:', err?.name || 'Error');
    res.status(500).json({ error: 'Verification failed' });
  }
});

/**
 * Retrieve latest verification report
 */
apiRouter.get('/api/verify/latest', (_req: Request, res: Response) => {
  res.json({
    report: verificationEngine.getLatestReport(),
    baseline: verificationEngine.getBaseline(),
  });
});

/**
 * Stage a UI Bridge task for Antigravity Agent consumption
 */
apiRouter.post('/api/stage-task', (req: Request, res: Response) => {
  const body = req.body || {};
  const targetElement: SelectedElement = body.element || wsServer.getLatestElement();
  const prompt: StructuredAIPrompt = body.prompt || wsServer.getLatestPrompt();

  // 1. Missing element check
  if (!targetElement || !targetElement.id) {
    res.status(400).json({
      success: false,
      error: 'Missing selected element. Please inspect a UI element first.',
    });
    return;
  }

  // 2. Missing prompt check
  if (!prompt || !prompt.fullPromptText || !prompt.fullPromptText.trim()) {
    res.status(400).json({
      success: false,
      error: 'Missing generated AI prompt. Generate an AI prompt before staging for Antigravity.',
    });
    return;
  }

  // 3. Stale element checks
  if (prompt.elementId && targetElement.id && prompt.elementId !== targetElement.id) {
    res.status(400).json({
      success: false,
      error: `Stale element rejected: prompt was generated for element '${prompt.elementId}', but current element is '${targetElement.id}'.`,
    });
    return;
  }

  if (!isAnalysisSynchronizedWithElement(targetElement, prompt)) {
    res.status(400).json({
      success: false,
      error: 'Stale element rejected: prompt does not match the currently selected element.',
    });
    return;
  }

  const serverElement = wsServer.getLatestElement();
  if (serverElement && serverElement.id && targetElement.id && targetElement.id !== serverElement.id) {
    res.status(400).json({
      success: false,
      error: `Stale element rejected: requested element '${targetElement.id}' does not match active element '${serverElement.id}'.`,
    });
    return;
  }

  // 4. Stale page session checks
  const elementSessionId = (targetElement as any).pageSessionId;
  const promptSessionId = (prompt as any).pageSessionId;
  const requestedSessionId = body.pageSessionId;

  if (elementSessionId && promptSessionId && elementSessionId !== promptSessionId) {
    res.status(400).json({
      success: false,
      error: `Stale page session rejected: element belongs to session '${elementSessionId}' but prompt belongs to session '${promptSessionId}'.`,
    });
    return;
  }

  if (requestedSessionId) {
    if (elementSessionId && elementSessionId !== requestedSessionId) {
      res.status(400).json({
        success: false,
        error: `Stale page session rejected: requested session '${requestedSessionId}' does not match element session '${elementSessionId}'.`,
      });
      return;
    }
    if (promptSessionId && promptSessionId !== requestedSessionId) {
      res.status(400).json({
        success: false,
        error: `Stale page session rejected: requested session '${requestedSessionId}' does not match prompt session '${promptSessionId}'.`,
      });
      return;
    }
  }

  if (serverElement && (serverElement as any).pageSessionId && elementSessionId && (serverElement as any).pageSessionId !== elementSessionId) {
    res.status(400).json({
      success: false,
      error: `Stale page session rejected: element session '${elementSessionId}' does not match active server session '${(serverElement as any).pageSessionId}'.`,
    });
    return;
  }

  // 5. Source mapping and context resolution
  const sourceInfo = targetElement.source || (targetElement as any).reactMetadata;
  const mapping = sourceMapper.resolveSourceLocation(sourceInfo);
  const sourceContext = mapping ? sourceAnalyzer.extractContext(mapping) : null;

  const component = mapping?.componentName || sourceInfo?.componentName || targetElement.element?.tagName || 'UnknownComponent';
  const sourceFile = mapping?.originalFileName || sourceInfo?.fileName || '';
  const sourceLine = mapping?.lineNumber || sourceInfo?.lineNumber || 0;
  const sourceColumn = mapping?.columnNumber || sourceInfo?.columnNumber || 0;
  const sourceLineColumnStr = sourceFile ? `${sourceFile}:${sourceLine}:${sourceColumn}` : 'unavailable';

  const problemDescription =
    body.userProblemDescription ||
    prompt.problem ||
    prompt.diagnosis?.problem ||
    'Fix visual styling defect';

  const constraints =
    prompt.constraints ||
    prompt.diagnosis?.constraints ||
    'Preserve responsive layout, ensure accessibility contrast ratios, and maintain CSS isolation.';

  const verificationRequirements =
    prompt.verificationRequirements ||
    prompt.diagnosis?.verification ||
    'Re-inspect element in UI Bridge, verify that computed styles match specifications, and ensure no regressions.';

  const codeContextStr = sourceContext?.surroundingCode || '';
  const pageUrl = targetElement.page?.url || '';
  const pageSessionId = promptSessionId || elementSessionId || requestedSessionId || `session_${Date.now()}`;
  const taskId = `task_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  // 6. Build StagedTask contract containing all 13 required items and alias keys
  const stagedTask: StagedTask = {
    taskId,
    elementId: targetElement.id,
    selectedElement: targetElement,
    component,
    sourceFile,
    sourceLine,
    sourceColumn,
    pageUrl,
    pageSessionId,
    problemDescription,
    generatedAIPrompt: prompt.fullPromptText,
    codeContext: codeContextStr,
    constraints,
    verificationRequirements,
    stagedAt: Date.now(),

    // Explicit key aliases
    'selected element': targetElement,
    'source file': sourceFile,
    'source line/column': sourceLineColumnStr,
    'page URL': pageUrl,
    'problem description': problemDescription,
    'generated AI prompt': prompt.fullPromptText,
    'code context': codeContextStr,
    'verification requirements': verificationRequirements,
  };

  // 7. Save into wsServer in-memory store
  wsServer.setStagedTask(stagedTask);

  // Broadcast to all connected clients
  wsServer.broadcast({
    type: 'TASK_STAGED',
    payload: stagedTask,
    timestamp: Date.now(),
  });

  res.json({
    success: true,
    message: 'Task staged for Antigravity.',
    task: stagedTask,
  });
});

/**
 * Retrieve currently staged task
 */
apiRouter.get('/api/staged-task', (_req: Request, res: Response) => {
  const task = wsServer.getLatestStagedTask();
  res.json({
    hasStagedTask: !!task,
    task: task || null,
  });
});

/**
 * Clear currently staged task
 */
apiRouter.delete('/api/staged-task', (_req: Request, res: Response) => {
  wsServer.clearStagedTask();
  res.json({
    success: true,
    message: 'Staged task cleared.',
  });
});

