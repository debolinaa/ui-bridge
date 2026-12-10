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
}

export type LoopbackHost = '127.0.0.1' | '::1';

export function validateLoopbackHost(rawHost?: string): LoopbackHost {
  const host = (rawHost || '127.0.0.1').trim();
  if (host === '127.0.0.1' || host === '::1') {
    return host;
  }

  throw new Error(
    `Unsafe UI Bridge host "${host}". The server must bind only to 127.0.0.1 or ::1.`
  );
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
};
