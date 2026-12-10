/**
 * UI Bridge - In-Page Main World Fiber Hook
 * Injected with world: "MAIN" to access React internal fibers on DOM elements.
 */

interface FiberSource {
  fileName: string;
  lineNumber: number;
  columnNumber?: number;
}

interface FiberNode {
  tag: number;
  type: any;
  elementType: any;
  memoizedProps: any;
  _debugSource?: FiberSource;
  _debugOwner?: FiberNode;
  _debugInfo?: any;
  return: FiberNode | null;
}

(function initUIBridgeFiberHook() {
  if ((window as any).__UI_BRIDGE_FIBER_HOOK_INSTALLED__) return;
  (window as any).__UI_BRIDGE_FIBER_HOOK_INSTALLED__ = true;

  console.log('[UI Bridge] Main World Fiber Hook Installed');

  /**
   * Locate the React Fiber instance attached to a DOM node
   */
  function findReactFiber(domNode: Element): FiberNode | null {
    if (!domNode) return null;

    const keys = Object.keys(domNode);
    // Keys like __reactFiber$xxxx or __reactInternalInstance$xxxx
    const fiberKey = keys.find(
      (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')
    );

    if (fiberKey) {
      return (domNode as any)[fiberKey];
    }

    return null;
  }

  /**
   * Get component name from a Fiber
   */
  function getComponentName(fiber: FiberNode | null): string {
    if (!fiber || !fiber.type) return 'UnknownComponent';

    if (typeof fiber.type === 'string') {
      return fiber.type; // e.g. 'button', 'div'
    }

    if (typeof fiber.type === 'function') {
      return fiber.type.displayName || fiber.type.name || 'AnonymousComponent';
    }

    if (typeof fiber.type === 'object') {
      // Memo or ForwardRef
      if (fiber.type.displayName) return fiber.type.displayName;
      if (fiber.type.render?.name) return fiber.type.render.name;
      if (fiber.elementType?.name) return fiber.elementType.name;
    }

    return 'Component';
  }

  /**
   * Traverse the Fiber tree to extract component hierarchy and source location
   */
  function extractFiberMetadata(domNode: Element) {
    const fiber = findReactFiber(domNode);
    if (!fiber) {
      return null;
    }

    let current: FiberNode | null = fiber;
    let sourceLocation: FiberSource | undefined = undefined;
    let compositeComponentName = '';
    const componentHierarchy: string[] = [];

    // Walk up the fiber parents
    while (current) {
      // If we find debug source on this fiber or owner
      if (!sourceLocation && current._debugSource) {
        sourceLocation = {
          fileName: current._debugSource.fileName,
          lineNumber: current._debugSource.lineNumber,
          columnNumber: current._debugSource.columnNumber,
        };
      }

      // Check React 19 _debugInfo if available
      if (!sourceLocation && (current as any)._debugInfo?.length) {
        const info = (current as any)._debugInfo[0];
        if (info?.fileName) {
          sourceLocation = {
            fileName: info.fileName,
            lineNumber: info.lineNumber || 1,
            columnNumber: info.columnNumber || 1,
          };
        }
      }

      // Check for composite component (Function/Class, not intrinsic HTML tag string)
      if (typeof current.type !== 'string' && typeof current.type !== 'undefined') {
        const name = getComponentName(current);
        if (name && name !== 'AnonymousComponent' && !componentHierarchy.includes(name)) {
          componentHierarchy.push(name);
          if (!compositeComponentName) {
            compositeComponentName = name;
          }
        }
      }

      current = current.return;
    }

    // Fallback source inspection if React Fiber _debugSource was omitted
    if (!sourceLocation && domNode) {
      const sourceEl = (domNode.closest('[data-ui-source]') as HTMLElement | null) || domNode;
      const rawSource = sourceEl.getAttribute('data-ui-source') || domNode.getAttribute('data-ui-source');
      if (rawSource) {
        const match = rawSource.match(/^(.*?):(\d+)(?::(\d+))?$/);
        sourceLocation = {
          fileName: match ? match[1] : rawSource,
          lineNumber: match ? parseInt(match[2], 10) : 1,
          columnNumber: match && match[3] ? parseInt(match[3], 10) : 1,
        };
      }
    }

    if ((!compositeComponentName || compositeComponentName === 'Component' || compositeComponentName === 'button' || compositeComponentName === 'div') && domNode) {
      const sourceEl = (domNode.closest('[data-ui-component]') as HTMLElement | null) || domNode;
      const rawComponent = sourceEl.getAttribute('data-ui-component') || domNode.getAttribute('data-ui-component');
      if (rawComponent) {
        compositeComponentName = rawComponent;
        if (!componentHierarchy.includes(rawComponent)) {
          componentHierarchy.push(rawComponent);
        }
      }
    }

    return {
      componentName: compositeComponentName || getComponentName(fiber),
      fileName: sourceLocation?.fileName,
      lineNumber: sourceLocation?.lineNumber,
      columnNumber: sourceLocation?.columnNumber,
      sourceLocation,
      componentHierarchy: componentHierarchy.reverse(),
    };
  }

  // Listen for inspection requests from the isolated content script
  window.addEventListener('ui-bridge:inspect-element-request', (event: any) => {
    const targetElement =
      (window as any).__UI_BRIDGE_ACTIVE_ELEMENT__ ||
      (event.detail?.selector ? document.querySelector(event.detail.selector) : null) ||
      document.querySelector('[data-ui-bridge-target="true"]');

    if (!targetElement) {
      window.dispatchEvent(
        new CustomEvent('ui-bridge:inspect-element-response', {
          detail: { error: 'Target element not found' },
        })
      );
      return;
    }

    const metadata = extractFiberMetadata(targetElement);

    window.dispatchEvent(
      new CustomEvent('ui-bridge:inspect-element-response', {
        detail: { metadata },
      })
    );
  });
})();
