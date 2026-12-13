import http from 'http';
import express, { Express } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildLoopbackUrl,
  config,
  formatLoopbackHostForUrl,
  LoopbackHost,
  validateLoopbackHost,
} from './config.js';
import { BridgeAuthManager } from './auth.js';
import {
  createHostValidationMiddleware,
  createOriginCorsMiddleware,
  createRateLimitMiddleware,
  createRouteAuthMiddleware,
  createSanitizedErrorHandler,
  RateLimitOverrides,
  rejectQueryCredentialsMiddleware,
  requireJsonContentTypeMiddleware,
} from './http-security.js';
import {
  UIBridgeWebSocketServer,
  WebSocketRateLimitOverrides,
  wsServer,
} from './ws-server.js';
import { apiRouter, createAuthRouter } from './api-routes.js';

export interface CreateBridgeAppOptions {
  authManager: BridgeAuthManager;
  getBoundPort: () => number;
  jsonBodyLimit?: string;
  rateLimitOverrides?: RateLimitOverrides;
}

/**
 * Builds the hardened Express application with strict SR-2 middleware ordering:
 * 1. Host header validation (DNS rebinding guard)
 * 2. Strict Origin validation & explicit CORS allowlist
 * 3. Tiered rate limiting
 * 4. Query-string credential rejection
 * 5. Route-level authentication & scope enforcement
 * 6. JSON Content-Type enforcement on POST routes
 * 7. 256 KB JSON parser (no urlencoded parser)
 * 8. Auth & API routers
 * 9. Sanitized error handler
 */
export function createBridgeApp(options: CreateBridgeAppOptions): Express {
  const bridgeApp = express();
  bridgeApp.disable('x-powered-by');

  bridgeApp.use(createHostValidationMiddleware(options.authManager, options.getBoundPort));
  bridgeApp.use(createOriginCorsMiddleware(options.authManager));
  bridgeApp.use(createRateLimitMiddleware(options.rateLimitOverrides));
  bridgeApp.use(rejectQueryCredentialsMiddleware);
  bridgeApp.use(createRouteAuthMiddleware(options.authManager));
  bridgeApp.use(requireJsonContentTypeMiddleware);
  bridgeApp.use(express.json({ limit: options.jsonBodyLimit ?? config.jsonBodyLimit, strict: true }));

  bridgeApp.use(createAuthRouter(options.authManager));
  bridgeApp.use(apiRouter);
  bridgeApp.use(createSanitizedErrorHandler());

  return bridgeApp;
}

export interface StartBridgeServerOptions {
  port?: number;
  host?: LoopbackHost;
  exitOnError?: boolean;
  wsServerInstance?: UIBridgeWebSocketServer;
  authManager?: BridgeAuthManager;
  jsonBodyLimit?: string;
  rateLimitOverrides?: RateLimitOverrides;
  wsMaxPayloadBytes?: number;
  wsAuthTimeoutMs?: number;
  wsMaxClients?: number;
  wsRateLimitOverrides?: WebSocketRateLimitOverrides;
}

export function startBridgeServer(options: StartBridgeServerOptions = {}): http.Server {
  const port = options.port ?? config.httpPort;
  const host = validateLoopbackHost(options.host ?? config.httpHost);
  const activeWsServer = options.wsServerInstance ?? wsServer;
  const formattedHost = formatLoopbackHostForUrl(host);

  const ownsAuthManager = !options.authManager;
  const authManager = options.authManager ?? new BridgeAuthManager({ host, port });

  // Fail closed BEFORE opening any network socket if credential directory/ACL setup fails
  if (!authManager.isInitialized()) {
    authManager.initialize(port);
  }

  let runtimeServer: http.Server | null = null;
  const getBoundPort = () => {
    const addr = runtimeServer?.address();
    return typeof addr === 'object' && addr ? addr.port : port;
  };

  const bridgeApp = createBridgeApp({
    authManager,
    getBoundPort,
    jsonBodyLimit: options.jsonBodyLimit,
    rateLimitOverrides: options.rateLimitOverrides,
  });

  runtimeServer = http.createServer(bridgeApp);

  const runtimeWebSocketServer = activeWsServer.initialize(runtimeServer, {
    authManager,
    getBoundPort,
    maxPayloadBytes: options.wsMaxPayloadBytes,
    authTimeoutMs: options.wsAuthTimeoutMs,
    maxClients: options.wsMaxClients,
    rateLimitOverrides: options.wsRateLimitOverrides,
  });
  let resourcesCleanedUp = false;
  const cleanupResources = () => {
    if (resourcesCleanedUp) return;
    resourcesCleanedUp = true;
    activeWsServer.closeServer(runtimeWebSocketServer);
    if (ownsAuthManager) {
      authManager.dispose();
    }
  };

  runtimeWebSocketServer.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      `[Bridge WebSocket Server] Failed to start with HTTP listener on loopback ${formattedHost}:${port}: ${error.message}`
    );
  });

  runtimeServer.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      `[Bridge Server] Failed to start on loopback ${formattedHost}:${port}: ${error.message}`
    );
    if (!runtimeServer.listening) {
      cleanupResources();
    }
    if (options.exitOnError) {
      process.exitCode = 1;
    }
  });

  runtimeServer.once('close', () => {
    cleanupResources();
  });

  runtimeServer.listen(port, host, () => {
    const address = runtimeServer!.address();
    const boundAddress =
      typeof address === 'object' && address ? address.address : host;
    const boundPort =
      typeof address === 'object' && address ? address.port : port;

    const httpUrl = buildLoopbackUrl('http', host, boundPort);
    const wsUrl = buildLoopbackUrl('ws', host, boundPort, '/ws');

    console.log(`====================================================`);
    console.log(`   🌉 UI Bridge Local Server Running`);
    console.log(`   HTTP API:    ${httpUrl}`);
    console.log(`   WebSocket:   ${wsUrl}`);
    console.log(`   Bound interface: ${boundAddress}`);
    console.log(`   Demo App:    ${config.demoAppPath}`);
    console.log(`   Pairing File: ${authManager.getPairingFilePath()}`);
    console.log(`   MCP Auth File: ${authManager.getMcpAuthFilePath()}`);
    if (authManager.getAllowedExtensionIds().length === 0) {
      console.warn(
        `   [Bridge Auth] ALLOWED_EXTENSION_IDS is empty; browser extension pairing is disabled until configured in bridge-server/.env.`
      );
    }
    console.log(`   OpenAI Key:  ${config.openaiApiKey ? 'Configured (Live AI)' : 'Not Set (Heuristic Fallback Active)'}`);
    console.log(`====================================================`);
  });

  return runtimeServer;
}

const modulePath = path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
const entryPath = process.argv[1]
  ? path.resolve(process.argv[1]).toLowerCase()
  : '';

if (entryPath === modulePath) {
  const server = startBridgeServer({ exitOnError: true });
  const shutdown = () => {
    server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
