import http from 'http';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { config, LoopbackHost, validateLoopbackHost } from './config.js';
import { wsServer } from './ws-server.js';
import { apiRouter } from './api-routes.js';

const app = express();
export { app };

// Middleware
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// REST Routes
app.use(apiRouter);

export interface StartBridgeServerOptions {
  port?: number;
  host?: LoopbackHost;
  exitOnError?: boolean;
}

export function startBridgeServer(options: StartBridgeServerOptions = {}): http.Server {
  const port = options.port ?? config.httpPort;
  const host = validateLoopbackHost(options.host ?? config.httpHost);

  const runtimeServer = http.createServer(app);

  const runtimeWebSocketServer = wsServer.initialize(runtimeServer);
  runtimeWebSocketServer.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      `[Bridge WebSocket Server] Failed to start with HTTP listener on loopback ${host}:${port}: ${error.message}`
    );
  });

  runtimeServer.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      `[Bridge Server] Failed to start on loopback ${host}:${port}: ${error.message}`
    );
    if (options.exitOnError) {
      process.exitCode = 1;
    }
  });

  runtimeServer.listen(port, host, () => {
    const address = runtimeServer.address();
    const boundAddress =
      typeof address === 'object' && address ? address.address : host;

    console.log(`====================================================`);
    console.log(`   🌉 UI Bridge Local Server Running`);
    console.log(`   HTTP API:    http://${host}:${port}`);
    console.log(`   WebSocket:   ws://${host}:${port}/ws`);
    console.log(`   Bound interface: ${boundAddress}`);
    console.log(`   Demo App:    ${config.demoAppPath}`);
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
  startBridgeServer({ exitOnError: true });
}
