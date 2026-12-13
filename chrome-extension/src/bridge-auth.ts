import { BridgeAuthStatus, BridgeConnectionState, WebSocketMessage } from './types';

export const AUTH_SESSION_STORAGE_KEY = 'uiBridgeAuthSession';
export const WS_CLOSE_UNAUTHORIZED = 4401;
export const WS_CLOSE_FORBIDDEN = 4403;
const ROTATION_LEAD_TIME_MS = 15 * 60 * 1000;

export interface StoredAuthSession {
  token: string;
  sessionId: string;
  expiresAt: number;
  absoluteExpiresAt: number;
}

export interface SessionStorageLike {
  get: (keys: string[]) => Promise<Record<string, any>>;
  set: (items: Record<string, any>) => Promise<void>;
  remove: (keys: string[]) => Promise<void>;
  setAccessLevel?: (options: { accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }) => Promise<void>;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev?: any) => void) | null;
  onmessage: ((ev: { data: any }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev?: any) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}

export interface BridgeAuthClientOptions {
  wsUrl?: string;
  httpUrl?: string;
  extensionId?: string | null;
  sessionStorage?: SessionStorageLike;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  createWebSocket?: (url: string) => WebSocketLike;
  onStatusChange?: (status: BridgeAuthStatus) => void;
  onProtocolMessage?: (message: WebSocketMessage) => void;
  now?: () => number;
  rotationLeadTimeMs?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

export interface MessageSenderLike {
  id?: string;
  tab?: unknown;
  url?: string;
}

export const PRIVILEGED_EXTENSION_ACTIONS = new Set([
  'PAIR_BRIDGE',
  'CLEAR_AUTH',
  'GET_STATUS',
  'GET_AUTH_STATUS',
  'GET_SESSION_STATE',
  'STAGE_TASK',
  'REQUEST_ANALYSIS',
  'SET_VERIFY_BASELINE',
  'TRIGGER_VERIFY',
]);

/**
 * Verifies that a chrome.runtime.onMessage sender is a trusted extension context
 * (popup / extension page) and NOT a content script injected into a webpage tab
 * or an external extension/webpage.
 */
export function isTrustedExtensionSender(
  sender: MessageSenderLike | undefined,
  expectedExtensionId: string | null | undefined
): boolean {
  if (!sender || !expectedExtensionId) {
    return false;
  }
  if (sender.id !== expectedExtensionId) {
    return false;
  }
  // Content scripts always have sender.tab populated; reject them for privileged actions
  if (sender.tab !== undefined && sender.tab !== null) {
    return false;
  }
  if (typeof sender.url === 'string' && sender.url.length > 0) {
    const expectedPrefix = `chrome-extension://${expectedExtensionId}/`;
    if (!sender.url.startsWith(expectedPrefix)) {
      return false;
    }
  }
  return true;
}

function createChromeSessionStorageAdapter(): SessionStorageLike {
  return {
    get: (keys) =>
      new Promise((resolve, reject) => {
        if (!chrome.storage?.session) {
          reject(new Error('chrome.storage.session is unavailable'));
          return;
        }
        chrome.storage.session.get(keys, (items) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(items || {});
        });
      }),
    set: (items) =>
      new Promise((resolve, reject) => {
        if (!chrome.storage?.session) {
          reject(new Error('chrome.storage.session is unavailable'));
          return;
        }
        chrome.storage.session.set(items, () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve();
        });
      }),
    remove: (keys) =>
      new Promise((resolve, reject) => {
        if (!chrome.storage?.session) {
          resolve();
          return;
        }
        chrome.storage.session.remove(keys, () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve();
        });
      }),
    setAccessLevel: chrome.storage?.session?.setAccessLevel
      ? (options) =>
          new Promise((resolve) => {
            try {
              const result: unknown = (chrome.storage.session.setAccessLevel as any)(
                options,
                () => resolve()
              );
              if (result && typeof (result as Promise<void>).then === 'function') {
                (result as Promise<void>).then(() => resolve()).catch(() => resolve());
              }
            } catch {
              resolve();
            }
          })
      : undefined,
  };
}

function isValidStoredSession(value: any): value is StoredAuthSession {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.token === 'string' &&
      value.token.length >= 32 &&
      typeof value.sessionId === 'string' &&
      value.sessionId.length > 0 &&
      typeof value.expiresAt === 'number' &&
      typeof value.absoluteExpiresAt === 'number'
  );
}

/**
 * Manages Chrome extension authentication, chrome.storage.session isolation,
 * startup hydration, first-frame WebSocket AUTH, serialized silent rotation,
 * and auth-safe reconnection backoff.
 *
 * Security invariants:
 * - Session tokens live ONLY in private memory and chrome.storage.session (TRUSTED_CONTEXTS).
 * - Tokens are NEVER written to chrome.storage.local or localStorage.
 * - Tokens are NEVER returned by getPublicStatus(), logged, or placed in URLs.
 * - Auth rejections (401/403/4401/4403/AUTH_ERROR) clear credentials and halt reconnect loops.
 */
export class BridgeAuthClient {
  private readonly wsUrl: string;
  private readonly httpUrl: string;
  private readonly extensionId: string | null;
  private readonly sessionStorage: SessionStorageLike;
  private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly onStatusChange?: (status: BridgeAuthStatus) => void;
  private readonly onProtocolMessage?: (message: WebSocketMessage) => void;
  private readonly now: () => number;
  private readonly rotationLeadTimeMs: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;

  private session: StoredAuthSession | null = null;
  private state: BridgeConnectionState = 'pairing_required';
  private authError: string | null = null;
  private ws: WebSocketLike | null = null;
  private wsAuthenticated: boolean = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts: number = 0;
  private reconnectSuppressed: boolean = false;
  private rotationInFlight: Promise<boolean> | null = null;
  private disposed: boolean = false;
  private readonly hydrationPromise: Promise<void>;

  constructor(options: BridgeAuthClientOptions = {}) {
    this.wsUrl = options.wsUrl ?? 'ws://localhost:49152/ws';
    this.httpUrl = options.httpUrl ?? 'http://localhost:49152';
    this.extensionId =
      options.extensionId !== undefined
        ? options.extensionId
        : (typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : null);
    this.sessionStorage = options.sessionStorage ?? createChromeSessionStorageAdapter();
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.createWebSocket = options.createWebSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.onStatusChange = options.onStatusChange;
    this.onProtocolMessage = options.onProtocolMessage;
    this.now = options.now ?? (() => Date.now());
    this.rotationLeadTimeMs = options.rotationLeadTimeMs ?? ROTATION_LEAD_TIME_MS;
    this.baseReconnectDelayMs = options.baseReconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 10000;

    this.hydrationPromise = this.hydrateFromSessionStorage();
  }

  public ready(): Promise<void> {
    return this.hydrationPromise;
  }

  public getPublicStatus(): BridgeAuthStatus {
    return {
      state: this.state,
      connected: this.state === 'connected' && this.wsAuthenticated,
      paired: Boolean(this.session && this.now() < this.session.expiresAt),
      authError: this.authError,
      extensionId: this.extensionId,
      expiresAt: this.session ? this.session.expiresAt : null,
    };
  }

  public isConnectedAndAuthenticated(): boolean {
    return Boolean(this.ws && this.ws.readyState === 1 && this.wsAuthenticated && this.state === 'connected');
  }

  public isReconnectSuppressed(): boolean {
    return this.reconnectSuppressed;
  }

  private emitStatus(): void {
    if (this.onStatusChange) {
      this.onStatusChange(this.getPublicStatus());
    }
  }

  private setState(nextState: BridgeConnectionState, authError: string | null = this.authError): void {
    this.state = nextState;
    this.authError = authError;
    this.emitStatus();
  }

  private async hydrateFromSessionStorage(): Promise<void> {
    try {
      if (this.sessionStorage.setAccessLevel) {
        await this.sessionStorage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      }

      const data = await this.sessionStorage.get([AUTH_SESSION_STORAGE_KEY]);
      const stored = data?.[AUTH_SESSION_STORAGE_KEY];

      if (isValidStoredSession(stored)) {
        const currentTime = this.now();
        if (currentTime < stored.expiresAt && currentTime < stored.absoluteExpiresAt) {
          this.session = { ...stored };
          this.reconnectSuppressed = false;
          this.setState('disconnected', null);
          return;
        }
        // Clear stale expired token from chrome.storage.session
        await this.sessionStorage.remove([AUTH_SESSION_STORAGE_KEY]).catch(() => {});
      }

      this.session = null;
      this.reconnectSuppressed = true;
      this.setState('pairing_required', null);
    } catch {
      this.session = null;
      this.reconnectSuppressed = true;
      this.setState('pairing_required', 'Session storage unavailable. Pair again to connect.');
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async clearSessionCredentials(
    nextState: 'pairing_required' | 'auth_error',
    errorMessage: string | null
  ): Promise<void> {
    this.session = null;
    this.wsAuthenticated = false;
    this.reconnectSuppressed = true;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();

    const activeWs = this.ws;
    this.ws = null;
    if (activeWs && (activeWs.readyState === 0 || activeWs.readyState === 1)) {
      try {
        activeWs.close(1000, 'Session cleared');
      } catch {
        // ignore close failure
      }
    }

    try {
      await this.sessionStorage.remove([AUTH_SESSION_STORAGE_KEY]);
    } catch {
      // best-effort storage cleanup
    }

    this.setState(nextState, errorMessage);
  }

  public async clearAuth(): Promise<BridgeAuthStatus> {
    await this.ready();
    await this.clearSessionCredentials('pairing_required', null);
    return this.getPublicStatus();
  }

  /**
   * Pairs the extension using a one-time pairing code via POST /api/auth/pair.
   * Never logs or returns the issued session token.
   */
  public async pair(pairingCode: string): Promise<{
    success: boolean;
    error?: string;
    status: BridgeAuthStatus;
  }> {
    await this.ready();

    const trimmed = typeof pairingCode === 'string' ? pairingCode.trim() : '';
    if (!trimmed) {
      const msg = 'Enter the one-time pairing code from the UI Bridge server.';
      this.setState('auth_error', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    this.setState('connecting', null);

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.httpUrl}/api/auth/pair`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pairingCode: trimmed }),
      });
    } catch {
      const msg = 'Could not reach local UI Bridge server. Start npm run dev:bridge and retry.';
      await this.clearSessionCredentials('pairing_required', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    if (!res.ok) {
      let msg = 'Pairing failed. Restart the UI Bridge server to generate a new pairing code.';
      if (res.status === 401) {
        msg = 'Pairing code is invalid, expired, or already used. Restart UI Bridge server for a new code.';
      } else if (res.status === 403) {
        msg = 'This extension ID is not allowlisted. Add it to ALLOWED_EXTENSION_IDS in bridge-server/.env and restart.';
      } else if (res.status === 429) {
        msg = 'Too many pairing attempts. Wait briefly and try again.';
      }
      await this.clearSessionCredentials('auth_error', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      const msg = 'Unexpected pairing response from UI Bridge server.';
      await this.clearSessionCredentials('auth_error', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    if (!isValidStoredSession(data)) {
      const msg = 'Incomplete authentication session returned by UI Bridge server.';
      await this.clearSessionCredentials('auth_error', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    const newSession: StoredAuthSession = {
      token: data.token,
      sessionId: data.sessionId,
      expiresAt: data.expiresAt,
      absoluteExpiresAt: data.absoluteExpiresAt,
    };

    try {
      if (this.sessionStorage.setAccessLevel) {
        await this.sessionStorage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      }
      await this.sessionStorage.set({ [AUTH_SESSION_STORAGE_KEY]: newSession });
    } catch {
      const msg = 'Failed to persist session in chrome.storage.session.';
      await this.clearSessionCredentials('auth_error', msg);
      return { success: false, error: msg, status: this.getPublicStatus() };
    }

    this.session = newSession;
    this.reconnectSuppressed = false;
    this.reconnectAttempts = 0;
    this.authError = null;
    this.setState('connecting', null);

    // Open authenticated WebSocket immediately after pairing
    await this.connect();
    return { success: true, status: this.getPublicStatus() };
  }

  /**
   * Connects to the bridge WebSocket server ONLY after startup hydration completes
   * and ONLY when a valid unexpired session token is present.
   * Sends first-frame AUTH on open; never places tokens in URLs.
   */
  public async connect(): Promise<void> {
    await this.ready();

    if (this.disposed || this.reconnectSuppressed) {
      return;
    }

    if (!this.session) {
      this.setState('pairing_required', this.authError);
      return;
    }

    const currentTime = this.now();
    if (currentTime >= this.session.expiresAt || currentTime >= this.session.absoluteExpiresAt) {
      await this.clearSessionCredentials(
        'pairing_required',
        'Session expired. Enter a new pairing code to reconnect.'
      );
      return;
    }

    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
      return;
    }

    this.clearReconnectTimer();
    this.wsAuthenticated = false;
    this.setState('connecting', null);

    let socket: WebSocketLike;
    try {
      socket = this.createWebSocket(this.wsUrl);
    } catch {
      this.setState('disconnected', null);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || !this.session) {
        try {
          socket.close(1000, 'Stale socket');
        } catch {
          // ignore
        }
        return;
      }

      // First WebSocket frame MUST be AUTH (no token in URL)
      socket.send(
        JSON.stringify({
          type: 'AUTH',
          payload: { token: this.session.token },
          timestamp: this.now(),
        })
      );
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) {
        return;
      }

      let message: WebSocketMessage;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }

      if (message.type === 'AUTH_OK') {
        this.wsAuthenticated = true;
        const payload = message.payload as any;
        if (this.session && typeof payload?.expiresAt === 'number') {
          this.session.expiresAt = payload.expiresAt;
        }
        // Identify extension client once authenticated
        socket.send(
          JSON.stringify({
            type: 'CONNECTION_INIT',
            clientType: 'extension',
            payload: { client: 'ui-bridge-extension' },
            timestamp: this.now(),
          })
        );
        return;
      }

      if (message.type === 'AUTH_ERROR') {
        const msg =
          (message.payload as any)?.error === 'Forbidden'
            ? 'Extension origin rejected by UI Bridge server. Verify ALLOWED_EXTENSION_IDS.'
            : 'Authentication failed or session expired. Pair again to reconnect.';
        void this.clearSessionCredentials('auth_error', msg);
        return;
      }

      if (message.type === 'CONNECTION_ACK') {
        if (!this.wsAuthenticated) {
          return;
        }
        this.reconnectAttempts = 0;
        this.setState('connected', null);
        return;
      }

      if (!this.wsAuthenticated) {
        return;
      }

      if (this.onProtocolMessage) {
        this.onProtocolMessage(message);
      }
    };

    socket.onclose = (event) => {
      if (this.ws !== socket) {
        return;
      }

      this.ws = null;
      this.wsAuthenticated = false;
      const closeCode = event?.code ?? 1006;

      if (closeCode === WS_CLOSE_UNAUTHORIZED) {
        void this.clearSessionCredentials(
          'auth_error',
          'Session expired or revoked. Pair again to reconnect.'
        );
        return;
      }

      if (closeCode === WS_CLOSE_FORBIDDEN) {
        void this.clearSessionCredentials(
          'auth_error',
          'Extension origin forbidden by UI Bridge server. Check ALLOWED_EXTENSION_IDS.'
        );
        return;
      }

      if (!this.session || this.reconnectSuppressed || this.disposed) {
        if (this.state !== 'auth_error') {
          this.setState('pairing_required', this.authError);
        }
        return;
      }

      this.setState('disconnected', null);
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      if (this.ws !== socket) {
        return;
      }
      if (socket.readyState === 0 || socket.readyState === 1) {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectSuppressed || !this.session) {
      return;
    }
    if (this.now() >= this.session.expiresAt || this.now() >= this.session.absoluteExpiresAt) {
      void this.clearSessionCredentials(
        'pairing_required',
        'Session expired. Enter a new pairing code to reconnect.'
      );
      return;
    }

    this.clearReconnectTimer();
    const delay = Math.min(
      this.baseReconnectDelayMs * Math.pow(1.5, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  /**
   * Sends a protocol message ONLY if the WebSocket is open AND authenticated.
   */
  public sendProtocolMessage(message: WebSocketMessage): boolean {
    if (!this.ws || this.ws.readyState !== 1 || !this.wsAuthenticated) {
      return false;
    }
    this.ws.send(JSON.stringify(message));
    return true;
  }

  /**
   * Serialized proactive token rotation before expiry.
   */
  public async rotateSessionIfNeeded(): Promise<boolean> {
    await this.ready();

    if (!this.session || this.reconnectSuppressed) {
      return false;
    }

    const currentTime = this.now();
    if (currentTime >= this.session.expiresAt || currentTime >= this.session.absoluteExpiresAt) {
      await this.clearSessionCredentials(
        'pairing_required',
        'Session expired. Enter a new pairing code to reconnect.'
      );
      return false;
    }

    if (this.session.expiresAt - currentTime > this.rotationLeadTimeMs) {
      return true;
    }

    if (this.rotationInFlight) {
      return this.rotationInFlight;
    }

    this.rotationInFlight = (async () => {
      if (!this.session) return false;
      try {
        const res = await this.fetchImpl(`${this.httpUrl}/api/auth/rotate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.session.token}`,
          },
          body: '{}',
        });

        if (res.status === 401 || res.status === 403) {
          const msg =
            res.status === 403
              ? 'Extension origin forbidden by UI Bridge server.'
              : 'Session expired or revoked. Pair again to reconnect.';
          await this.clearSessionCredentials('auth_error', msg);
          return false;
        }

        if (!res.ok) {
          return false;
        }

        const data = await res.json();
        if (!isValidStoredSession(data)) {
          return false;
        }

        const rotatedSession: StoredAuthSession = {
          token: data.token,
          sessionId: data.sessionId,
          expiresAt: data.expiresAt,
          absoluteExpiresAt: data.absoluteExpiresAt,
        };
        await this.sessionStorage.set({ [AUTH_SESSION_STORAGE_KEY]: rotatedSession });
        this.session = rotatedSession;

        // Refresh live WebSocket binding in-band if open
        if (this.ws && this.ws.readyState === 1 && this.wsAuthenticated) {
          this.ws.send(
            JSON.stringify({
              type: 'AUTH',
              payload: { token: rotatedSession.token },
              timestamp: this.now(),
            })
          );
        }
        this.emitStatus();
        return true;
      } catch {
        return false;
      } finally {
        this.rotationInFlight = null;
      }
    })();

    return this.rotationInFlight;
  }

  /**
   * Heartbeat tick: sends HEARTBEAT when authenticated, triggers proactive rotation when due,
   * and NEVER overrides auth failure or reconnect suppression.
   */
  public async tickHeartbeat(): Promise<void> {
    await this.ready();

    if (this.disposed || this.reconnectSuppressed) {
      return;
    }

    if (!this.session) {
      return;
    }

    const currentTime = this.now();
    if (currentTime >= this.session.expiresAt || currentTime >= this.session.absoluteExpiresAt) {
      await this.clearSessionCredentials(
        'pairing_required',
        'Session expired. Enter a new pairing code to reconnect.'
      );
      return;
    }

    if (this.isConnectedAndAuthenticated()) {
      await this.rotateSessionIfNeeded();
      if (this.isConnectedAndAuthenticated()) {
        this.ws!.send(
          JSON.stringify({
            type: 'HEARTBEAT',
            timestamp: this.now(),
            payload: {},
          })
        );
      }
      return;
    }

    // Only attempt reconnect if not already connecting and no backoff timer is pending
    if (!this.ws && !this.reconnectTimer && !this.reconnectSuppressed) {
      await this.connect();
    }
  }

  /**
   * Performs an authenticated JSON POST against the bridge HTTP API.
   * Clears credentials and halts reconnects immediately on HTTP 401 or 403.
   */
  public async authenticatedPost(
    pathname: string,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; status: number; data?: any; error?: string }> {
    await this.ready();

    if (!this.session) {
      return {
        ok: false,
        status: 401,
        error: 'UI Bridge is not paired. Enter the one-time pairing code in the extension popup.',
      };
    }

    const currentTime = this.now();
    if (currentTime >= this.session.expiresAt || currentTime >= this.session.absoluteExpiresAt) {
      await this.clearSessionCredentials(
        'pairing_required',
        'Session expired. Enter a new pairing code to reconnect.'
      );
      return {
        ok: false,
        status: 401,
        error: 'Session expired. Pair again to continue.',
      };
    }

    try {
      const res = await this.fetchImpl(`${this.httpUrl}${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.session.token}`,
        },
        body: JSON.stringify(body),
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401 || res.status === 403) {
        const msg =
          res.status === 403
            ? 'Extension origin forbidden by UI Bridge server. Verify ALLOWED_EXTENSION_IDS.'
            : 'Session expired or revoked. Pair again to reconnect.';
        await this.clearSessionCredentials('auth_error', msg);
        return { ok: false, status: res.status, error: msg };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data,
          error: typeof data?.error === 'string' ? data.error : `Bridge server returned HTTP ${res.status}.`,
        };
      }

      return { ok: true, status: res.status, data };
    } catch {
      return {
        ok: false,
        status: 0,
        error: 'Could not connect to local UI Bridge server.',
      };
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.reconnectSuppressed = true;
    this.clearReconnectTimer();
    const activeWs = this.ws;
    this.ws = null;
    this.wsAuthenticated = false;
    if (activeWs && (activeWs.readyState === 0 || activeWs.readyState === 1)) {
      try {
        activeWs.close(1000, 'Disposed');
      } catch {
        // ignore
      }
    }
  }
}
