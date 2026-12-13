import React, { useState, useEffect, useRef } from 'react';
import {
  BridgeAuthStatus,
  SelectedElement,
  StructuredAIPrompt,
  VerificationReport,
  InspectionSession,
} from '../types';
import { isAnalysisSynchronizedWithElement } from '../session-state';

const DEFAULT_AUTH_STATUS: BridgeAuthStatus = {
  state: 'pairing_required',
  connected: false,
  paired: false,
  authError: null,
  extensionId: typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : null,
  expiresAt: null,
};

function getConnectionStatusDisplay(status: BridgeAuthStatus): {
  label: string;
  dotClass: string;
} {
  switch (status.state) {
    case 'connected':
      return { label: 'Connected', dotClass: 'dot-connected' };
    case 'connecting':
      return { label: 'Connecting...', dotClass: 'dot-warning' };
    case 'pairing_required':
      return { label: 'Pairing Required', dotClass: 'dot-warning' };
    case 'auth_error':
      return { label: 'Auth Error', dotClass: 'dot-disconnected' };
    case 'disconnected':
    default:
      return { label: 'Disconnected', dotClass: 'dot-disconnected' };
  }
}

export const App: React.FC = () => {
  const [authStatus, setAuthStatus] = useState<BridgeAuthStatus>(DEFAULT_AUTH_STATUS);
  const [pairingCodeInput, setPairingCodeInput] = useState<string>('');
  const [isPairing, setIsPairing] = useState<boolean>(false);
  const [isInspectActive, setIsInspectActive] = useState<boolean>(false);
  const [selectedElement, setSelectedElement] = useState<SelectedElement | null>(null);
  const [problemDescription, setProblemDescription] = useState<string>('');
  const [generatedPrompt, setGeneratedPrompt] = useState<StructuredAIPrompt | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [isStaging, setIsStaging] = useState<boolean>(false);
  const [staged, setStaged] = useState<boolean>(false);
  const [stagingError, setStagingError] = useState<string | null>(null);

  // Verification stage state
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [verificationReport, setVerificationReport] = useState<VerificationReport | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const verifyTimeoutRef = useRef<any>(null);

  useEffect(() => {
    // 1. Query initial connection & authentication status
    chrome.runtime.sendMessage({ action: 'GET_STATUS' }, (response) => {
      if (response?.authStatus) {
        setAuthStatus(response.authStatus);
      } else if (response && typeof response.connected === 'boolean') {
        setAuthStatus((prev) => ({
          ...prev,
          connected: response.connected,
          state: response.connected ? 'connected' : prev.state,
        }));
      }
    });

    // 2. Query active tab to retrieve validated session state
    // Requirement 1, 2, 5, 7, 10: Associate state with current tab, invalidate on reload/nav
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      const activeTabId = activeTab?.id ?? null;
      const activeUrl = activeTab?.url ?? '';

      chrome.runtime.sendMessage(
        { action: 'GET_SESSION_STATE', tabId: activeTabId, url: activeUrl },
        (res) => {
          if (res?.isValid && res?.session) {
            const session: InspectionSession = res.session;
            if (session.selectedElement) {
              setSelectedElement(session.selectedElement);
              setProblemDescription(session.problemDescription || '');

              // Strictly verify synchronization between element and prompt
              if (
                session.generatedPrompt &&
                isAnalysisSynchronizedWithElement(session.selectedElement, session.generatedPrompt)
              ) {
                setGeneratedPrompt(session.generatedPrompt);
              } else {
                setGeneratedPrompt(null);
              }

              // Strictly verify verification report matches current element
              if (
                session.verificationReport &&
                (!session.verificationReport.beforeId || session.verificationReport.beforeId === session.selectedElement.id)
              ) {
                setVerificationReport(session.verificationReport);
              } else {
                setVerificationReport(null);
              }
            } else {
              // Valid session exists for tab but no element is currently inspected (e.g. freshly loaded page)
              setSelectedElement(null);
              setGeneratedPrompt(null);
              setProblemDescription('');
              setVerificationReport(null);
            }
          } else {
            // Background session is empty or invalid for active tab - check storage with synchronization check
            chrome.storage.local.get(
              ['uiBridgeConnected', 'activeSession', 'latestElement', 'latestPrompt', 'latestVerificationReport'],
              (data) => {
                if (typeof data.uiBridgeConnected === 'boolean' && data.uiBridgeConnected) {
                  setAuthStatus((prev) =>
                    prev.state === 'connected' ? prev : { ...prev, connected: true, state: 'connected' }
                  );
                }

                const element: SelectedElement | null = data.activeSession?.selectedElement || data.latestElement || null;
                const prompt: StructuredAIPrompt | null = data.activeSession?.generatedPrompt || data.latestPrompt || null;
                const report: VerificationReport | null = data.activeSession?.verificationReport || data.latestVerificationReport || null;

                if (element) {
                  setSelectedElement(element);
                  // Ensure prompt belongs to this exact element
                  if (prompt && isAnalysisSynchronizedWithElement(element, prompt)) {
                    setGeneratedPrompt(prompt);
                  } else {
                    setGeneratedPrompt(null);
                  }

                  if (report && (!report.beforeId || report.beforeId === element.id)) {
                    setVerificationReport(report);
                  } else {
                    setVerificationReport(null);
                  }
                } else {
                  setSelectedElement(null);
                  setGeneratedPrompt(null);
                  setVerificationReport(null);
                }
              }
            );
          }
        }
      );
    });

    // 3. Handle runtime messages
    const messageListener = (message: any) => {
      if (message.action === 'BRIDGE_CONNECTION_STATUS') {
        const nextStatus: BridgeAuthStatus | undefined = message.authStatus;
        if (nextStatus) {
          setAuthStatus(nextStatus);
          if (nextStatus.state === 'auth_error' || nextStatus.state === 'pairing_required') {
            setIsInspectActive(false);
            setIsAnalyzing(false);
            setIsStaging(false);
            setIsVerifying(false);
            if (verifyTimeoutRef.current) {
              clearTimeout(verifyTimeoutRef.current);
              verifyTimeoutRef.current = null;
            }
          }
        } else if (typeof message.connected === 'boolean') {
          setAuthStatus((prev) => ({
            ...prev,
            connected: message.connected,
            state: message.connected ? 'connected' : 'disconnected',
          }));
        }
      }

      // Requirement 1 & 5: When page is refreshed/navigated, invalidate session
      if (message.action === 'SESSION_INVALIDATED') {
        setSelectedElement(null);
        setGeneratedPrompt(null);
        setProblemDescription('');
        setVerificationReport(null);
        setVerificationError(null);
        setIsInspectActive(false);
        setIsAnalyzing(false);
        setIsVerifying(false);
        setAnalysisError(null);
      }

      // Requirement 3, 4, 9: When a new element is selected, clear old analysis and verification
      if (message.action === 'ELEMENT_SELECTED') {
        setSelectedElement(message.element);
        setGeneratedPrompt(null); // ALWAYS clear old analysis on new element selection!
        setProblemDescription('');
        setVerificationReport(null); // ALWAYS clear old verification result!
        setVerificationError(null);
        setIsInspectActive(false);
        setAnalysisError(null);
        setStaged(false);
        setStagingError(null);
      }

      if (message.action === 'ANALYSIS_RESULT') {
        setIsAnalyzing(false);
        if (message.prompt?.error) {
          setAnalysisError(message.prompt.error);
        } else {
          // Requirement 8: Make sure element and analysis stay synchronized
          setSelectedElement((currentEl) => {
            if (currentEl && isAnalysisSynchronizedWithElement(currentEl, message.prompt)) {
              setGeneratedPrompt(message.prompt);
              setAnalysisError(null);
            } else {
              console.warn('[UI Bridge Popup] Discarding analysis for mismatched element');
            }
            return currentEl;
          });
        }
      }

      if (message.action === 'VERIFICATION_RESULT') {
        if (verifyTimeoutRef.current) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        setIsVerifying(false);

        // Requirement 14d: Old verification result cannot appear for a new element
        setSelectedElement((currentEl) => {
          if (currentEl && (!message.report.beforeId || message.report.beforeId === currentEl.id)) {
            setVerificationReport(message.report);
            setVerificationError(null);
          } else {
            console.warn('[UI Bridge Popup] Discarding verification result for different element');
          }
          return currentEl;
        });
      }

      if (message.action === 'VERIFICATION_ERROR') {
        if (verifyTimeoutRef.current) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        setIsVerifying(false);
        setVerificationError(message.error);
      }
    };

    chrome.runtime.onMessage.addListener(messageListener);
    return () => {
      chrome.runtime.onMessage.removeListener(messageListener);
      if (verifyTimeoutRef.current) {
        clearTimeout(verifyTimeoutRef.current);
        verifyTimeoutRef.current = null;
      }
    };
  }, []);

  const toggleInspect = () => {
    const nextState = !isInspectActive;
    setIsInspectActive(nextState);
    chrome.runtime.sendMessage({
      action: 'TOGGLE_INSPECT_MODE',
      active: nextState,
    });
  };

  const handleAnalyzePage = () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      const pageTitle = activeTab?.title || 'Current Page';
      const pageUrl = activeTab?.url || 'http://localhost:5173/';

      // If no element selected, create a page-level selected element representation
      if (!selectedElement) {
        const pageElement: SelectedElement = {
          id: `page_${Date.now()}`,
          timestamp: Date.now(),
          element: {
            tagName: 'BODY',
            classList: [],
            attributes: {},
            text: pageTitle,
            cssSelector: 'body',
          },
          styles: {
            color: '#f8fafc',
            backgroundColor: '#0b0f19',
            font: { family: 'sans-serif', size: '14px', weight: '400', lineHeight: '1.5', style: 'normal' },
            borderRadius: '0px',
            border: 'none',
            position: 'static',
            display: 'block',
            boxSizing: 'border-box',
            padding: { top: '0', right: '0', bottom: '0', left: '0', shorthand: '0' },
            margin: { top: '0', right: '0', bottom: '0', left: '0', shorthand: '0' },
            zIndex: 'auto',
            overflow: 'auto',
            opacity: '1',
            boxShadow: 'none',
            rawComputed: {},
          },
          layout: { width: 1440, height: 900, x: 0, y: 0, top: 0, left: 0, right: 1440, bottom: 900 },
          hierarchy: [{ tagName: 'html', classes: [] }],
          viewport: { width: 1440, height: 900, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
          page: { url: pageUrl, pathname: '/', hash: '', search: '', title: pageTitle },
          source: {
            componentName: 'App',
            fileName: 'src/App.tsx',
            lineNumber: 1,
            columnNumber: 1,
            componentHierarchy: ['App'],
          },
        };
        setSelectedElement(pageElement);
      }

      setProblemDescription((prev) => prev || 'Perform general layout and visual defect analysis on this view.');
    });
  };

  const triggerAnalysis = () => {
    if (!selectedElement) {
      setAnalysisError('Please inspect an element or click Analyze Page first.');
      return;
    }

    setIsAnalyzing(true);
    setAnalysisError(null);

    chrome.runtime.sendMessage({
      action: 'REQUEST_ANALYSIS',
      element: selectedElement,
      problemDescription: problemDescription.trim() || 'Fix visual and layout styling defect',
    });
  };

  const handleCopyPrompt = () => {
    if (!generatedPrompt) return;
    navigator.clipboard.writeText(generatedPrompt.fullPromptText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleStageForAntigravity = () => {
    if (!canStageTask || !selectedElement || !generatedPrompt) return;

    setIsStaging(true);
    setStagingError(null);

    chrome.runtime.sendMessage(
      {
        action: 'STAGE_TASK',
        element: selectedElement,
        prompt: generatedPrompt,
        problemDescription: problemDescription.trim() || 'Fix visual styling defect',
      },
      (res) => {
        setIsStaging(false);
        if (res && res.success) {
          setStaged(true);
          setTimeout(() => setStaged(false), 3000);
        } else {
          setStagingError(res?.error || 'Failed to stage task.');
          setTimeout(() => setStagingError(null), 3500);
        }
      }
    );
  };

  const source = selectedElement?.source;
  const sourceLocationText = source?.fileName
    ? `${source.fileName}${source.lineNumber ? `:${source.lineNumber}` : ''}`
    : '[Unresolved - No source metadata]';

  const handleVerifyChanges = () => {
    if (!selectedElement) {
      setVerificationError('Please select or inspect an element first to establish a baseline.');
      return;
    }
    setIsVerifying(true);
    setVerificationError(null);

    if (verifyTimeoutRef.current) {
      clearTimeout(verifyTimeoutRef.current);
    }
    verifyTimeoutRef.current = setTimeout(() => {
      setIsVerifying(false);
      setVerificationError('UI Bridge inspector is not available on this page. Refresh the page and try again.');
      verifyTimeoutRef.current = null;
    }, 5000);

    chrome.runtime.sendMessage(
      {
        action: 'TRIGGER_VERIFY',
        selector: selectedElement.element?.cssSelector || '',
        text: selectedElement.element?.text || '',
        beforeElement: selectedElement,
      },
      (res) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          if (verifyTimeoutRef.current) {
            clearTimeout(verifyTimeoutRef.current);
            verifyTimeoutRef.current = null;
          }
          setIsVerifying(false);
          setVerificationError('UI Bridge inspector is not available on this page. Refresh the page and try again.');
          return;
        }

        if (res && res.success === false) {
          if (verifyTimeoutRef.current) {
            clearTimeout(verifyTimeoutRef.current);
            verifyTimeoutRef.current = null;
          }
          setIsVerifying(false);
          setVerificationError(res.error || 'UI Bridge inspector is not available on this page. Refresh the page and try again.');
        }
      }
    );
  };

  const elementNameText = selectedElement
    ? `${selectedElement.element?.cssSelector || 'Selected Element'}${selectedElement.element?.text ? ` - "${selectedElement.element.text.slice(0, 45)}"` : ''}`
    : 'None selected';

  const layout = selectedElement?.layout || (selectedElement as any)?.dimensions;
  const sizeText = layout && layout.width != null && layout.height != null
    ? `${layout.width} × ${layout.height} px`
    : '—';

  // Synchronized check: only show analysis and prompt if belonging to currently selected element
  const isPromptSynchronized = !!(
    selectedElement &&
    generatedPrompt &&
    isAnalysisSynchronizedWithElement(selectedElement, generatedPrompt)
  );

  // Requirement 7: button must only work when current element and generated prompt belong to current tab/pageSessionId/elementId
  const canStageTask = !!(
    selectedElement &&
    selectedElement.id &&
    generatedPrompt &&
    isPromptSynchronized &&
    (!generatedPrompt.elementId || generatedPrompt.elementId === selectedElement.id) &&
    (!(generatedPrompt as any).pageSessionId || !(selectedElement as any).pageSessionId || (generatedPrompt as any).pageSessionId === (selectedElement as any).pageSessionId)
  );

  const handlePairBridge = (e: React.FormEvent) => {
    e.preventDefault();
    const submittedCode = pairingCodeInput.trim();
    if (!submittedCode || isPairing) return;

    // Clear secret from React component state immediately
    setPairingCodeInput('');
    setIsPairing(true);

    chrome.runtime.sendMessage(
      { action: 'PAIR_BRIDGE', pairingCode: submittedCode },
      (res) => {
        setIsPairing(false);
        if (res?.authStatus) {
          setAuthStatus(res.authStatus);
        } else if (res && !res.success) {
          setAuthStatus((prev) => ({
            ...prev,
            state: 'auth_error',
            connected: false,
            paired: false,
            authError: res.error || 'Pairing failed.',
          }));
        }
      }
    );
  };

  const statusDisplay = getConnectionStatusDisplay(authStatus);
  const needsPairing =
    authStatus.state === 'pairing_required' ||
    authStatus.state === 'auth_error' ||
    !authStatus.paired;

  return (
    <div className="dev-container">
      {/* 1. Header & Connection */}
      <header className="dev-header">
        <div className="dev-title">UI BRIDGE</div>
        <div className="dev-connection">
          <span className={`dev-status-dot ${statusDisplay.dotClass}`} />
          <span>{statusDisplay.label}</span>
        </div>
      </header>

      {/* 1b. Authentication & Pairing Recovery Panel */}
      {needsPairing && (
        <div className="dev-auth-card">
          <div className="dev-section-label">Bridge Authentication</div>
          {authStatus.authError && (
            <div className="dev-error" style={{ marginBottom: '6px' }}>
              <span>{authStatus.authError}</span>
            </div>
          )}
          <div className="dev-auth-hint">
            Paste the one-time pairing code from <code>pairing-code.txt</code> to connect securely.
          </div>
          {authStatus.extensionId && (
            <div className="dev-auth-ext-id" title={authStatus.extensionId}>
              Extension ID: <code>{authStatus.extensionId}</code>
            </div>
          )}
          <form onSubmit={handlePairBridge} className="dev-auth-form">
            <input
              type="password"
              autoComplete="off"
              className="dev-auth-input"
              value={pairingCodeInput}
              onChange={(e) => setPairingCodeInput(e.target.value)}
              placeholder="One-time pairing code..."
              disabled={isPairing}
            />
            <button
              type="submit"
              disabled={isPairing || !pairingCodeInput.trim()}
              className="dev-btn dev-btn-primary"
              style={{ flex: 'none' }}
            >
              {isPairing ? 'Pairing...' : 'Pair Bridge'}
            </button>
          </form>
        </div>
      )}

      {!needsPairing && authStatus.state === 'disconnected' && (
        <div className="dev-error">
          <span>Disconnected from local UI Bridge server. Reconnecting automatically...</span>
        </div>
      )}

      {/* 2. Actions */}
      <div>
        <div className="dev-section-label">Actions:</div>
        <div className="dev-actions-row">
          <button
            onClick={toggleInspect}
            className={`dev-btn ${isInspectActive ? 'active' : ''}`}
          >
            {isInspectActive ? 'Cancel Inspect (Esc)' : 'Inspect UI'}
          </button>
          <button onClick={handleAnalyzePage} className="dev-btn">
            Analyze Page
          </button>
          <button
            onClick={handleVerifyChanges}
            disabled={isVerifying || !selectedElement}
            className={`dev-btn ${isVerifying ? 'active' : ''}`}
            title="Re-inspects current element after rebuild and computes deterministic verification"
          >
            {isVerifying ? 'Verifying...' : 'Verify Changes'}
          </button>
        </div>
      </div>

      {/* 3. Selected Element */}
      <div>
        <div className="dev-section-label">Selected Element:</div>
        <div className="dev-element-block">
          <div className="dev-data-row">
            <span className="dev-data-key">Element:</span>
            <span className="dev-data-val dev-code" title={elementNameText}>{elementNameText}</span>
          </div>
          <div className="dev-data-row">
            <span className="dev-data-key">Component:</span>
            <span className="dev-data-val dev-code">
              {source?.componentName ? `<${source.componentName} />` : (selectedElement?.element?.tagName ? `<${selectedElement.element.tagName.toLowerCase()} />` : '—')}
            </span>
          </div>
          <div className="dev-data-row">
            <span className="dev-data-key">Source:</span>
            <span className="dev-data-val dev-code" title={sourceLocationText}>{sourceLocationText}</span>
          </div>
          <div className="dev-data-row">
            <span className="dev-data-key">Size:</span>
            <span className="dev-data-val dev-code">{sizeText}</span>
          </div>
        </div>
      </div>

      {/* 4. What Should Change? */}
      <div>
        <div className="dev-section-label">WHAT SHOULD CHANGE?</div>
        <textarea
          className="dev-textarea"
          value={problemDescription}
          onChange={(e) => setProblemDescription(e.target.value)}
          placeholder="Describe the desired visual/layout change..."
          rows={3}
        />
        <div className="dev-actions-row" style={{ marginTop: '6px' }}>
          <button
            onClick={triggerAnalysis}
            disabled={isAnalyzing}
            className="dev-btn dev-btn-primary"
          >
            {isAnalyzing ? 'Analyzing...' : 'Analyze'}
          </button>
          <button
            onClick={triggerAnalysis}
            disabled={isAnalyzing}
            className="dev-btn dev-btn-primary"
          >
            {isAnalyzing ? 'Analyzing...' : 'Ask AI'}
          </button>
        </div>
      </div>

      {/* Loading state */}
      {isAnalyzing && (
        <div className="dev-loading">
          Analyzing selected element & source context...
        </div>
      )}

      {/* Error state */}
      {analysisError && (
        <div className="dev-error">
          <span>{analysisError}</span>
          <button onClick={triggerAnalysis} className="dev-btn" style={{ padding: '2px 6px', flex: 'none' }}>
            Retry
          </button>
        </div>
      )}

      {/* 5. Diagnosis Breakdown (7 Items) - only shown when synchronized with selected element */}
      {isPromptSynchronized && generatedPrompt?.diagnosis && (
        <div>
          <div className="dev-section-label">Analysis:</div>
          <div className="dev-diagnosis-block">
            <div className="dev-diag-item">
              <div className="dev-diag-title">Problem</div>
              <div className="dev-diag-content">{generatedPrompt.diagnosis.problem}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Likely Cause</div>
              <div className="dev-diag-content">{generatedPrompt.diagnosis.likelyCause}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Affected File</div>
              <div className="dev-diag-content dev-code">{generatedPrompt.diagnosis.affectedFile}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Affected Location</div>
              <div className="dev-diag-content dev-code">{generatedPrompt.diagnosis.affectedLocation}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Recommended Change</div>
              <div className="dev-diag-content">{generatedPrompt.diagnosis.recommendedChange}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Constraints</div>
              <div className="dev-diag-content">{generatedPrompt.diagnosis.constraints}</div>
            </div>
            <div className="dev-diag-item">
              <div className="dev-diag-title">Verification</div>
              <div className="dev-diag-content">{generatedPrompt.diagnosis.verification}</div>
            </div>
          </div>
        </div>
      )}

      {/* 6. Generated Agent Prompt - only shown when synchronized with selected element */}
      {isPromptSynchronized && generatedPrompt && (
        <div>
          <div className="dev-prompt-header">
            <div className="dev-section-label" style={{ margin: 0 }}>GENERATED AGENT PROMPT</div>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <button
                onClick={handleStageForAntigravity}
                disabled={isStaging || !canStageTask}
                className={`dev-btn-copy ${staged ? 'copied' : ''}`}
                title="Stage this task in the UI Bridge server for Antigravity"
              >
                {staged ? 'Task staged for Antigravity.' : isStaging ? 'Staging...' : 'Send to Antigravity'}
              </button>
              <button
                onClick={handleCopyPrompt}
                className={`dev-btn-copy ${copied ? 'copied' : ''}`}
              >
                {copied ? 'Copied!' : 'Copy Prompt'}
              </button>
            </div>
          </div>
          {stagingError && (
            <div className="dev-error" style={{ margin: '4px 0', padding: '4px 8px', fontSize: '11px' }}>
              <span>{stagingError}</span>
            </div>
          )}
          <div className="dev-prompt-box">
            {generatedPrompt.fullPromptText}
          </div>
        </div>
      )}

      {/* 7. Verification Stage (Deterministic Before vs After) */}
      <div>
        <div className="dev-section-label">VERIFICATION (BEFORE / AFTER):</div>
        {isVerifying && (
          <div className="dev-loading" style={{ marginTop: '4px' }}>
            Re-inspecting element & computing deterministic diff...
          </div>
        )}

        {verificationError && (
          <div className="dev-error" style={{ marginTop: '4px' }}>
            <span>{verificationError}</span>
            <button onClick={handleVerifyChanges} className="dev-btn" style={{ padding: '2px 6px', flex: 'none' }}>
              Retry
            </button>
          </div>
        )}

        {verificationReport && !isVerifying && (
          <div className="dev-verify-block" style={{ marginTop: '4px' }}>
            {/* Concise status items */}
            {verificationReport.checks.map((check) => (
              <div
                key={check.id}
                className={`dev-verify-item ${check.status === 'passed' ? 'dev-verify-passed' : 'dev-verify-warning'}`}
              >
                <span className="dev-verify-icon">{check.icon}</span>
                <span>{check.message}</span>
              </div>
            ))}

            {/* Property Comparison Table if differences exist */}
            {verificationReport.rawStyleDifferences.length > 0 && (
              <table className="dev-verify-table">
                <thead>
                  <tr>
                    <th>Property</th>
                    <th>Before</th>
                    <th>After</th>
                    <th>Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {verificationReport.rawStyleDifferences.map((diff, idx) => (
                    <tr key={idx} className="dev-verify-diff-row">
                      <td>{diff.property}</td>
                      <td>{diff.before}</td>
                      <td>{diff.after}</td>
                      <td>{diff.delta || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {!verificationReport && !isVerifying && (
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>
            Click <strong>Verify Changes</strong> after editing source code and Vite rebuilds to compare before and after properties.
          </div>
        )}
      </div>
    </div>
  );
};
