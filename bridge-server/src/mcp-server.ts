import fs from 'fs';
import path from 'path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { wsServer } from './ws-server.js';
import { sourceMapper } from './source-mapper.js';
import { sourceAnalyzer } from './source-analyzer.js';
import {
  buildLoopbackUrl,
  config,
  LoopbackHost,
  validateLoopbackHost,
} from './config.js';
import { MCP_AUTH_FILENAME, readMcpAuthFile } from './auth.js';
import { SelectedElement, StagedTask, StructuredAIPrompt } from './types/index.js';
import { verificationEngine } from './verification.js';

export type McpBridgeEndpoint =
  | '/api/latest-context'
  | '/api/staged-task'
  | '/api/verify/latest';

export interface McpBridgeErrorState {
  status: 'auth_unavailable' | 'auth_failed' | 'auth_forbidden' | 'bridge_offline' | 'bridge_error';
  error: string;
  actionRequired: string;
  httpStatus?: number;
}

type StandaloneFetchResult<T> =
  | { ok: true; data: T }
  | ({ ok: false } & McpBridgeErrorState);

export interface UIBridgeMCPServerOptions {
  host?: LoopbackHost;
  port?: number;
  authDir?: string;
  projectRoot?: string;
}

export class UIBridgeMCPServer {
  private server: Server;
  private isStandalone: boolean;
  private bridgeBaseUrl: string;
  private authDir: string;
  private projectRoot: string;
  private cachedMcpAuth: {
    token: string;
    expiresAt: number;
    mtimeMs: number;
    size: number;
  } | null = null;

  constructor(isStandalone?: boolean, options: UIBridgeMCPServerOptions = {}) {
    this.isStandalone =
      isStandalone !== undefined
        ? isStandalone
        : (process.argv[1]?.includes('mcp-server') || false);
    const bridgeHost = validateLoopbackHost(options.host ?? config.httpHost);
    const bridgePort = options.port ?? config.httpPort;
    this.bridgeBaseUrl = buildLoopbackUrl('http', bridgeHost, bridgePort);
    this.authDir = options.authDir ?? config.authDir;
    this.projectRoot = options.projectRoot ?? config.projectRoot;

    this.server = new Server(
      {
        name: 'ui-bridge-mcp-server',
        version: '0.1.0',
      },
      {
        capabilities: {
          tools: {},
          prompts: {},
        },
      }
    );

    this.setupToolHandlers();
    this.setupPromptHandlers();
  }

  public getBridgeBaseUrl(): string {
    return this.bridgeBaseUrl;
  }

  /**
   * Loads the read-only MCP token from bridge-auth.json, reloading when the file changes
   * (mtime or size) or when explicitly forced after a 401 rotation response.
   * Never reads pairing codes or extension session tokens.
   */
  private loadMcpToken(forceReload: boolean = false): string | null {
    const authFilePath = path.join(this.authDir, MCP_AUTH_FILENAME);

    let fileMtimeMs = -1;
    let fileSize = -1;
    try {
      const stat = fs.lstatSync(authFilePath);
      if (stat.isSymbolicLink() || stat.isDirectory() || stat.nlink > 1) {
        this.cachedMcpAuth = null;
        return null;
      }
      fileMtimeMs = stat.mtimeMs;
      fileSize = stat.size;
    } catch {
      this.cachedMcpAuth = null;
      return null;
    }

    const fileChanged =
      !this.cachedMcpAuth ||
      this.cachedMcpAuth.mtimeMs !== fileMtimeMs ||
      this.cachedMcpAuth.size !== fileSize;

    if (forceReload || fileChanged) {
      const loaded = readMcpAuthFile(this.authDir, { projectRoot: this.projectRoot });
      if (!loaded) {
        this.cachedMcpAuth = null;
        return null;
      }
      this.cachedMcpAuth = {
        token: loaded.payload.token,
        expiresAt: loaded.payload.expiresAt,
        mtimeMs: loaded.mtimeMs,
        size: fileSize,
      };
    }

    return this.cachedMcpAuth?.token ?? null;
  }

  /**
   * Performs an authenticated read-only GET request against one of the 3 allowed MCP endpoints.
   * Sends Bearer credentials in Authorization header only; retries at most once on 401 if a rotated token exists.
   */
  private async fetchProtectedBridgeJson<T>(
    endpoint: McpBridgeEndpoint
  ): Promise<StandaloneFetchResult<T>> {
    const token = this.loadMcpToken(false);
    if (!token) {
      console.error(`[MCP] Missing or invalid read-only MCP credentials for ${endpoint}`);
      return {
        ok: false,
        status: 'auth_unavailable',
        error: 'UI Bridge MCP authentication credentials are missing, unreadable, or invalid.',
        actionRequired:
          'Start or restart the local UI Bridge server so it generates a valid read-only bridge-auth.json credential.',
      };
    }

    const executeRequest = async (bearerToken: string): Promise<Response> =>
      fetch(`${this.bridgeBaseUrl}${endpoint}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      });

    let res: Response;
    try {
      res = await executeRequest(token);
    } catch {
      return {
        ok: false,
        status: 'bridge_offline',
        error: 'Could not connect to the local UI Bridge server.',
        actionRequired: 'Start the local UI Bridge server (npm run dev:bridge) and try again.',
      };
    }

    // Bounded single retry on 401 ONLY when bridge-auth.json contains a newly rotated token
    if (res.status === 401) {
      const reloadedToken = this.loadMcpToken(true);
      if (reloadedToken && reloadedToken !== token) {
        try {
          res = await executeRequest(reloadedToken);
        } catch {
          return {
            ok: false,
            status: 'bridge_offline',
            error: 'Could not connect to the local UI Bridge server during credential retry.',
            actionRequired: 'Verify the local UI Bridge server is running and try again.',
          };
        }
      }
    }

    if (res.ok) {
      try {
        const data = (await res.json()) as T;
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          status: 'bridge_error',
          httpStatus: res.status,
          error: 'UI Bridge server returned an invalid JSON response.',
          actionRequired: 'Check the local UI Bridge server logs and try again.',
        };
      }
    }

    if (res.status === 401) {
      this.cachedMcpAuth = null;
      console.error(`[MCP] Bridge rejected MCP authentication for ${endpoint} (HTTP 401)`);
      return {
        ok: false,
        status: 'auth_failed',
        httpStatus: 401,
        error: 'UI Bridge rejected MCP authentication (HTTP 401). Credentials may be invalid, expired, or revoked.',
        actionRequired:
          'Verify the local UI Bridge server is running and restart it to issue fresh read-only MCP credentials.',
      };
    }

    if (res.status === 403) {
      console.error(`[MCP] Bridge denied MCP access for ${endpoint} (HTTP 403)`);
      return {
        ok: false,
        status: 'auth_forbidden',
        httpStatus: 403,
        error: 'UI Bridge denied MCP access (HTTP 403).',
        actionRequired:
          'Ensure the MCP server connects to the configured loopback host using its dedicated read-only credential.',
      };
    }

    console.error(`[MCP] Bridge request failed for ${endpoint} (HTTP ${res.status})`);
    return {
      ok: false,
      status: 'bridge_error',
      httpStatus: res.status,
      error: `UI Bridge server returned HTTP ${res.status}.`,
      actionRequired: 'Check the local UI Bridge server status and try again.',
    };
  }

  private formatBridgeErrorResponse(err: McpBridgeErrorState) {
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              status: err.status,
              error: err.error,
              actionRequired: err.actionRequired,
              ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {}),
            },
            null,
            2
          ),
        },
      ],
    };
  }

  /**
   * Retrieves the current UI Bridge session state.
   * Uses in-process state when embedded, or queries local HTTP API when running standalone.
   */
  private async getSessionState(): Promise<{
    element: SelectedElement | null;
    prompt: StructuredAIPrompt | null;
    errorResult?: McpBridgeErrorState;
  }> {
    if (!this.isStandalone) {
      return {
        element: wsServer.getLatestElement(),
        prompt: wsServer.getLatestPrompt(),
      };
    }

    const result = await this.fetchProtectedBridgeJson<{
      element?: SelectedElement | null;
      latestPrompt?: StructuredAIPrompt | null;
    }>('/api/latest-context');

    if (!result.ok) {
      return {
        element: null,
        prompt: null,
        errorResult: {
          status: result.status,
          error: result.error,
          actionRequired: result.actionRequired,
          httpStatus: result.httpStatus,
        },
      };
    }

    return {
      element: result.data.element || null,
      prompt: result.data.latestPrompt || null,
    };
  }

  /**
   * Retrieves the currently staged UI Bridge task.
   * Uses in-process state when embedded, or queries local HTTP API when running standalone.
   */
  private async getStagedTask(): Promise<{
    task: StagedTask | null;
    errorResult?: McpBridgeErrorState;
  }> {
    if (!this.isStandalone) {
      return { task: wsServer.getLatestStagedTask() };
    }

    const result = await this.fetchProtectedBridgeJson<{
      task?: StagedTask | null;
    }>('/api/staged-task');

    if (!result.ok) {
      return {
        task: null,
        errorResult: {
          status: result.status,
          error: result.error,
          actionRequired: result.actionRequired,
          httpStatus: result.httpStatus,
        },
      };
    }

    return { task: result.data.task || null };
  }

  private setupToolHandlers(): void {
    // List available MCP tools
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: [
          {
            name: 'get_selected_element',
            description:
              'Returns DOM tag name, id, CSS classes, text content, CSS selector, attributes, layout dimensions, and hierarchy for the currently selected browser element.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_source_location',
            description:
              'Returns the React component name, source file path, line number, and column number resolved via React Fiber. Never invents data; clearly reports if source mapping is unavailable.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_computed_styles',
            description:
              'Returns structured computed CSS for the selected element, including box model, padding, margin, colors, typography, border radius, position, and layout rules.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_component_context',
            description:
              'Returns React component hierarchy and surrounding source code excerpt with line numbers loaded directly from disk.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_page_context',
            description:
              'Returns current page URL, route/pathname, document title, and inspection timestamp.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_ui_issues',
            description:
              'Returns the developer-reported problem, 7-part AI diagnostic breakdown, and generated 8-section agent prompt.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_viewport_state',
            description:
              'Returns viewport width, height, scroll offsets, device pixel ratio, and element viewport visibility.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_verification_report',
            description:
              'Returns the deterministic verification report comparing the selected element before vs after source code changes (property diffs, source mapping validity, responsive behavior).',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'get_staged_task',
            description:
              'Returns the currently staged UI Bridge task containing taskId, elementId, component, source file, line/column, page URL, pageSessionId, problem description, generated prompt, code context, constraints, and verification requirements.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      };
    });

    // Handle tool invocations
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name } = request.params;

      // Common helper for no selection
      const noSelectionResponse = () => ({
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                status: 'no_selection',
                error: 'No UI element is currently selected in UI Bridge.',
                actionRequired:
                  'Open the local React app in Chrome, activate "Inspect UI" in UI Bridge, and click the element to inspect.',
              },
              null,
              2
            ),
          },
        ],
      });

      const needsSessionState =
        name === 'get_selected_element' ||
        name === 'get_source_location' ||
        name === 'get_computed_styles' ||
        name === 'get_component_context' ||
        name === 'get_page_context' ||
        name === 'get_ui_issues' ||
        name === 'get_viewport_state';

      let element: SelectedElement | null = null;
      let prompt: StructuredAIPrompt | null = null;
      if (needsSessionState) {
        const sessionState = await this.getSessionState();
        if (sessionState.errorResult) {
          return this.formatBridgeErrorResponse(sessionState.errorResult);
        }
        element = sessionState.element;
        prompt = sessionState.prompt;
      }

      switch (name) {
        // 1. get_selected_element
        case 'get_selected_element': {
          if (!element) return noSelectionResponse();

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    status: 'selected',
                    tagName: element.element.tagName,
                    id: element.element.id || null,
                    classList: element.element.classList,
                    text: element.element.text,
                    cssSelector: element.element.cssSelector,
                    attributes: element.element.attributes,
                    layout: element.layout,
                    hierarchy: element.hierarchy,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 2. get_source_location
        case 'get_source_location': {
          if (!element) return noSelectionResponse();

          const sourceInfo = element.source || (element as any).reactMetadata;
          const mapping = sourceMapper.resolveSourceLocation(sourceInfo);

          if (!mapping || !mapping.originalFileName) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify(
                    {
                      status: 'unavailable',
                      confidence: 'failed',
                      componentName: sourceInfo?.componentName || element.element.tagName,
                      message: 'React Fiber dev metadata (_debugSource) was not found on this element.',
                      possibleCauses: [
                        'Element is a native DOM element not rendered directly by React',
                        'Application was built without React dev tooling or debug transform',
                        'Vite dev server module boundary did not attach _debugSource',
                      ],
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    status: 'mapped',
                    confidence: mapping.fileExists ? 'high' : 'fallback',
                    componentName: mapping.componentName,
                    sourceFile: mapping.originalFileName,
                    absolutePath: mapping.resolvedAbsolutePath,
                    lineNumber: mapping.lineNumber,
                    columnNumber: mapping.columnNumber,
                    fileExistsOnDisk: mapping.fileExists,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 3. get_computed_styles
        case 'get_computed_styles': {
          if (!element) return noSelectionResponse();

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    selector: element.element.cssSelector,
                    boxModel: {
                      display: element.styles.display,
                      position: element.styles.position,
                      boxSizing: element.styles.boxSizing,
                      width: `${element.layout.width}px`,
                      height: `${element.layout.height}px`,
                      padding: element.styles.padding,
                      margin: element.styles.margin,
                      border: element.styles.border,
                      borderRadius: element.styles.borderRadius,
                    },
                    colors: {
                      color: element.styles.color,
                      backgroundColor: element.styles.backgroundColor,
                    },
                    typography: element.styles.font,
                    layoutRules: {
                      flexDirection: element.styles.flexDirection || null,
                      justifyContent: element.styles.justifyContent || null,
                      alignItems: element.styles.alignItems || null,
                      gap: element.styles.gap || null,
                      zIndex: element.styles.zIndex,
                      overflow: element.styles.overflow,
                      opacity: element.styles.opacity,
                      boxShadow: element.styles.boxShadow,
                    },
                    rawComputed: element.styles.rawComputed,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 4. get_component_context
        case 'get_component_context': {
          if (!element) return noSelectionResponse();

          const sourceInfo = element.source || (element as any).reactMetadata;
          const mapping = sourceMapper.resolveSourceLocation(sourceInfo);
          const sourceContext = mapping ? sourceAnalyzer.extractContext(mapping) : null;

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    componentName: sourceInfo?.componentName || element.element.tagName,
                    componentHierarchy: sourceInfo?.componentHierarchy || [],
                    sourceLocation: mapping
                      ? {
                          file: mapping.originalFileName,
                          absolutePath: mapping.resolvedAbsolutePath,
                          targetLine: mapping.lineNumber,
                          columnNumber: mapping.columnNumber,
                          fileExistsOnDisk: mapping.fileExists,
                        }
                      : null,
                    codeExcerpt: sourceContext
                      ? {
                          startLine: sourceContext.startLine,
                          endLine: sourceContext.endLine,
                          targetLine: sourceContext.targetLine,
                          annotatedSource: sourceContext.surroundingCode,
                        }
                      : null,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 5. get_page_context
        case 'get_page_context': {
          if (!element) return noSelectionResponse();

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    url: element.page.url,
                    pathname: element.page.pathname,
                    hash: element.page.hash,
                    search: element.page.search,
                    title: element.page.title,
                    inspectedAt: new Date(element.timestamp).toISOString(),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 6. get_ui_issues
        case 'get_ui_issues': {
          if (!element) return noSelectionResponse();

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    hasIssueReported: !!prompt,
                    problemDescription: prompt?.problem || null,
                    diagnosis: prompt?.diagnosis || null,
                    generatedPrompt: prompt?.fullPromptText || null,
                    sourceMappingStatus: prompt?.sourceMappingStatus || 'unknown',
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 7. get_viewport_state
        case 'get_viewport_state': {
          if (!element) return noSelectionResponse();

          const isVisible =
            element.layout.top >= 0 &&
            element.layout.left >= 0 &&
            element.layout.bottom <= element.viewport.height &&
            element.layout.right <= element.viewport.width;

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    viewport: element.viewport,
                    elementBoundingRect: element.layout,
                    isVisibleInViewport: isVisible,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        // 8. get_verification_report
        case 'get_verification_report': {
          let report = !this.isStandalone ? verificationEngine.getLatestReport() : null;
          if (this.isStandalone) {
            const verifyResult = await this.fetchProtectedBridgeJson<{
              report?: any;
            }>('/api/verify/latest');
            if (!verifyResult.ok) {
              return this.formatBridgeErrorResponse(verifyResult);
            }
            report = verifyResult.data.report || null;
          }

          if (!report) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify(
                    {
                      status: 'no_verification_run',
                      message: 'No verification comparison has been executed yet.',
                      actionRequired:
                        'Select an element, apply source code changes, let Vite rebuild, and trigger verification in UI Bridge.',
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(report, null, 2),
              },
            ],
          };
        }

        // 9. get_staged_task
        case 'get_staged_task': {
          const stagedResult = await this.getStagedTask();
          if (stagedResult.errorResult) {
            return this.formatBridgeErrorResponse(stagedResult.errorResult);
          }
          const stagedTask = stagedResult.task;
          if (!stagedTask) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify(
                    {
                      status: 'no_staged_task',
                      error: 'No UI Bridge task is currently staged for Antigravity.',
                      actionRequired:
                        'Inspect a UI element in Chrome, generate an AI prompt, and click "Send to Antigravity" in the UI Bridge panel.',
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  {
                    status: 'staged_task_ready',
                    task: stagedTask,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        default:
          throw new Error(`Unknown tool name: ${name}`);
      }
    });
  }

  private setupPromptHandlers(): void {
    // List available MCP prompts
    this.server.setRequestHandler(ListPromptsRequestSchema, async () => {
      return {
        prompts: [
          {
            name: 'ui_bridge_task',
            description:
              'Returns the currently staged UI Bridge task containing element, component, source file, line/column, page URL, pageSessionId, problem description, generated AI prompt, code context, constraints, and verification requirements.',
          },
        ],
      };
    });

    // Handle MCP prompt retrieval
    this.server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const { name } = request.params;
      if (name !== 'ui_bridge_task') {
        throw new Error(`Unknown prompt name: ${name}`);
      }

      const stagedResult = await this.getStagedTask();
      if (stagedResult.errorResult) {
        return {
          description: `UI Bridge MCP error (${stagedResult.errorResult.status})`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `${stagedResult.errorResult.error} ${stagedResult.errorResult.actionRequired}`,
              },
            },
          ],
        };
      }
      const stagedTask = stagedResult.task;
      if (!stagedTask) {
        return {
          description: 'No staged UI Bridge task available',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: 'No UI Bridge task is currently staged for Antigravity. Open your web application in Chrome, inspect an element using UI Bridge, click "Analyze", and click "Send to Antigravity".',
              },
            },
          ],
        };
      }

      const promptBody = stagedTask.generatedAIPrompt || stagedTask.problemDescription;
      const jsonBlock = JSON.stringify(stagedTask, null, 2);

      return {
        description: `UI Bridge Task: ${stagedTask.component} (${stagedTask.taskId})`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `${promptBody}\n\n---\n### Staged Task Context\n\`\`\`json\n${jsonBlock}\n\`\`\``,
            },
          },
        ],
      };
    });
  }

  public async startStdio(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('[MCP] UI Bridge MCP Server listening over stdio');
  }
}

// Allow direct execution: `node bridge-server/dist/mcp-server.js` or `tsx src/mcp-server.ts`
if (process.argv[1]?.endsWith('mcp-server.ts') || process.argv[1]?.endsWith('mcp-server.js')) {
  const mcp = new UIBridgeMCPServer();
  mcp.startStdio().catch((err) => {
    console.error('[MCP] Fatal error:', err);
    process.exit(1);
  });
}
