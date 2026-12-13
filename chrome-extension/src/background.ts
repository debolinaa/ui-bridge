import {
  BridgeAuthStatus,
  WebSocketMessage,
  SelectedElement,
  StructuredAIPrompt,
  VerificationReport,
} from './types';
import {
  InspectionSession,
  createEmptySession,
  handlePageReloadOrNavigate,
  handleElementSelected,
  handleAnalysisResult,
  handleVerificationResult,
  isSessionValidForTab,
} from './session-state';
import {
  BridgeAuthClient,
  isTrustedExtensionSender,
  PRIVILEGED_EXTENSION_ACTIONS,
} from './bridge-auth';

const BRIDGE_WS_URL = 'ws://localhost:49152/ws';
const BRIDGE_HTTP_URL = 'http://localhost:49152';

let activeSession: InspectionSession = createEmptySession();

// Restore non-secret UI inspection session from storage on service worker initialization
chrome.storage.local.get(['activeSession'], (res) => {
  if (res.activeSession) {
    activeSession = res.activeSession;
  }
});

console.log('[UI Bridge Background] Service Worker initialized');

function notifyConnectionStatus(status: BridgeAuthStatus) {
  chrome.storage.local.set({ uiBridgeConnected: status.connected });

  chrome.runtime
    .sendMessage({
      action: 'BRIDGE_CONNECTION_STATUS',
      connected: status.connected,
      authStatus: status,
    })
    .catch(() => {});
}

const authClient = new BridgeAuthClient({
  wsUrl: BRIDGE_WS_URL,
  httpUrl: BRIDGE_HTTP_URL,
  onStatusChange: (status) => {
    notifyConnectionStatus(status);
  },
  onProtocolMessage: (message) => {
    handleServerMessage(message);
  },
});

function sendBridgeMessage(message: WebSocketMessage): boolean {
  return authClient.sendProtocolMessage(message);
}

/**
 * Handle tab navigation & reload to invalidate stale inspection sessions
 * Requirement 1: Invalidate previous inspection session on page refresh/navigate
 * Requirement 5: selectedElement, analysis, verification become empty/null on page reload
 * Requirement 10: Do not restore previous element/analysis after refresh/navigation
 */
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    if (!activeSession.tabId || activeSession.tabId === tabId) {
      console.log(`[UI Bridge Background] Tab ${tabId} reloaded or navigated, invalidating session`);
      activeSession = handlePageReloadOrNavigate(activeSession, tabId, tab.url || '', null);
      chrome.storage.local.set({
        activeSession,
        latestElement: null,
        latestPrompt: null,
        latestVerificationReport: null,
        verificationBaseline: null,
      });

      chrome.runtime.sendMessage({
        action: 'SESSION_INVALIDATED',
        tabId,
        session: activeSession,
      }).catch(() => {});
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeSession.tabId === tabId) {
    console.log(`[UI Bridge Background] Inspected tab ${tabId} closed, invalidating session`);
    activeSession = createEmptySession();
    chrome.storage.local.set({
      activeSession,
      latestElement: null,
      latestPrompt: null,
      latestVerificationReport: null,
      verificationBaseline: null,
    });

    chrome.runtime.sendMessage({
      action: 'SESSION_INVALIDATED',
      tabId,
      session: activeSession,
    }).catch(() => {});
  }
});

/**
 * Handle incoming authenticated protocol messages from Bridge Server
 */
function handleServerMessage(message: WebSocketMessage) {
  switch (message.type) {
    case 'ELEMENT_SELECTED': {
      const element = message.payload as SelectedElement;
      activeSession = handleElementSelected(activeSession, element);
      chrome.storage.local.set({
        activeSession,
        latestElement: element,
        latestPrompt: null,
        latestVerificationReport: null,
        verificationBaseline: null,
      });
      chrome.runtime.sendMessage({
        action: 'ELEMENT_SELECTED',
        element,
        session: activeSession,
      }).catch(() => {});
      break;
    }

    case 'ANALYSIS_RESULT': {
      const prompt = message.payload as StructuredAIPrompt;
      if (prompt && !prompt.elementId && activeSession.elementId) {
        prompt.elementId = activeSession.elementId;
      }
      activeSession = handleAnalysisResult(activeSession, prompt);
      if (activeSession.generatedPrompt) {
        chrome.storage.local.set({
          activeSession,
          latestPrompt: prompt,
        });
        chrome.runtime.sendMessage({
          action: 'ANALYSIS_RESULT',
          prompt,
          session: activeSession,
        }).catch(() => {});
      } else {
        console.warn('[UI Bridge Background] Received mismatched or stale analysis result; ignored');
      }
      break;
    }

    case 'INSPECT_MODE_STATUS':
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]?.id) {
          chrome.tabs.sendMessage(
            tabs[0].id,
            {
              action: 'SET_INSPECT_MODE',
              active: (message.payload as any)?.active,
            },
            () => {
              if (chrome.runtime.lastError) {
                // Consume error if tab does not have content script
              }
            }
          );
        }
      });
      break;

    case 'VERIFICATION_RESULT': {
      console.log('[UI Bridge Background] Received verification result from bridge server');
      const report = message.payload as VerificationReport;
      activeSession = handleVerificationResult(activeSession, report);
      if (activeSession.verificationReport) {
        chrome.storage.local.set({
          activeSession,
          latestVerificationReport: report,
        });
        chrome.runtime.sendMessage({
          action: 'VERIFICATION_RESULT',
          report,
          session: activeSession,
        }).catch(() => {});
      } else {
        console.warn('[UI Bridge Background] Verification report did not match active session; ignored');
      }
      break;
    }

    case 'VERIFICATION_ERROR':
      console.warn('[UI Bridge Background] Received verification error from bridge server');
      chrome.runtime.sendMessage({
        action: 'VERIFICATION_ERROR',
        error: (message.payload as any)?.error || 'Verification failed on server',
      }).catch(() => {});
      break;

    case 'VERIFICATION_BASELINE_RECORD':
      chrome.storage.local.set({ verificationBaseline: message.payload });
      chrome.runtime.sendMessage({
        action: 'VERIFICATION_BASELINE_RECORDED',
        baseline: message.payload,
      }).catch(() => {});
      break;

    default:
      break;
  }
}

/**
 * Handle messages from Content Scripts and Popup Panel with strict sender validation.
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const action = typeof request?.action === 'string' ? request.action : '';
  const isTrustedSender = isTrustedExtensionSender(sender, chrome.runtime.id);

  // Reject untrusted senders (including content scripts) for all privileged actions
  if (PRIVILEGED_EXTENSION_ACTIONS.has(action) && !isTrustedSender) {
    console.warn(`[UI Bridge Background] Rejected untrusted sender for privileged action: ${action}`);
    sendResponse({ success: false, error: 'Unauthorized message sender' });
    return true;
  }

  if (action === 'GET_STATUS' || action === 'GET_AUTH_STATUS') {
    authClient.ready().then(() => {
      const status = authClient.getPublicStatus();
      sendResponse({ connected: status.connected, authStatus: status });
    });
    return true;
  }

  if (action === 'PAIR_BRIDGE') {
    const pairingCode = typeof request.pairingCode === 'string' ? request.pairingCode : '';
    authClient
      .pair(pairingCode)
      .then((result) => {
        sendResponse({
          success: result.success,
          error: result.error,
          authStatus: result.status,
        });
      })
      .catch(() => {
        sendResponse({
          success: false,
          error: 'Pairing request failed.',
          authStatus: authClient.getPublicStatus(),
        });
      });
    return true;
  }

  if (action === 'CLEAR_AUTH') {
    authClient.clearAuth().then((status) => {
      sendResponse({ success: true, authStatus: status });
    });
    return true;
  }

  if (action === 'GET_SESSION_STATE') {
    const requestedTabId = request.tabId;
    const requestedUrl = request.url;
    const isValid = isSessionValidForTab(activeSession, requestedTabId, requestedUrl);
    if (!isValid && activeSession.selectedElement) {
      console.log('[UI Bridge Background] Session is invalid for requested tab/url; returning empty session');
      sendResponse({ session: createEmptySession(requestedTabId, requestedUrl), isValid: false });
    } else {
      sendResponse({ session: activeSession, isValid: true });
    }
    return true;
  }

  if (action === 'PAGE_LOADED') {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ success: false, error: 'Unauthorized message sender' });
      return true;
    }
    const senderTabId = sender.tab?.id ?? null;
    console.log(`[UI Bridge Background] Page loaded in tab ${senderTabId}, session: ${request.pageSessionId}`);
    activeSession = handlePageReloadOrNavigate(activeSession, senderTabId || 0, request.url, request.pageSessionId);
    chrome.storage.local.set({
      activeSession,
      latestElement: null,
      latestPrompt: null,
      latestVerificationReport: null,
      verificationBaseline: null,
    });
    chrome.runtime.sendMessage({
      action: 'SESSION_INVALIDATED',
      tabId: senderTabId,
      session: activeSession,
    }).catch(() => {});
    sendResponse({ success: true });
    return true;
  }

  if (action === 'TOGGLE_INSPECT_MODE') {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ success: false, error: 'Unauthorized message sender' });
      return true;
    }
    // Content scripts may only cancel inspect mode (active === false); activating requires trusted popup sender
    if (!isTrustedSender && request.active !== false) {
      sendResponse({ success: false, error: 'Unauthorized message sender' });
      return true;
    }

    sendBridgeMessage({
      type: 'INSPECT_MODE_TOGGLE',
      payload: { active: request.active },
      timestamp: Date.now(),
    });

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        chrome.tabs.sendMessage(
          tabs[0].id,
          {
            action: 'SET_INSPECT_MODE',
            active: request.active,
          },
          () => {
            if (chrome.runtime.lastError) {
              // Consume error if tab does not have content script
            }
          }
        );
      }
    });

    sendResponse({ success: true });
    return true;
  }

  if (action === 'ELEMENT_CAPTURED') {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ success: false, error: 'Unauthorized message sender' });
      return true;
    }
    const senderTabId = sender.tab?.id ?? null;
    console.log('[UI Bridge Background] Forwarding captured element to bridge server');
    activeSession = handleElementSelected(activeSession, request.element, senderTabId);

    sendBridgeMessage({
      type: 'ELEMENT_SELECTED',
      payload: request.element,
      timestamp: Date.now(),
    });

    chrome.storage.local.set({
      activeSession,
      latestElement: request.element,
      latestPrompt: null,
      latestVerificationReport: null,
      verificationBaseline: null,
    });

    chrome.runtime.sendMessage({
      action: 'ELEMENT_SELECTED',
      element: request.element,
      session: activeSession,
    }).catch(() => {});

    sendResponse({ success: true });
    return true;
  }

  if (action === 'REQUEST_ANALYSIS') {
    console.log('[UI Bridge Background] Forwarding analysis request to bridge server');
    if (activeSession.selectedElement && activeSession.selectedElement.id === request.element?.id) {
      activeSession.problemDescription = request.problemDescription || '';
      chrome.storage.local.set({ activeSession });
    }

    const sent = sendBridgeMessage({
      type: 'ANALYSIS_REQUEST',
      payload: {
        elementData: request.element,
        userProblemDescription: request.problemDescription,
      },
      timestamp: Date.now(),
    });

    if (!sent) {
      const status = authClient.getPublicStatus();
      const errMsg = status.paired
        ? 'Not connected to local UI Bridge server. Verify bridge server is running.'
        : 'UI Bridge requires pairing before running analysis.';
      chrome.runtime.sendMessage({
        action: 'ANALYSIS_RESULT',
        prompt: { error: errMsg },
      }).catch(() => {});
      sendResponse({ success: false, error: errMsg });
      return true;
    }

    sendResponse({ success: true });
    return true;
  }

  if (action === 'STAGE_TASK') {
    console.log('[UI Bridge Background] Staging task for Antigravity');
    const { element, prompt, problemDescription } = request;

    if (!element || !prompt) {
      sendResponse({ success: false, error: 'Missing element or prompt' });
      return true;
    }

    if (activeSession.selectedElement && activeSession.selectedElement.id !== element.id) {
      sendResponse({ success: false, error: 'Element does not match active session' });
      return true;
    }

    authClient
      .authenticatedPost('/api/stage-task', {
        element,
        prompt,
        userProblemDescription: problemDescription || activeSession.problemDescription,
        pageSessionId: activeSession.pageSessionId || element.pageSessionId,
        tabId: activeSession.tabId,
      })
      .then((res) => {
        if (res.ok && res.data?.success) {
          console.log('[UI Bridge Background] Task staged successfully:', res.data.task?.taskId);
          sendResponse({
            success: true,
            message: res.data.message || 'Task staged for Antigravity.',
            task: res.data.task,
          });
        } else {
          sendResponse({ success: false, error: res.error || 'Failed to stage task' });
        }
      });

    return true;
  }

  if (action === 'SET_VERIFY_BASELINE') {
    activeSession.verificationBaseline = request.element;
    chrome.storage.local.set({ verificationBaseline: request.element, activeSession });
    sendBridgeMessage({
      type: 'VERIFICATION_BASELINE_RECORD',
      payload: { element: request.element },
      timestamp: Date.now(),
    });
    sendResponse({ success: true });
    return true;
  }

  if (action === 'TRIGGER_VERIFY') {
    console.log('[UI Bridge Background] Triggering verification re-inspection on active tab');
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTabId = tabs[0]?.id;
      if (!activeTabId) {
        chrome.runtime.sendMessage({
          action: 'VERIFICATION_ERROR',
          error: 'No active browser tab found for verification re-inspection. Please open the target application tab.',
        }, () => {
          if (chrome.runtime.lastError) { /* consume */ }
        });
        sendResponse({ success: false, error: 'No active tab found' });
        return;
      }

      let tabResponded = false;
      const tabTimeout = setTimeout(() => {
        if (!tabResponded) {
          tabResponded = true;
          console.warn('[UI Bridge Background] Re-inspection timed out on tab');
          chrome.runtime.sendMessage({
            action: 'VERIFICATION_ERROR',
            error: 'UI Bridge inspector is not available on this page. Refresh the page and try again.',
          }, () => {
            if (chrome.runtime.lastError) { /* consume */ }
          });
        }
      }, 5000);

      chrome.tabs.sendMessage(
        activeTabId,
        {
          action: 'REINSPECT_ELEMENT',
          selector: request.selector,
          text: request.text,
        },
        async (res) => {
          if (tabResponded) return;
          tabResponded = true;
          clearTimeout(tabTimeout);

          const lastError = chrome.runtime.lastError;
          if (lastError) {
            console.warn('[UI Bridge Background] chrome.tabs.sendMessage error:', lastError.message);
            chrome.runtime.sendMessage({
              action: 'VERIFICATION_ERROR',
              error: 'UI Bridge inspector is not available on this page. Refresh the page and try again.',
            }, () => {
              if (chrome.runtime.lastError) { /* consume */ }
            });
            return;
          }

          if (!res || !res.element) {
            console.warn('[UI Bridge Background] Re-inspection returned no element');
            chrome.runtime.sendMessage({
              action: 'VERIFICATION_ERROR',
              error: 'Target element could not be found on page after rebuild.',
            }, () => {
              if (chrome.runtime.lastError) { /* consume */ }
            });
            return;
          }

          console.log('[UI Bridge Background] Captured AFTER element, sending to bridge for comparison');
          const sentOverWs = sendBridgeMessage({
            type: 'VERIFICATION_RUN',
            payload: {
              afterElement: res.element,
              beforeElement: request.beforeElement,
            },
            timestamp: Date.now(),
          });

          // Authenticated HTTP fallback if WS is not open
          if (!sentOverWs) {
            const apiRes = await authClient.authenticatedPost('/api/verify/compare', {
              afterElement: res.element,
              beforeElement: request.beforeElement,
            });

            if (apiRes.ok && apiRes.data?.report) {
              activeSession = handleVerificationResult(activeSession, apiRes.data.report);
              if (activeSession.verificationReport) {
                chrome.storage.local.set({
                  activeSession,
                  latestVerificationReport: apiRes.data.report,
                });
                chrome.runtime.sendMessage({
                  action: 'VERIFICATION_RESULT',
                  report: apiRes.data.report,
                  session: activeSession,
                }, () => {
                  if (chrome.runtime.lastError) { /* consume */ }
                });
              }
            } else {
              chrome.runtime.sendMessage({
                action: 'VERIFICATION_ERROR',
                error: apiRes.error || 'HTTP verification comparison failed',
              }, () => {
                if (chrome.runtime.lastError) { /* consume */ }
              });
            }
          }
        }
      );
    });

    sendResponse({ success: true, started: true });
    return true;
  }

  return false;
});

// Controlled heartbeat & proactive rotation (never overrides auth failure / reconnect suppression)
setInterval(() => {
  void authClient.tickHeartbeat();
}, 5000);

// Hydrate chrome.storage.session FIRST, then connect only if a valid session exists
void authClient.ready().then(() => authClient.connect());
