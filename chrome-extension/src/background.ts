import { WebSocketMessage, SelectedElement, StructuredAIPrompt, VerificationReport } from './types';
import {
  InspectionSession,
  createEmptySession,
  handlePageReloadOrNavigate,
  handleElementSelected,
  handleAnalysisResult,
  handleVerificationResult,
  isSessionValidForTab,
} from './session-state';

const BRIDGE_WS_URL = 'ws://localhost:49152/ws';
const BRIDGE_HTTP_URL = 'http://localhost:49152';

let ws: WebSocket | null = null;
let isConnected = false;
let reconnectTimer: any = null;
let reconnectAttempts = 0;

let activeSession: InspectionSession = createEmptySession();

// Restore activeSession from storage on service worker initialization
chrome.storage.local.get(['activeSession'], (res) => {
  if (res.activeSession) {
    activeSession = res.activeSession;
  }
});

console.log('[UI Bridge Background] Service Worker initialized');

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
 * Connect to Local UI Bridge WebSocket Server
 */
function connectToBridgeServer() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  console.log(`[UI Bridge Background] Connecting to ${BRIDGE_WS_URL}...`);

  try {
    ws = new WebSocket(BRIDGE_WS_URL);

    ws.onopen = () => {
      console.log('[UI Bridge Background] 🟢 Connected to UI Bridge Server');
      isConnected = true;
      reconnectAttempts = 0;

      // Broadcast connection status to popup and tabs
      notifyConnectionStatus(true);

      // Register client identity
      sendBridgeMessage({
        type: 'CONNECTION_INIT',
        clientType: 'extension',
        payload: { userAgent: navigator.userAgent },
        timestamp: Date.now(),
      });
    };

    ws.onmessage = (event) => {
      try {
        const message: WebSocketMessage = JSON.parse(event.data);
        handleServerMessage(message);
      } catch (err) {
        console.error('[UI Bridge Background] Failed to parse message:', err);
      }
    };

    ws.onclose = () => {
      console.log('[UI Bridge Background] 🔴 Disconnected from UI Bridge Server');
      isConnected = false;
      notifyConnectionStatus(false);
      scheduleReconnect();
    };

    ws.onerror = (err) => {
      console.warn('[UI Bridge Background] WebSocket error:', err);
      ws?.close();
    };
  } catch (err) {
    console.error('[UI Bridge Background] Connection initiation error:', err);
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);

  const delay = Math.min(1000 * Math.pow(1.5, reconnectAttempts), 10000);
  reconnectAttempts++;

  reconnectTimer = setTimeout(() => {
    connectToBridgeServer();
  }, delay);
}

function sendBridgeMessage(message: WebSocketMessage) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function notifyConnectionStatus(connected: boolean) {
  chrome.storage.local.set({ uiBridgeConnected: connected });

  chrome.runtime.sendMessage({
    action: 'BRIDGE_CONNECTION_STATUS',
    connected,
  }).catch(() => {});
}

/**
 * Handle incoming messages from Bridge Server
 */
function handleServerMessage(message: WebSocketMessage) {
  switch (message.type) {
    case 'CONNECTION_ACK':
      console.log('[UI Bridge Background] Connection acknowledged by server');
      break;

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
      console.warn('[UI Bridge Background] Received verification error from bridge server:', message.payload);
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
 * Handle messages from Content Scripts and Popup Panel
 */
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.action === 'GET_STATUS') {
    sendResponse({ connected: isConnected });
    return true;
  }

  if (request.action === 'GET_SESSION_STATE') {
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

  if (request.action === 'PAGE_LOADED') {
    const senderTabId = _sender.tab?.id ?? null;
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

  if (request.action === 'TOGGLE_INSPECT_MODE') {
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

  if (request.action === 'ELEMENT_CAPTURED') {
    const senderTabId = _sender.tab?.id ?? null;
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

  if (request.action === 'REQUEST_ANALYSIS') {
    console.log('[UI Bridge Background] Forwarding analysis request to bridge server');
    if (activeSession.selectedElement && activeSession.selectedElement.id === request.element?.id) {
      activeSession.problemDescription = request.problemDescription || '';
      chrome.storage.local.set({ activeSession });
    }

    sendBridgeMessage({
      type: 'ANALYSIS_REQUEST',
      payload: {
        elementData: request.element,
        userProblemDescription: request.problemDescription,
      },
      timestamp: Date.now(),
    });

    sendResponse({ success: true });
    return true;
  }

  if (request.action === 'STAGE_TASK') {
    console.log('[UI Bridge Background] Staging task for Antigravity');
    const { element, prompt, problemDescription } = request;

    // Validate against active session
    if (!element || !prompt) {
      sendResponse({ success: false, error: 'Missing element or prompt' });
      return true;
    }

    if (activeSession.selectedElement && activeSession.selectedElement.id !== element.id) {
      sendResponse({ success: false, error: 'Element does not match active session' });
      return true;
    }

    // Call bridge server HTTP API
    fetch(`${BRIDGE_HTTP_URL}/api/stage-task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        element,
        prompt,
        userProblemDescription: problemDescription || activeSession.problemDescription,
        pageSessionId: activeSession.pageSessionId || element.pageSessionId,
        tabId: activeSession.tabId,
      }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (res.ok && data.success) {
          console.log('[UI Bridge Background] Task staged successfully:', data.task?.taskId);
          sendResponse({ success: true, message: data.message || 'Task staged for Antigravity.', task: data.task });
        } else {
          console.warn('[UI Bridge Background] Failed to stage task:', data.error);
          sendResponse({ success: false, error: data.error || 'Failed to stage task' });
        }
      })
      .catch((err) => {
        console.error('[UI Bridge Background] Error staging task:', err);
        sendResponse({ success: false, error: err.message || 'Server connection error' });
      });

    return true;
  }

  if (request.action === 'SET_VERIFY_BASELINE') {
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

  if (request.action === 'TRIGGER_VERIFY') {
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
          sendBridgeMessage({
            type: 'VERIFICATION_RUN',
            payload: {
              afterElement: res.element,
              beforeElement: request.beforeElement,
            },
            timestamp: Date.now(),
          });

          // HTTP fallback if WS is not open
          if (!ws || ws.readyState !== WebSocket.OPEN) {
            try {
              const apiRes = await fetch(`${BRIDGE_HTTP_URL}/api/verify/compare`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  afterElement: res.element,
                  beforeElement: request.beforeElement,
                }),
              });
              if (apiRes.ok) {
                const data = await apiRes.json();
                if (data.report) {
                  activeSession = handleVerificationResult(activeSession, data.report);
                  if (activeSession.verificationReport) {
                    chrome.storage.local.set({
                      activeSession,
                      latestVerificationReport: data.report,
                    });
                    chrome.runtime.sendMessage({
                      action: 'VERIFICATION_RESULT',
                      report: data.report,
                      session: activeSession,
                    }, () => {
                      if (chrome.runtime.lastError) { /* consume */ }
                    });
                  }
                }
              } else {
                const errData = await apiRes.json().catch(() => ({}));
                chrome.runtime.sendMessage({
                  action: 'VERIFICATION_ERROR',
                  error: errData.error || 'HTTP verification comparison failed',
                }, () => {
                  if (chrome.runtime.lastError) { /* consume */ }
                });
              }
            } catch (e: any) {
              console.error('[UI Bridge Background] HTTP verification fallback error:', e);
              chrome.runtime.sendMessage({
                action: 'VERIFICATION_ERROR',
                error: e?.message || 'Could not connect to bridge server for verification',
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

// Periodic heartbeat
setInterval(() => {
  if (isConnected && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'HEARTBEAT', timestamp: Date.now(), payload: {} }));
  } else {
    connectToBridgeServer();
  }
}, 5000);

// Initial connection
connectToBridgeServer();
