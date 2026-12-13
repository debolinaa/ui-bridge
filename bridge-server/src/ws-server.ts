import { WebSocketServer, WebSocket, VerifyClientCallbackAsync } from 'ws';
import { Server as HttpServer } from 'http';
import {
  ProblemReportRequest,
  SelectedElement,
  SnapshotComparisonResult,
  StagedTask,
  StructuredAIPrompt,
  WebSocketMessage,
} from './types/index.js';
import { config } from './config.js';
import { BridgeAuthManager, SlidingWindowRateLimiter } from './auth.js';
import { sourceMapper } from './source-mapper.js';
import { sourceAnalyzer } from './source-analyzer.js';
import { aiEngine } from './ai-engine.js';
import { snapshotDiffEngine } from './snapshot-diff.js';
import { verificationEngine } from './verification.js';

export const WS_CLOSE_UNAUTHORIZED = 4401;
export const WS_CLOSE_FORBIDDEN = 4403;

const WS_QUERY_CREDENTIAL_KEYS = new Set([
  'token',
  'auth',
  'access_token',
  'accesstoken',
  'apikey',
  'api_key',
  'pairingcode',
  'pairing_code',
  'secret',
]);

export interface WebSocketRateLimitOverrides {
  general?: { maxRequests?: number; windowMs?: number };
  analyze?: { maxRequests?: number; windowMs?: number };
  now?: () => number;
}

export interface WebSocketServerInitOptions {
  authManager: BridgeAuthManager;
  getBoundPort: () => number;
  maxPayloadBytes?: number;
  authTimeoutMs?: number;
  maxClients?: number;
  rateLimitOverrides?: WebSocketRateLimitOverrides;
}

export interface ConnectedClient {
  id: string;
  ws: WebSocket;
  clientType?: 'extension' | 'panel' | 'ide-agent';
  connectedAt: number;
  authenticated: boolean;
  origin?: string;
  sessionId?: string;
  authTimeout?: NodeJS.Timeout | null;
}

export class UIBridgeWebSocketServer {
  private wss: WebSocketServer | null = null;
  private clients: Map<string, ConnectedClient> = new Map();
  private authManager: BridgeAuthManager | null = null;
  private generalLimiter: SlidingWindowRateLimiter | null = null;
  private analyzeLimiter: SlidingWindowRateLimiter | null = null;
  private latestCapturedElement: SelectedElement | null = null;
  private latestPrompt: StructuredAIPrompt | null = null;
  private latestStagedTask: StagedTask | null = null;
  private isInspectModeActive: boolean = false;

  public initialize(server: HttpServer, options: WebSocketServerInitOptions): WebSocketServer {
    const authManager = options.authManager;
    const getBoundPort = options.getBoundPort;
    const maxPayloadBytes = options.maxPayloadBytes ?? config.wsMaxPayloadBytes;
    const authTimeoutMs = options.authTimeoutMs ?? config.wsAuthTimeoutMs;
    const maxClients = options.maxClients ?? config.wsMaxClients;

    this.authManager = authManager;
    this.generalLimiter = new SlidingWindowRateLimiter({
      maxRequests: options.rateLimitOverrides?.general?.maxRequests ?? 120,
      windowMs: options.rateLimitOverrides?.general?.windowMs ?? 60 * 1000,
      now: options.rateLimitOverrides?.now,
    });
    this.analyzeLimiter = new SlidingWindowRateLimiter({
      maxRequests: options.rateLimitOverrides?.analyze?.maxRequests ?? 15,
      windowMs: options.rateLimitOverrides?.analyze?.windowMs ?? 60 * 1000,
      now: options.rateLimitOverrides?.now,
    });

    const verifyClient: VerifyClientCallbackAsync = (info, callback) => {
      const req = info.req;

      // 1. Validate Host header (DNS rebinding guard)
      const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
      if (!authManager.isAllowedHost(hostHeader, getBoundPort())) {
        callback(false, 403, 'Forbidden');
        return;
      }

      // 2. Reject credentials placed in WebSocket URL query strings
      try {
        const parsedUrl = new URL(req.url || '/ws', 'http://127.0.0.1');
        for (const key of parsedUrl.searchParams.keys()) {
          if (WS_QUERY_CREDENTIAL_KEYS.has(key.toLowerCase())) {
            callback(false, 401, 'Unauthorized');
            return;
          }
        }
      } catch {
        callback(false, 400, 'Bad Request');
        return;
      }

      // 3. Validate Origin header strictly against allowlisted extension IDs
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;
      if (!originHeader || !authManager.isAllowedOrigin(originHeader)) {
        callback(false, 403, 'Forbidden');
        return;
      }

      // 4. Enforce maximum concurrent client count (including pending-auth sockets)
      if (this.clients.size >= maxClients) {
        callback(false, 503, 'Service Unavailable');
        return;
      }

      callback(true);
    };

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: maxPayloadBytes,
      verifyClient,
    });

    this.wss.on('connection', (ws: WebSocket, req) => {
      // Defensive cap check against concurrent upgrade race
      if (this.clients.size >= maxClients) {
        ws.close(1013, 'Too many connections');
        return;
      }

      const clientId = `client_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;
      const client: ConnectedClient = {
        id: clientId,
        ws,
        connectedAt: Date.now(),
        authenticated: false,
        origin: originHeader,
        authTimeout: null,
      };
      this.clients.set(clientId, client);

      console.log(`[WS] Client connected (pending auth): ${clientId} (${req.socket.remoteAddress})`);

      // Enforce authentication deadline (never send CONNECTION_ACK before AUTH succeeds)
      client.authTimeout = setTimeout(() => {
        if (!client.authenticated) {
          console.warn(`[WS] Authentication timeout for ${clientId}`);
          this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
        }
      }, authTimeoutMs);
      client.authTimeout.unref();

      ws.on('message', async (data: string | Buffer) => {
        // Rate limit check per connected client
        const rateResult = this.generalLimiter?.check(`ws:${client.id}`);
        if (rateResult && !rateResult.allowed) {
          if (!client.authenticated) {
            this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
            return;
          }
          this.sendRaw(client.ws, {
            type: 'ERROR',
            payload: {
              error: 'Rate limit exceeded',
              retryAfterSeconds: rateResult.retryAfterSeconds,
            },
            timestamp: Date.now(),
          });
          return;
        }

        let message: WebSocketMessage;
        try {
          const rawMessage = data.toString();
          const parsed = JSON.parse(rawMessage);
          if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
            throw new Error('Invalid message envelope');
          }
          message = parsed as WebSocketMessage;
        } catch {
          // Never log raw message bytes because they may contain malformed credentials
          console.warn(`[WS] Invalid JSON message from ${clientId}`);
          if (!client.authenticated) {
            this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
          } else {
            this.sendRaw(client.ws, {
              type: 'ERROR',
              payload: { error: 'Invalid message format' },
              timestamp: Date.now(),
            });
          }
          return;
        }

        // First message MUST be AUTH before any protocol message is processed
        if (!client.authenticated) {
          if (message.type !== 'AUTH') {
            console.warn(`[WS] Rejected unauthenticated message (${message.type}) from ${clientId}`);
            this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
            return;
          }
          this.handleAuthMessage(client, message, false);
          return;
        }

        // Allow optional in-band token refresh via AUTH on an already-authenticated socket
        if (message.type === 'AUTH') {
          this.handleAuthMessage(client, message, true);
          return;
        }

        // Re-validate session expiry and revocation on EVERY inbound message
        if (!client.sessionId || !authManager.isSessionActive(client.sessionId)) {
          console.warn(`[WS] Closing expired or revoked session for ${clientId}`);
          client.authenticated = false;
          this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
          return;
        }

        // Apply tighter rate limit for AI analysis requests
        if (message.type === 'ANALYSIS_REQUEST') {
          const analyzeRate = this.analyzeLimiter?.check(`ws-analyze:${client.id}`);
          if (analyzeRate && !analyzeRate.allowed) {
            this.sendRaw(client.ws, {
              type: 'ERROR',
              payload: {
                error: 'Rate limit exceeded',
                retryAfterSeconds: analyzeRate.retryAfterSeconds,
              },
              timestamp: Date.now(),
            });
            return;
          }
        }

        try {
          await this.handleMessage(client, message);
        } catch (err: any) {
          console.error(`[WS] Message handler error for ${clientId}:`, err?.name || 'Error');
        }
      });

      ws.on('close', () => {
        this.clearClientAuthTimer(client);
        console.log(`[WS] Client disconnected: ${clientId}`);
        this.clients.delete(clientId);
      });

      ws.on('error', (err) => {
        console.error(`[WS] Error on client ${clientId}:`, err?.message || 'Socket error');
      });
    });

    console.log(`[WS] WebSocket server initialized on path /ws`);
    return this.wss;
  }

  private clearClientAuthTimer(client: ConnectedClient): void {
    if (client.authTimeout) {
      clearTimeout(client.authTimeout);
      client.authTimeout = null;
    }
  }

  private sendRaw(ws: WebSocket, message: WebSocketMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private rejectAndCloseClient(
    client: ConnectedClient,
    closeCode: number,
    errorText: string
  ): void {
    this.clearClientAuthTimer(client);
    client.authenticated = false;
    this.sendRaw(client.ws, {
      type: 'AUTH_ERROR',
      payload: { error: errorText },
      timestamp: Date.now(),
    });
    if (
      client.ws.readyState === WebSocket.OPEN ||
      client.ws.readyState === WebSocket.CONNECTING
    ) {
      client.ws.close(closeCode, errorText);
    }
  }

  private handleAuthMessage(
    client: ConnectedClient,
    message: WebSocketMessage,
    isRefresh: boolean
  ): void {
    const authManager = this.authManager;
    if (!authManager) {
      this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
      return;
    }

    const token =
      typeof (message.payload as any)?.token === 'string'
        ? ((message.payload as any).token as string).trim()
        : '';

    if (!token) {
      console.warn(`[WS] Auth rejected for ${client.id} (reason=missing_token)`);
      this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
      return;
    }

    // Read-only MCP tokens must NEVER authenticate WebSocket clients
    const mcpCheck = authManager.verifyMcpToken(token);
    if (mcpCheck.ok) {
      console.warn(`[WS] Auth rejected for ${client.id} (reason=mcp_token_forbidden)`);
      this.rejectAndCloseClient(client, WS_CLOSE_FORBIDDEN, 'Forbidden');
      return;
    }

    const verification = authManager.verifyExtensionToken(token, client.origin);
    if (!verification.ok) {
      console.warn(`[WS] Auth rejected for ${client.id} (reason=${verification.reason})`);
      const isOriginError =
        verification.reason === 'origin_mismatch' ||
        verification.reason === 'origin_not_allowed';
      this.rejectAndCloseClient(
        client,
        isOriginError ? WS_CLOSE_FORBIDDEN : WS_CLOSE_UNAUTHORIZED,
        isOriginError ? 'Forbidden' : 'Unauthorized'
      );
      return;
    }

    this.clearClientAuthTimer(client);
    client.authenticated = true;
    client.sessionId = verification.sessionId;

    this.sendRaw(client.ws, {
      type: 'AUTH_OK',
      clientId: client.id,
      payload: {
        status: 'authenticated',
        sessionId: verification.sessionId,
        expiresAt: verification.expiresAt,
      },
      timestamp: Date.now(),
    });

    if (!isRefresh) {
      // Send initial CONNECTION_ACK ONLY after authentication succeeds
      this.sendRaw(client.ws, {
        type: 'CONNECTION_ACK',
        clientId: client.id,
        payload: {
          status: 'connected',
          serverTime: Date.now(),
          inspectMode: this.isInspectModeActive,
          hasLatestElement: !!this.latestCapturedElement,
        },
        timestamp: Date.now(),
      });
    }
  }

  public closeServer(targetWss?: WebSocketServer): void {
    const wssToClose = targetWss ?? this.wss;
    if (!wssToClose) {
      return;
    }

    for (const client of this.clients.values()) {
      this.clearClientAuthTimer(client);
    }

    for (const wsClient of wssToClose.clients) {
      wsClient.terminate();
    }

    wssToClose.close(() => {});

    if (this.wss === wssToClose) {
      this.wss = null;
      this.clients.clear();
      this.authManager = null;
      this.generalLimiter = null;
      this.analyzeLimiter = null;
    }
  }

  private async handleMessage(client: ConnectedClient, message: WebSocketMessage): Promise<void> {
    switch (message.type) {
      case 'CONNECTION_INIT': {
        client.clientType = message.clientType || 'extension';
        console.log(`[WS] Identified client ${client.id} as ${client.clientType}`);
        break;
      }

      case 'HEARTBEAT': {
        this.sendToClient(client.id, {
          type: 'HEARTBEAT_ACK',
          payload: { status: 'alive' },
          timestamp: Date.now(),
        });
        break;
      }

      case 'INSPECT_MODE_TOGGLE': {
        const targetState = (message.payload as { active?: boolean })?.active ?? !this.isInspectModeActive;
        this.isInspectModeActive = targetState;
        this.broadcast({
          type: 'INSPECT_MODE_STATUS',
          payload: { active: this.isInspectModeActive },
          timestamp: Date.now(),
        });
        break;
      }

      case 'ELEMENT_SELECTED': {
        const elementData = message.payload as SelectedElement;
        this.latestCapturedElement = elementData;
        if (!verificationEngine.getBaseline()) {
          verificationEngine.setBaseline(elementData);
        }
        const tagName = elementData.element?.tagName || (elementData as any).tagName || 'element';
        const compName = elementData.source?.componentName || (elementData as any).reactMetadata?.componentName || 'unknown';
        console.log(`[WS] Element selected: <${tagName}> in component <${compName} />`);

        // Broadcast to all clients (e.g. extension panel, IDE agents)
        this.broadcast({
          type: 'ELEMENT_SELECTED',
          payload: elementData,
          timestamp: Date.now(),
        });
        break;
      }

      case 'ANALYSIS_REQUEST': {
        const report = message.payload as ProblemReportRequest;
        const targetElement = report.elementData || this.latestCapturedElement;

        if (!targetElement) {
          this.sendToClient(client.id, {
            type: 'ANALYSIS_RESULT',
            payload: { error: 'No target element captured for analysis' },
            timestamp: Date.now(),
          });
          return;
        }

        // Lock in baseline BEFORE snapshot for verification
        verificationEngine.setBaseline(targetElement);

        console.log(`[WS] Analyzing element for problem: "${report.userProblemDescription}"`);

        // Resolve source mapping & code context
        const sourceInfo = targetElement.source || (targetElement as any).reactMetadata;
        const mapping = sourceMapper.resolveSourceLocation(sourceInfo);
        const sourceContext = mapping ? sourceAnalyzer.extractContext(mapping) : null;

        // Generate structured prompt
        const promptResult = await aiEngine.generateCodingPrompt(
          targetElement,
          sourceContext,
          report.userProblemDescription
        );

        this.latestPrompt = promptResult;

        this.broadcast({
          type: 'ANALYSIS_RESULT',
          payload: promptResult,
          timestamp: Date.now(),
        });
        break;
      }

      case 'SNAPSHOT_RECORD': {
        const snapshot = message.payload as any;
        snapshotDiffEngine.recordSnapshot(snapshot);
        console.log(`[WS] Recorded snapshot: ${snapshot.id} (${snapshot.label})`);
        break;
      }

      case 'SNAPSHOT_DIFF_REQUEST': {
        const { beforeId, afterId } = message.payload as { beforeId: string; afterId: string };
        const result: SnapshotComparisonResult | null = snapshotDiffEngine.compareSnapshots(beforeId, afterId);
        this.sendToClient(client.id, {
          type: 'SNAPSHOT_DIFF_RESULT',
          payload: result,
          timestamp: Date.now(),
        });
        break;
      }

      case 'VERIFICATION_BASELINE_RECORD': {
        const baseline = (message.payload as any)?.element || (message.payload as SelectedElement) || this.latestCapturedElement;
        if (baseline) {
          verificationEngine.setBaseline(baseline);
          console.log(`[WS] Recorded verification baseline: <${baseline.element?.tagName || 'element'}>`);
          this.broadcast({
            type: 'VERIFICATION_BASELINE_RECORD',
            payload: { elementId: baseline.id, selector: baseline.element?.cssSelector, timestamp: Date.now() },
            timestamp: Date.now(),
          });
        }
        break;
      }

      case 'VERIFICATION_RUN': {
        const payload = message.payload as any;
        const afterElement = payload?.afterElement || (payload as SelectedElement) || this.latestCapturedElement;
        const beforeElement = payload?.beforeElement;

        // Auto-adopt passed beforeElement as baseline if available
        if (beforeElement) {
          verificationEngine.setBaseline(beforeElement);
        }

        if (!verificationEngine.getBaseline()) {
          const errMsg = 'No baseline element recorded for verification. Please inspect or select an element first.';
          console.warn(`[WS] ${errMsg}`);
          this.sendToClient(client.id, {
            type: 'VERIFICATION_ERROR',
            payload: { error: errMsg },
            timestamp: Date.now(),
          });
          return;
        }

        if (afterElement) {
          try {
            const report = verificationEngine.verifyAgainstBaseline(afterElement);
            console.log(`[WS] Verification completed. Changes detected: ${report.hasDetectedChanges}, Summary:`, report.summary);
            this.broadcast({
              type: 'VERIFICATION_RESULT',
              payload: report,
              timestamp: Date.now(),
            });
          } catch (err: any) {
            console.error('[WS] Error executing verification against baseline:', err?.name || 'Error');
            this.broadcast({
              type: 'VERIFICATION_ERROR',
              payload: { error: 'Verification comparison failed on server' },
              timestamp: Date.now(),
            });
          }
        }
        break;
      }

      default:
        console.log(`[WS] Unknown message type received: ${message.type}`);
    }
  }

  public sendToClient(clientId: string, message: WebSocketMessage): void {
    const client = this.clients.get(clientId);
    if (client && client.authenticated && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  }

  public broadcast(message: WebSocketMessage, excludeClientId?: string): void {
    const payload = JSON.stringify(message);
    for (const [id, client] of this.clients.entries()) {
      if (id === excludeClientId || !client.authenticated) {
        continue;
      }
      if (this.authManager && (!client.sessionId || !this.authManager.isSessionActive(client.sessionId))) {
        this.rejectAndCloseClient(client, WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
        continue;
      }
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  }

  public getConnectedClientCount(): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (client.authenticated) {
        count += 1;
      }
    }
    return count;
  }

  public getLatestElement(): SelectedElement | null {
    return this.latestCapturedElement;
  }

  public setLatestElement(element: SelectedElement): void {
    this.latestCapturedElement = element;
  }

  public getLatestPrompt(): StructuredAIPrompt | null {
    return this.latestPrompt;
  }

  public setLatestPrompt(prompt: StructuredAIPrompt): void {
    this.latestPrompt = prompt;
  }

  public getLatestStagedTask(): StagedTask | null {
    return this.latestStagedTask;
  }

  public setStagedTask(task: StagedTask | null): void {
    this.latestStagedTask = task;
  }

  public clearStagedTask(): void {
    this.latestStagedTask = null;
  }
}

export const wsServer = new UIBridgeWebSocketServer();
