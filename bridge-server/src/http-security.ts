import { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { BridgeAuthManager, SlidingWindowRateLimiter } from './auth.js';

export type RouteAccessPolicy =
  | 'public'
  | 'pairing'
  | 'mcp-or-extension'
  | 'extension'
  | 'extension-active-only';

export interface RateLimitTierConfig {
  maxRequests: number;
  windowMs: number;
}

export interface RateLimitOverrides {
  pair?: Partial<RateLimitTierConfig>;
  analyze?: Partial<RateLimitTierConfig>;
  general?: Partial<RateLimitTierConfig>;
  now?: () => number;
}

export interface AuthenticatedRequestContext {
  scope: 'extension' | 'mcp-readonly';
  sessionId?: string;
  boundOrigin?: string;
  isGraceToken: boolean;
  rawToken: string;
}

const QUERY_CREDENTIAL_KEYS = new Set([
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

function normalizePathname(pathname: string): string {
  if (!pathname) return '/';
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

/**
 * Maps every HTTP method + path to its exact SR-2 authorization policy.
 * Defaults fail-closed to 'extension' for any unmatched path.
 */
export function resolveRouteAccessPolicy(method: string, pathname: string): RouteAccessPolicy {
  const upperMethod = method.toUpperCase();
  const normalizedPath = normalizePathname(pathname);

  if (upperMethod === 'GET' && normalizedPath === '/health') {
    return 'public';
  }

  if (upperMethod === 'POST' && normalizedPath === '/api/auth/pair') {
    return 'pairing';
  }

  if (upperMethod === 'POST' && normalizedPath === '/api/auth/rotate') {
    return 'extension-active-only';
  }

  if (
    upperMethod === 'GET' &&
    (normalizedPath === '/api/latest-context' ||
      normalizedPath === '/api/staged-task' ||
      normalizedPath === '/api/verify/latest')
  ) {
    return 'mcp-or-extension';
  }

  return 'extension';
}

export function extractRequestToken(req: Request): {
  present: boolean;
  token: string | null;
  malformed: boolean;
} {
  const authHeader = req.headers.authorization;
  const customHeader = req.headers['x-ui-bridge-token'];

  let bearerToken: string | null = null;
  if (authHeader !== undefined) {
    if (typeof authHeader !== 'string') {
      return { present: true, token: null, malformed: true };
    }
    const match = authHeader.trim().match(/^Bearer\s+(\S+)$/i);
    if (!match || !match[1]) {
      return { present: true, token: null, malformed: true };
    }
    bearerToken = match[1];
  }

  let customToken: string | null = null;
  if (customHeader !== undefined) {
    if (typeof customHeader !== 'string' || !customHeader.trim() || /\s/.test(customHeader.trim())) {
      return { present: true, token: null, malformed: true };
    }
    customToken = customHeader.trim();
  }

  if (bearerToken && customToken && bearerToken !== customToken) {
    return { present: true, token: null, malformed: true };
  }

  const token = bearerToken || customToken;
  return {
    present: Boolean(token),
    token,
    malformed: false,
  };
}

/**
 * Step 1: Host header validation (DNS rebinding protection across IPv4/IPv6 loopback).
 */
export function createHostValidationMiddleware(
  authManager: BridgeAuthManager,
  getBoundPort: () => number
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!authManager.isAllowedHost(hostHeader, getBoundPort())) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  };
}

/**
 * Step 2: Strict Origin validation and explicit CORS allowlist (replaces wildcard CORS).
 */
export function createOriginCorsMiddleware(authManager: BridgeAuthManager): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;

    if (originHeader !== undefined) {
      if (!authManager.isAllowedOrigin(originHeader)) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-UI-Bridge-Token');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method.toUpperCase() === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Step 3: Tiered sliding-window HTTP rate limiting.
 */
export function createRateLimitMiddleware(overrides: RateLimitOverrides = {}): RequestHandler {
  const pairLimiter = new SlidingWindowRateLimiter({
    maxRequests: overrides.pair?.maxRequests ?? 10,
    windowMs: overrides.pair?.windowMs ?? 5 * 60 * 1000,
    now: overrides.now,
  });
  const analyzeLimiter = new SlidingWindowRateLimiter({
    maxRequests: overrides.analyze?.maxRequests ?? 15,
    windowMs: overrides.analyze?.windowMs ?? 60 * 1000,
    now: overrides.now,
  });
  const generalLimiter = new SlidingWindowRateLimiter({
    maxRequests: overrides.general?.maxRequests ?? 120,
    windowMs: overrides.general?.windowMs ?? 60 * 1000,
    now: overrides.now,
  });

  return (req: Request, res: Response, next: NextFunction) => {
    const normalizedPath = normalizePathname(req.path);
    const method = req.method.toUpperCase();
    const remoteKey = req.socket.remoteAddress || 'loopback';

    let tier: 'pair' | 'analyze' | 'general' = 'general';
    let limiter = generalLimiter;
    if (method === 'POST' && normalizedPath === '/api/auth/pair') {
      tier = 'pair';
      limiter = pairLimiter;
    } else if (method === 'POST' && normalizedPath === '/api/analyze') {
      tier = 'analyze';
      limiter = analyzeLimiter;
    }

    const result = limiter.check(`${remoteKey}:${tier}`);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({ error: 'Rate limit exceeded' });
      return;
    }

    next();
  };
}

/**
 * Step 4: Reject credentials passed in URL query strings.
 */
export function rejectQueryCredentialsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const query = req.query || {};
  for (const key of Object.keys(query)) {
    if (QUERY_CREDENTIAL_KEYS.has(key.toLowerCase())) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }
  next();
}

/**
 * Step 5: Route-level authentication and scope enforcement.
 */
export function createRouteAuthMiddleware(authManager: BridgeAuthManager): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const policy = resolveRouteAccessPolicy(req.method, req.path);

    if (policy === 'public') {
      next();
      return;
    }

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : undefined;

    if (policy === 'pairing') {
      // Pairing requires an explicitly allowlisted extension Origin (never non-browser or unknown origin)
      if (!originHeader || !authManager.isAllowedOrigin(originHeader)) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      next();
      return;
    }

    const extracted = extractRequestToken(req);
    if (extracted.malformed || !extracted.present || !extracted.token) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const rawToken = extracted.token;

    if (policy === 'mcp-or-extension') {
      // Non-browser local MCP process authenticates with read-only mcpToken (no Origin header)
      const mcpCheck = authManager.verifyMcpToken(rawToken);
      if (mcpCheck.ok) {
        if (originHeader !== undefined) {
          res.status(403).json({ error: 'Forbidden' });
          return;
        }
        res.locals.auth = {
          scope: 'mcp-readonly',
          isGraceToken: mcpCheck.isGraceToken,
          rawToken,
        } satisfies AuthenticatedRequestContext;
        next();
        return;
      }

      const extCheck = authManager.verifyExtensionToken(rawToken, originHeader);
      if (extCheck.ok) {
        res.locals.auth = {
          scope: 'extension',
          sessionId: extCheck.sessionId,
          boundOrigin: extCheck.boundOrigin,
          isGraceToken: extCheck.isGraceToken,
          rawToken,
        } satisfies AuthenticatedRequestContext;
        next();
        return;
      }

      if (extCheck.reason === 'origin_mismatch' || extCheck.reason === 'origin_not_allowed') {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }

      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    // Policy is 'extension' or 'extension-active-only'
    // Explicitly reject read-only MCP tokens with 403 Forbidden (wrong scope)
    const mcpScopeCheck = authManager.verifyMcpToken(rawToken);
    if (mcpScopeCheck.ok) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const extCheck = authManager.verifyExtensionToken(rawToken, originHeader);
    if (!extCheck.ok) {
      if (extCheck.reason === 'origin_mismatch' || extCheck.reason === 'origin_not_allowed') {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (policy === 'extension-active-only' && extCheck.isGraceToken) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    res.locals.auth = {
      scope: 'extension',
      sessionId: extCheck.sessionId,
      boundOrigin: extCheck.boundOrigin,
      isGraceToken: extCheck.isGraceToken,
      rawToken,
    } satisfies AuthenticatedRequestContext;
    next();
  };
}

/**
 * Step 6: Enforce `application/json` Content-Type on mutating POST endpoints.
 */
export function requireJsonContentTypeMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method.toUpperCase() === 'POST') {
    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim() : '';
    if (!/^application\/json(?:\s*;.*)?$/i.test(contentType)) {
      res.status(415).json({ error: 'Unsupported Media Type' });
      return;
    }
  }
  next();
}

/**
 * Final sanitized Express error handler (413, 400 JSON syntax, sanitized 500).
 */
export function createSanitizedErrorHandler(): ErrorRequestHandler {
  return (err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }

    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ error: 'Payload Too Large' });
      return;
    }

    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err as any)?.status === 400)) {
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    console.error('[Bridge HTTP] Unexpected request error:', err?.name || 'Error');
    res.status(500).json({ error: 'Internal server error' });
  };
}
