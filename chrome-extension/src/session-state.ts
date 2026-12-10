import { SelectedElement, StructuredAIPrompt, VerificationReport } from './types';

export interface InspectionSession {
  tabId: number | null;
  url: string;
  pageSessionId: string | null;
  timestamp: number;
  selectedElement: SelectedElement | null;
  elementId: string | null;
  problemDescription: string;
  generatedPrompt: StructuredAIPrompt | null;
  verificationReport: VerificationReport | null;
  verificationBaseline?: SelectedElement | null;
  isVerifying?: boolean;
  verificationError?: string | null;
}

/**
 * Creates a blank/idle inspection session.
 */
export function createEmptySession(
  tabId: number | null = null,
  url: string = '',
  pageSessionId: string | null = null
): InspectionSession {
  return {
    tabId,
    url,
    pageSessionId,
    timestamp: Date.now(),
    selectedElement: null,
    elementId: null,
    problemDescription: '',
    generatedPrompt: null,
    verificationReport: null,
    verificationBaseline: null,
    isVerifying: false,
    verificationError: null,
  };
}

/**
 * Invalidate session on page refresh or navigation.
 * Requirement 1: When the webpage is refreshed or navigated, invalidate previous inspection session.
 * Requirement 5: If the page reloads: selectedElement -> null, analysis -> null, verification -> idle/empty.
 */
export function handlePageReloadOrNavigate(
  currentSession: InspectionSession | null,
  tabId: number,
  newUrl: string,
  newPageSessionId?: string | null
): InspectionSession {
  return createEmptySession(tabId, newUrl, newPageSessionId || null);
}

/**
 * Handle selection of a new element.
 * Requirement 3: When a new element is selected, clear/invalidate previous analysis and verification unless they belong to exact same element/session.
 * Requirement 4: If selectedElement changes from CtaButton -> PricingCard, old CtaButton analysis MUST NOT remain visible.
 * Requirement 9: When a new element is selected: update selectedElement, clear old analysis, clear old prompt, clear old verification.
 */
export function handleElementSelected(
  currentSession: InspectionSession | null,
  newElement: SelectedElement,
  tabId?: number | null
): InspectionSession {
  const sessionTabId = tabId ?? currentSession?.tabId ?? null;
  const sessionUrl = newElement.page?.url || currentSession?.url || '';
  const pageSessionId = (newElement as any).pageSessionId || currentSession?.pageSessionId || null;

  const isSameElement = !!currentSession?.selectedElement?.id && currentSession.selectedElement.id === newElement.id;

  return {
    tabId: sessionTabId,
    url: sessionUrl,
    pageSessionId,
    timestamp: Date.now(),
    selectedElement: newElement,
    elementId: newElement.id,
    problemDescription: isSameElement ? (currentSession?.problemDescription || '') : '',
    generatedPrompt: isSameElement ? (currentSession?.generatedPrompt || null) : null,
    verificationReport: isSameElement ? (currentSession?.verificationReport || null) : null,
    verificationBaseline: isSameElement ? (currentSession?.verificationBaseline || null) : null,
    isVerifying: false,
    verificationError: null,
  };
}

/**
 * Handle incoming analysis result.
 * Requirement 8: Make sure selectedElement and analysis stay synchronized.
 */
export function handleAnalysisResult(
  currentSession: InspectionSession,
  prompt: StructuredAIPrompt
): InspectionSession {
  if (!currentSession.selectedElement) {
    return currentSession;
  }

  // Reject if prompt elementId is explicitly tagged for a different element
  if (prompt.elementId && currentSession.elementId && prompt.elementId !== currentSession.elementId) {
    console.warn(`[UI Bridge Session] Discarding analysis for element ${prompt.elementId}; current element is ${currentSession.elementId}`);
    return currentSession;
  }

  // Reject if prompt target/diagnosis doesn't match current selected element
  if (!isAnalysisSynchronizedWithElement(currentSession.selectedElement, prompt)) {
    console.warn(`[UI Bridge Session] Discarding unsynchronized analysis prompt`);
    return currentSession;
  }

  return {
    ...currentSession,
    generatedPrompt: prompt,
  };
}

/**
 * Handle incoming verification result.
 * Requirement 14d: Old verification result cannot appear for a new element.
 */
export function handleVerificationResult(
  currentSession: InspectionSession,
  report: VerificationReport
): InspectionSession {
  if (!currentSession.selectedElement) {
    return currentSession;
  }

  // If report indicates a specific beforeId, it must match the active selectedElement.id
  if (report.beforeId && currentSession.elementId && report.beforeId !== currentSession.elementId) {
    console.warn(`[UI Bridge Session] Discarding verification for ${report.beforeId}; active element is ${currentSession.elementId}`);
    return currentSession;
  }

  return {
    ...currentSession,
    verificationReport: report,
    isVerifying: false,
    verificationError: null,
  };
}

/**
 * Validates whether an analysis prompt belongs to and matches the currently selected element.
 * Requirement 8 & 14e: current element + current analysis remain synchronized.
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
  const promptComp = prompt.diagnosis?.problem || prompt.target;

  if (elementComp && prompt.target) {
    // If prompt.target contains component info like "<CtaButton />" but current element is "<PricingCard />"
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
 * Checks if a session is valid for the current tab.
 */
export function isSessionValidForTab(
  session: InspectionSession | null,
  activeTabId?: number | null,
  activeUrl?: string | null
): boolean {
  if (!session) return false;
  if (activeTabId != null && session.tabId != null && session.tabId !== activeTabId) {
    return false;
  }
  if (activeUrl && session.url) {
    try {
      const u1 = new URL(activeUrl);
      const u2 = new URL(session.url);
      if (u1.origin !== u2.origin || u1.pathname !== u2.pathname) {
        return false;
      }
    } catch {
      // url parse fallback
    }
  }
  return true;
}
