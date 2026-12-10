import {
  HierarchyNode,
  SelectedElement,
  SelectedElementLayout,
  SelectedElementPage,
  SelectedElementStyles,
  SelectedElementViewport,
} from '../types';
import './overlay.css';

let isInspectMode = false;
let overlayRoot: HTMLDivElement | null = null;
let highlightBox: HTMLDivElement | null = null;
let selectedBox: HTMLDivElement | null = null;
let tooltip: HTMLDivElement | null = null;
let hoveredElement: HTMLElement | null = null;
let selectedElement: HTMLElement | null = null;

const pageSessionId = `page_sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

console.log('[UI Bridge Content Script] UI Inspection System loaded, session:', pageSessionId);

try {
  chrome.runtime.sendMessage(
    {
      action: 'PAGE_LOADED',
      pageSessionId,
      url: window.location.href,
      title: document.title,
    },
    () => {
      if (chrome.runtime.lastError) {
        // Background worker might be waking up
      }
    }
  );
} catch {
  // Context guard
}

/**
 * Setup DOM overlay elements
 * Overlay uses fixed positioning and pointer-events: none, ensuring zero layout shift.
 */
function ensureOverlay() {
  if (overlayRoot && document.body.contains(overlayRoot)) return;

  overlayRoot = document.createElement('div');
  overlayRoot.id = 'ui-bridge-overlay-root';

  highlightBox = document.createElement('div');
  highlightBox.className = 'ui-bridge-highlight-box';

  selectedBox = document.createElement('div');
  selectedBox.className = 'ui-bridge-selected-box';

  tooltip = document.createElement('div');
  tooltip.className = 'ui-bridge-tooltip';

  overlayRoot.appendChild(highlightBox);
  overlayRoot.appendChild(selectedBox);
  overlayRoot.appendChild(tooltip);
  document.body.appendChild(overlayRoot);
}

/**
 * Activate or deactivate inspection mode
 */
function setInspectMode(active: boolean) {
  isInspectMode = active;
  ensureOverlay();

  if (active) {
    document.body.classList.add('ui-bridge-inspecting');
    overlayRoot?.classList.add('active');
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  } else {
    document.body.classList.remove('ui-bridge-inspecting');
    if (!selectedElement) {
      overlayRoot?.classList.remove('active');
    }
    document.removeEventListener('pointermove', onPointerMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    if (highlightBox) highlightBox.style.display = 'none';
    if (tooltip) tooltip.style.display = 'none';
    hoveredElement = null;
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    setInspectMode(false);
    chrome.runtime.sendMessage({ action: 'TOGGLE_INSPECT_MODE', active: false });
  }
}

function onPointerMove(e: PointerEvent) {
  if (!isInspectMode) return;

  const target = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
  if (!target || target === overlayRoot || overlayRoot?.contains(target)) return;

  hoveredElement = target;
  const rect = target.getBoundingClientRect();

  if (highlightBox && tooltip) {
    highlightBox.style.display = 'block';
    highlightBox.style.top = `${rect.top}px`;
    highlightBox.style.left = `${rect.left}px`;
    highlightBox.style.width = `${rect.width}px`;
    highlightBox.style.height = `${rect.height}px`;

    // Tooltip positioning
    const tooltipTop = Math.max(rect.top - 8, 28);
    const tooltipLeft = Math.max(rect.left, 8);
    tooltip.style.display = 'flex';
    tooltip.style.top = `${tooltipTop}px`;
    tooltip.style.left = `${tooltipLeft}px`;

    const tag = target.tagName.toLowerCase();
    const idStr = target.id ? `#${target.id}` : '';
    const classStr = target.classList.length ? `.${Array.from(target.classList).slice(0, 2).join('.')}` : '';
    const dims = `${Math.round(rect.width)} × ${Math.round(rect.height)} px`;

    tooltip.innerHTML = `
      <span class="ui-bridge-badge-tag">&lt;${tag}${idStr}${classStr}&gt;</span>
      <span class="ui-bridge-badge-dims">${dims}</span>
    `;
  }
}

async function onClick(e: MouseEvent) {
  if (!isInspectMode || !hoveredElement) return;

  // Stop accidental navigation or button click handling
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();

  selectedElement = hoveredElement;
  console.log('[UI Bridge Inspector] Selected element:', selectedElement);

  // Position persistent selected frame
  if (selectedBox) {
    const rect = selectedElement.getBoundingClientRect();
    selectedBox.style.display = 'block';
    selectedBox.style.top = `${rect.top}px`;
    selectedBox.style.left = `${rect.left}px`;
    selectedBox.style.width = `${rect.width}px`;
    selectedBox.style.height = `${rect.height}px`;
  }

  // Hide hover highlight & tooltip
  if (highlightBox) highlightBox.style.display = 'none';
  if (tooltip) tooltip.style.display = 'none';

  // Deactivate inspect mode after successful selection
  setInspectMode(false);
  chrome.runtime.sendMessage({ action: 'TOGGLE_INSPECT_MODE', active: false });

  // Build standardized SelectedElement object
  const standardizedData = await buildSelectedElementObject(selectedElement);

  // Send to background service worker (which sends to Bridge WS server)
  chrome.runtime.sendMessage({
    action: 'ELEMENT_CAPTURED',
    element: standardizedData,
  });
}

/**
 * Builds the standardized SelectedElement object structure
 */
async function buildSelectedElementObject(el: HTMLElement): Promise<SelectedElement> {
  const rect = el.getBoundingClientRect();
  const computed = window.getComputedStyle(el);

  // Attributes
  const attributes: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    attributes[attr.name] = attr.value;
  }

  // Styles
  const styles: SelectedElementStyles = {
    color: computed.color,
    backgroundColor: computed.backgroundColor,
    font: {
      family: computed.fontFamily,
      size: computed.fontSize,
      weight: computed.fontWeight,
      lineHeight: computed.lineHeight,
      style: computed.fontStyle,
    },
    borderRadius: computed.borderRadius,
    border: computed.border,
    position: computed.position,
    display: computed.display,
    boxSizing: computed.boxSizing,
    padding: {
      top: computed.paddingTop,
      right: computed.paddingRight,
      bottom: computed.paddingBottom,
      left: computed.paddingLeft,
      shorthand: `${computed.paddingTop} ${computed.paddingRight} ${computed.paddingBottom} ${computed.paddingLeft}`,
    },
    margin: {
      top: computed.marginTop,
      right: computed.marginRight,
      bottom: computed.marginBottom,
      left: computed.marginLeft,
      shorthand: `${computed.marginTop} ${computed.marginRight} ${computed.marginBottom} ${computed.marginLeft}`,
    },
    zIndex: computed.zIndex,
    overflow: computed.overflow,
    opacity: computed.opacity,
    boxShadow: computed.boxShadow,
    flexDirection: computed.flexDirection,
    justifyContent: computed.justifyContent,
    alignItems: computed.alignItems,
    gap: computed.gap,
    rawComputed: {
      color: computed.color,
      backgroundColor: computed.backgroundColor,
      fontSize: computed.fontSize,
      fontWeight: computed.fontWeight,
      display: computed.display,
      position: computed.position,
      padding: computed.padding,
      margin: computed.margin,
      border: computed.border,
      borderRadius: computed.borderRadius,
      boxShadow: computed.boxShadow,
      width: computed.width,
      height: computed.height,
    },
  };

  // Layout
  const layout: SelectedElementLayout = {
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    top: Math.round(rect.top),
    left: Math.round(rect.left),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
  };

  // Hierarchy
  const hierarchy: HierarchyNode[] = [];
  let curr: HTMLElement | null = el.parentElement;
  while (curr && curr !== document.documentElement && hierarchy.length < 6) {
    hierarchy.push({
      tagName: curr.tagName.toLowerCase(),
      id: curr.id || undefined,
      classes: Array.from(curr.classList),
      role: curr.getAttribute('role') || undefined,
    });
    curr = curr.parentElement;
  }
  hierarchy.reverse();

  // Viewport
  const viewport: SelectedElementViewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    devicePixelRatio: window.devicePixelRatio,
  };

  // Page
  const page: SelectedElementPage = {
    url: window.location.href,
    pathname: window.location.pathname,
    hash: window.location.hash,
    search: window.location.search,
    title: document.title,
  };

  // Generate unique CSS selector
  const cssSelector = generateCssSelector(el);

  // 1. Extract source metadata from data-ui-source / data-ui-component attributes (dev-mode instrumentation)
  const dataAttributeSource = extractSourceFromElement(el);

  // 2. Request React Fiber data from in-page hook
  const reactMetadata = await queryMainWorldFiber(el);

  // 3. Merge sources: data attribute instrumentation takes precedence for exact dev source, blending any fiber hierarchy
  let source = undefined;
  if (dataAttributeSource && dataAttributeSource.fileName) {
    source = {
      ...dataAttributeSource,
      componentHierarchy:
        reactMetadata?.componentHierarchy && reactMetadata.componentHierarchy.length > 0
          ? reactMetadata.componentHierarchy
          : dataAttributeSource.componentHierarchy,
    };
    if (reactMetadata?.componentName && (!source.componentName || source.componentName === 'Component')) {
      source.componentName = reactMetadata.componentName;
    }
  } else if (reactMetadata && (reactMetadata.fileName || reactMetadata.componentName)) {
    source = reactMetadata;
  }

  return {
    id: `selected_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    pageSessionId,
    element: {
      tagName: el.tagName,
      id: el.id || undefined,
      classList: Array.from(el.classList),
      attributes,
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160),
      cssSelector,
    },
    styles,
    layout,
    hierarchy,
    viewport,
    page,
    source,
  };
}

/**
 * Extracts React source metadata from data-ui-source and data-ui-component attributes.
 * Looks on the element itself first, then climbs up parent elements.
 */
function extractSourceFromElement(el: HTMLElement): any {
  const sourceEl = (el.closest('[data-ui-source]') as HTMLElement | null) || el;
  const rawSource = sourceEl.getAttribute('data-ui-source') || el.getAttribute('data-ui-source');
  const rawComponent =
    sourceEl.getAttribute('data-ui-component') ||
    el.closest('[data-ui-component]')?.getAttribute('data-ui-component') ||
    el.getAttribute('data-ui-component');

  if (rawSource) {
    const match = rawSource.match(/^(.*?):(\d+)(?::(\d+))?$/);
    const fileName = match ? match[1] : rawSource;
    const lineNumber = match ? parseInt(match[2], 10) : 1;
    const columnNumber = match && match[3] ? parseInt(match[3], 10) : 1;

    let componentName = rawComponent;
    if (!componentName && fileName) {
      const base = fileName.split('/').pop()?.replace(/\.[^/.]+$/, '');
      if (base && base[0] === base[0].toUpperCase()) {
        componentName = base;
      }
    }

    return {
      componentName: componentName || 'Component',
      fileName,
      lineNumber,
      columnNumber,
      sourceLocation: {
        fileName,
        lineNumber,
        columnNumber,
      },
      componentHierarchy: componentName ? [componentName] : [],
    };
  }

  return null;
}

function generateCssSelector(el: HTMLElement): string {
  if (el.id) return `#${el.id}`;
  const tag = el.tagName.toLowerCase();
  const classes = Array.from(el.classList)
    .filter((c) => !c.startsWith('ui-bridge'))
    .slice(0, 2);
  if (classes.length) return `${tag}.${classes.join('.')}`;
  return tag;
}

/**
 * Communicates with fiber-hook.ts running in MAIN world
 */
function queryMainWorldFiber(el: HTMLElement): Promise<any> {
  return new Promise((resolve) => {
    const markerAttr = 'data-ui-bridge-target';
    el.setAttribute(markerAttr, 'true');

    const timeout = setTimeout(() => {
      window.removeEventListener('ui-bridge:inspect-element-response', onResponse);
      el.removeAttribute(markerAttr);
      resolve(null);
    }, 300);

    const onResponse = (event: any) => {
      clearTimeout(timeout);
      window.removeEventListener('ui-bridge:inspect-element-response', onResponse);
      el.removeAttribute(markerAttr);
      resolve(event.detail?.metadata || null);
    };

    window.addEventListener('ui-bridge:inspect-element-response', onResponse);

    window.dispatchEvent(
      new CustomEvent('ui-bridge:inspect-element-request', {
        detail: {
          tagName: el.tagName,
          selector: `[${markerAttr}="true"]`,
        },
      })
    );
  });
}

// Listen for messages from background script
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'SET_INSPECT_MODE') {
    setInspectMode(message.active);
    sendResponse({ success: true });
    return true;
  }

  if (message.action === 'REINSPECT_ELEMENT') {
    reinspectTargetElement(message.selector, message.text)
      .then((element) => {
        sendResponse({ success: !!element, element });
      })
      .catch((err) => {
        console.warn('[UI Bridge Inspector] Error during reinspectTargetElement:', err);
        sendResponse({ success: false, element: null, error: err?.message });
      });
    return true;
  }
  return false;
});

/**
 * Re-inspects the target element after source code change / browser rebuild.
 */
async function reinspectTargetElement(selector?: string, textSnippet?: string): Promise<SelectedElement | null> {
  let target: HTMLElement | null = null;

  // 1. If currently held element is still connected in DOM
  if (selectedElement && document.body.contains(selectedElement)) {
    target = selectedElement;
  }

  // 2. Query by selector
  if (!target && selector) {
    try {
      target = document.querySelector(selector) as HTMLElement | null;
    } catch {
      // invalid selector fallback
    }
  }

  // 3. Fallback to searching by text / tag
  if (!target && textSnippet) {
    const all = Array.from(document.querySelectorAll('button, a, div, span, h1, h2, h3, p, section'));
    const match = all.find((el) => el.textContent?.trim().includes(textSnippet.trim()));
    if (match) {
      target = match as HTMLElement;
    }
  }

  if (!target) {
    console.warn('[UI Bridge Inspector] Could not re-locate element on page for re-inspection');
    return null;
  }

  selectedElement = target;
  ensureOverlay();
  if (selectedBox) {
    const rect = target.getBoundingClientRect();
    selectedBox.style.display = 'block';
    selectedBox.style.top = `${rect.top}px`;
    selectedBox.style.left = `${rect.left}px`;
    selectedBox.style.width = `${rect.width}px`;
    selectedBox.style.height = `${rect.height}px`;
  }

  const updatedData = await buildSelectedElementObject(target);
  return updatedData;
}

