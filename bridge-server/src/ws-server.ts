import { WebSocketServer, WebSocket } from 'ws';
import { Server as HttpServer } from 'http';
import {
  ProblemReportRequest,
  SelectedElement,
  SnapshotComparisonResult,
  StagedTask,
  StructuredAIPrompt,
  WebSocketMessage,
} from './types/index.js';
import { sourceMapper } from './source-mapper.js';
import { sourceAnalyzer } from './source-analyzer.js';
import { aiEngine } from './ai-engine.js';
import { snapshotDiffEngine } from './snapshot-diff.js';
import { verificationEngine } from './verification.js';

export interface ConnectedClient {
  id: string;
  ws: WebSocket;
  clientType?: 'extension' | 'panel' | 'ide-agent';
  connectedAt: number;
}

export class UIBridgeWebSocketServer {
  private wss: WebSocketServer | null = null;
  private clients: Map<string, ConnectedClient> = new Map();
  private latestCapturedElement: SelectedElement | null = null;
  private latestPrompt: StructuredAIPrompt | null = null;
  private latestStagedTask: StagedTask | null = null;
  private isInspectModeActive: boolean = false;

  public initialize(server: HttpServer): WebSocketServer {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws: WebSocket, req) => {
      const clientId = `client_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const client: ConnectedClient = {
        id: clientId,
        ws,
        connectedAt: Date.now(),
      };
      this.clients.set(clientId, client);

      console.log(`[WS] Client connected: ${clientId} (${req.socket.remoteAddress})`);

      // Send initial acknowledgement
      this.sendToClient(clientId, {
        type: 'CONNECTION_ACK',
        clientId,
        payload: {
          status: 'connected',
          serverTime: Date.now(),
          inspectMode: this.isInspectModeActive,
          hasLatestElement: !!this.latestCapturedElement,
        },
        timestamp: Date.now(),
      });

      ws.on('message', async (data: string | Buffer) => {
        try {
          const rawMessage = data.toString();
          const message: WebSocketMessage = JSON.parse(rawMessage);
          await this.handleMessage(client, message);
        } catch (error) {
          console.error(`[WS] Error parsing message from ${clientId}:`, error);
        }
      });

      ws.on('close', () => {
        console.log(`[WS] Client disconnected: ${clientId}`);
        this.clients.delete(clientId);
      });

      ws.on('error', (err) => {
        console.error(`[WS] Error on client ${clientId}:`, err);
      });
    });

    console.log(`[WS] WebSocket server initialized on path /ws`);
    return this.wss;
  }

  public closeServer(targetWss?: WebSocketServer): void {
    const wssToClose = targetWss ?? this.wss;
    if (!wssToClose) {
      return;
    }

    for (const wsClient of wssToClose.clients) {
      wsClient.terminate();
    }

    wssToClose.close(() => {});

    if (this.wss === wssToClose) {
      this.wss = null;
      this.clients.clear();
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
            console.error('[WS] Error executing verification against baseline:', err);
            this.broadcast({
              type: 'VERIFICATION_ERROR',
              payload: { error: err?.message || 'Verification comparison failed on server' },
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
    if (client && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  }

  public broadcast(message: WebSocketMessage, excludeClientId?: string): void {
    const payload = JSON.stringify(message);
    for (const [id, client] of this.clients.entries()) {
      if (id !== excludeClientId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  }

  public getConnectedClientCount(): number {
    return this.clients.size;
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
