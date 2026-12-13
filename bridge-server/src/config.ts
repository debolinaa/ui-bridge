import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServerConfig {
  httpPort: number;
  wsPort: number;
  httpHost: '127.0.0.1' | '::1';
  projectRoot: string;
  demoAppPath: string;
  openaiApiKey?: string;
  openaiModel: string;
  nodeEnv: string;
  allowedExtensionIds: string[];
  authDir: string;
  pairingTtlMs: number;
  maxPairingAttempts: number;
  sessionTtlMs: number;
  sessionMaxLifetimeMs: number;
  sessionRotationGraceMs: number;
  mcpTokenTtlMs: number;
  mcpRotationGraceMs: number;
  jsonBodyLimit: string;
  wsMaxPayloadBytes: number;
  wsAuthTimeoutMs: number;
  wsMaxClients: number;
}

export type LoopbackHost = '127.0.0.1' | '::1';

export function validateLoopbackHost(rawHost?: string): LoopbackHost {
  if (rawHost === undefined || rawHost === '') {
    return '127.0.0.1';
  }

  const host = rawHost.trim();
  if (host === '127.0.0.1' || host === '::1') {
    return host;
  }

  throw new Error(
    `Unsafe UI Bridge host "${host}". The server must bind only to 127.0.0.1 or ::1.`
  );
}

export function formatLoopbackHostForUrl(host: LoopbackHost): string {
  return host.includes(':') ? `[${host}]` : host;
}

export function buildLoopbackUrl(
  protocol: 'http' | 'ws',
  host: LoopbackHost,
  port: number,
  pathname: string = ''
): string {
  return `${protocol}://${formatLoopbackHostForUrl(host)}:${port}${pathname}`;
}

const CHROME_EXTENSION_ID_REGEX = /^[a-p]{32}$/;

export function parseAllowedExtensionIds(raw?: string): string[] {
  if (!raw || !raw.trim()) {
    return [];
  }

  const ids: string[] = [];
  const seen = new Set<string>();

  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!id) continue;
    if (!CHROME_EXTENSION_ID_REGEX.test(id)) {
      throw new Error(
        `Invalid Chrome extension ID in ALLOWED_EXTENSION_IDS: "${id}". Expected 32 lowercase characters in [a-p].`
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

export function resolveDefaultAuthDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'ui-bridge');
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdgConfigHome, 'ui-bridge');
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}: "${raw}".`);
  }
  return parsed;
}

// Compute project root (assuming bridge-server is in <projectRoot>/bridge-server)
const computedProjectRoot = path.resolve(__dirname, '..', '..');
const computedDemoAppPath = path.resolve(computedProjectRoot, 'demo-app');

export const config: ServerConfig = {
  httpPort: parseInt(process.env.PORT || '49152', 10),
  wsPort: parseInt(process.env.WS_PORT || '49152', 10), // Share port or dedicated
  httpHost: validateLoopbackHost(process.env.HOST),
  projectRoot: process.env.PROJECT_ROOT || computedProjectRoot,
  demoAppPath: process.env.DEMO_APP_PATH || computedDemoAppPath,
  openaiApiKey: process.env.OPENAI_API_KEY,
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  nodeEnv: process.env.NODE_ENV || 'development',
  allowedExtensionIds: parseAllowedExtensionIds(process.env.ALLOWED_EXTENSION_IDS),
  authDir: process.env.UI_BRIDGE_AUTH_DIR?.trim() || resolveDefaultAuthDir(),
  pairingTtlMs: parsePositiveInt(process.env.BRIDGE_PAIRING_TTL_MS, 5 * 60 * 1000, 'BRIDGE_PAIRING_TTL_MS'),
  maxPairingAttempts: parsePositiveInt(process.env.BRIDGE_MAX_PAIRING_ATTEMPTS, 5, 'BRIDGE_MAX_PAIRING_ATTEMPTS'),
  sessionTtlMs: parsePositiveInt(process.env.BRIDGE_SESSION_TTL_MS, 2 * 60 * 60 * 1000, 'BRIDGE_SESSION_TTL_MS'),
  sessionMaxLifetimeMs: parsePositiveInt(
    process.env.BRIDGE_SESSION_MAX_LIFETIME_MS,
    12 * 60 * 60 * 1000,
    'BRIDGE_SESSION_MAX_LIFETIME_MS'
  ),
  sessionRotationGraceMs: parsePositiveInt(
    process.env.BRIDGE_SESSION_ROTATION_GRACE_MS,
    30 * 1000,
    'BRIDGE_SESSION_ROTATION_GRACE_MS'
  ),
  mcpTokenTtlMs: parsePositiveInt(process.env.BRIDGE_MCP_TOKEN_TTL_MS, 4 * 60 * 60 * 1000, 'BRIDGE_MCP_TOKEN_TTL_MS'),
  mcpRotationGraceMs: parsePositiveInt(
    process.env.BRIDGE_MCP_ROTATION_GRACE_MS,
    60 * 1000,
    'BRIDGE_MCP_ROTATION_GRACE_MS'
  ),
  jsonBodyLimit: process.env.BRIDGE_JSON_LIMIT?.trim() || '256kb',
  wsMaxPayloadBytes: parsePositiveInt(process.env.BRIDGE_WS_MAX_PAYLOAD_BYTES, 256 * 1024, 'BRIDGE_WS_MAX_PAYLOAD_BYTES'),
  wsAuthTimeoutMs: parsePositiveInt(process.env.BRIDGE_WS_AUTH_TIMEOUT_MS, 5000, 'BRIDGE_WS_AUTH_TIMEOUT_MS'),
  wsMaxClients: parsePositiveInt(process.env.BRIDGE_WS_MAX_CLIENTS, 10, 'BRIDGE_WS_MAX_CLIENTS'),
};
