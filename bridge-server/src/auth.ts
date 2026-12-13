import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import {
  config,
  formatLoopbackHostForUrl,
  LoopbackHost,
  parseAllowedExtensionIds,
} from './config.js';

export const MCP_AUTH_FILENAME = 'bridge-auth.json';
export const PAIRING_CODE_FILENAME = 'pairing-code.txt';

const WINDOWS_SYSTEM_SID = 'S-1-5-18';
const WINDOWS_SID_REGEX = /^S-1-\d+(?:-\d+)+$/i;

export interface WindowsUserIdentity {
  account: string;
  sid: string;
}

export interface ParsedSddlDacl {
  protectedDacl: boolean;
  aces: Array<{
    type: string;
    flags: string;
    rights: string;
    trustee: string;
  }>;
}

export interface McpAuthFilePayload {
  token: string;
  tokenType: 'mcp-readonly';
  issuedAt: number;
  expiresAt: number;
  host: LoopbackHost;
  port: number;
  pid: number;
}

export interface PairingConsumeSuccess {
  ok: true;
  sessionId: string;
  token: string;
  expiresAt: number;
  absoluteExpiresAt: number;
  boundOrigin: string;
}

export interface AuthFailureResult {
  ok: false;
  reason:
    | 'origin_not_allowed'
    | 'no_active_pairing'
    | 'pairing_expired'
    | 'pairing_locked'
    | 'invalid_pairing_code'
    | 'invalid_token'
    | 'expired_token'
    | 'origin_mismatch'
    | 'grace_token_not_rotatable'
    | 'session_max_lifetime_reached';
}

export type PairingConsumeResult = PairingConsumeSuccess | AuthFailureResult;

export interface VerifiedExtensionToken {
  ok: true;
  scope: 'extension';
  sessionId: string;
  boundOrigin: string;
  expiresAt: number;
  absoluteExpiresAt: number;
  isGraceToken: boolean;
}

export interface VerifiedMcpToken {
  ok: true;
  scope: 'mcp-readonly';
  expiresAt: number;
  isGraceToken: boolean;
}

export interface RotationSuccess {
  ok: true;
  sessionId: string;
  token: string;
  expiresAt: number;
  graceExpiresAt: number;
  absoluteExpiresAt: number;
}

export type RotationResult = RotationSuccess | AuthFailureResult;

export interface BridgeAuthManagerOptions {
  authDir?: string;
  projectRoot?: string;
  allowedExtensionIds?: string[];
  host?: LoopbackHost;
  port?: number;
  pairingTtlMs?: number;
  maxPairingAttempts?: number;
  sessionTtlMs?: number;
  sessionMaxLifetimeMs?: number;
  sessionRotationGraceMs?: number;
  mcpTokenTtlMs?: number;
  mcpRotationGraceMs?: number;
  now?: () => number;
  enableTimers?: boolean;
}

interface PairingRecord {
  secretHash: Buffer;
  issuedAt: number;
  expiresAt: number;
  consumed: boolean;
  failedAttempts: number;
}

interface ExtensionSessionRecord {
  sessionId: string;
  boundOrigin: string;
  activeTokenHash: Buffer;
  activeExpiresAt: number;
  graceTokenHash: Buffer | null;
  graceExpiresAt: number;
  absoluteExpiresAt: number;
  revoked: boolean;
}

interface McpTokenRecord {
  activeHash: Buffer;
  activeExpiresAt: number;
  graceHash: Buffer | null;
  graceExpiresAt: number;
}

let cachedWindowsUserIdentity: WindowsUserIdentity | null = null;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function timingSafeHashEqual(candidateHash: Buffer, expectedHash: Buffer): boolean {
  if (candidateHash.length !== expectedHash.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateHash, expectedHash);
}

function normalizePathForComparison(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(candidatePath: string, rootPath: string): boolean {
  const normalizedCandidate = normalizePathForComparison(candidatePath);
  const normalizedRoot = normalizePathForComparison(rootPath);
  if (normalizedCandidate === normalizedRoot) {
    return true;
  }
  const rel = path.relative(normalizedRoot, normalizedCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Validates that an auth directory path is local, absolute, outside the repository root,
 * and free of symlinks or NTFS junctions along all existing path segments.
 */
export function validateAuthDirPath(
  rawAuthDir: string,
  options: { projectRoot?: string } = {}
): string {
  const trimmed = rawAuthDir?.trim();
  if (!trimmed) {
    throw new Error('Auth directory path must be a non-empty absolute path.');
  }

  // Reject UNC paths and Windows extended device paths
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error(`Unsafe auth directory "${trimmed}": UNC and network paths are forbidden.`);
  }

  if (!path.isAbsolute(trimmed)) {
    throw new Error(`Unsafe auth directory "${trimmed}": path must be absolute.`);
  }

  const resolved = path.resolve(trimmed);

  const projectRoot = options.projectRoot ?? config.projectRoot;
  if (projectRoot && isPathInside(resolved, projectRoot)) {
    throw new Error(
      `Unsafe auth directory "${resolved}": credential files must not be stored inside the repository root.`
    );
  }

  // Walk existing segments from root down to detect any symlink or NTFS junction
  const parsed = path.parse(resolved);
  const relativeRemainder = resolved.slice(parsed.root.length);
  const segments = relativeRemainder.split(path.sep).filter(Boolean);

  let current = parsed.root;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) {
      break;
    }

    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Unsafe auth directory path "${resolved}": symlink or junction detected at "${current}".`
      );
    }

    const real = fs.realpathSync(current);
    if (normalizePathForComparison(real) !== normalizePathForComparison(current)) {
      throw new Error(
        `Unsafe auth directory path "${resolved}": realpath mismatch detected at "${current}".`
      );
    }
  }

  return resolved;
}

/**
 * Resolves the current Windows user SID via `whoami.exe` without a shell.
 */
export function getCurrentWindowsUserSid(): WindowsUserIdentity {
  if (cachedWindowsUserIdentity) {
    return cachedWindowsUserIdentity;
  }

  const output = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();

  const match = output.match(/^"([^"]+)","([^"]+)"$/);
  if (!match) {
    throw new Error('Failed to resolve current Windows user SID via whoami.exe.');
  }

  const account = match[1].trim();
  const sid = match[2].trim();
  if (!WINDOWS_SID_REGEX.test(sid)) {
    throw new Error(`Invalid Windows SID resolved from whoami.exe: "${sid}".`);
  }

  cachedWindowsUserIdentity = { account, sid };
  return cachedWindowsUserIdentity;
}

/**
 * Parses a Windows SDDL DACL string (e.g. `D:P(A;OICI;FA;;;S-1-5-21-...)(A;OICI;FA;;;SY)`).
 */
export function parseSddlDacl(sddlLine: string): ParsedSddlDacl {
  const trimmed = sddlLine.trim();
  const daclIndex = trimmed.indexOf('D:');
  if (daclIndex === -1) {
    throw new Error('Windows SDDL verification failed: missing DACL section.');
  }

  let daclSection = trimmed.slice(daclIndex + 2);
  const saclIndex = daclSection.indexOf('S:');
  if (saclIndex !== -1) {
    daclSection = daclSection.slice(0, saclIndex);
  }

  const firstAceIndex = daclSection.indexOf('(');
  const daclFlags = firstAceIndex === -1 ? daclSection : daclSection.slice(0, firstAceIndex);
  const protectedDacl = daclFlags.includes('P');

  const aces: ParsedSddlDacl['aces'] = [];
  const aceRegex = /\(([^()]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = aceRegex.exec(daclSection)) !== null) {
    const fields = match[1].split(';');
    if (fields.length !== 6) {
      throw new Error(`Windows SDDL verification failed: malformed ACE "${match[1]}".`);
    }
    aces.push({
      type: fields[0].trim(),
      flags: fields[1].trim(),
      rights: fields[2].trim(),
      trustee: fields[5].trim(),
    });
  }

  return { protectedDacl, aces };
}

function readWindowsSddlForPath(targetPath: string, scratchDir: string): string {
  const sddlTmp = path.join(
    scratchDir,
    `.sddl-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`
  );
  try {
    execFileSync('icacls.exe', [targetPath, '/save', sddlTmp, '/L', '/Q'], {
      encoding: 'utf8',
      windowsHide: true,
    });

    const rawBytes = fs.readFileSync(sddlTmp);
    // icacls /save writes UTF-16LE (with or without BOM)
    const content =
      rawBytes.length >= 2 && rawBytes[0] === 0xff && rawBytes[1] === 0xfe
        ? rawBytes.slice(2).toString('utf16le')
        : rawBytes.toString('utf16le');

    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const sddlLine = lines.find((line) => line.includes('D:'));
    if (!sddlLine) {
      throw new Error(`Windows ACL verification failed: icacls /save returned no DACL for "${targetPath}".`);
    }
    return sddlLine;
  } finally {
    unlinkIfExists(sddlTmp);
  }
}

function assertWindowsSddlUserOnly(sddlLine: string, userSid: string, targetPath: string): void {
  const parsed = parseSddlDacl(sddlLine);
  if (!parsed.protectedDacl) {
    throw new Error(
      `Windows ACL verification failed for "${targetPath}": DACL inheritance is not protected.`
    );
  }

  const normalizedUserSid = userSid.toUpperCase();
  const allowedTrustees = new Set([normalizedUserSid, 'SY', WINDOWS_SYSTEM_SID]);
  let hasUserAllowAce = false;

  for (const ace of parsed.aces) {
    const trusteeUpper = ace.trustee.toUpperCase();
    if (!allowedTrustees.has(trusteeUpper)) {
      throw new Error(
        `Windows ACL verification failed for "${targetPath}": unexpected trustee "${ace.trustee}" in DACL.`
      );
    }
    if (ace.type === 'A' && trusteeUpper === normalizedUserSid) {
      hasUserAllowAce = true;
    }
  }

  if (!hasUserAllowAce) {
    throw new Error(
      `Windows ACL verification failed for "${targetPath}": current user SID has no Allow ACE.`
    );
  }
}

function getUnexpectedWindowsTrustees(sddlLine: string, userSid: string): string[] {
  const parsed = parseSddlDacl(sddlLine);
  const normalizedUserSid = userSid.toUpperCase();
  const allowedTrustees = new Set([normalizedUserSid, 'SY', WINDOWS_SYSTEM_SID]);
  const unexpected = new Set<string>();

  for (const ace of parsed.aces) {
    const trusteeUpper = ace.trustee.toUpperCase();
    if (!allowedTrustees.has(trusteeUpper)) {
      unexpected.add(ace.trustee);
    }
  }

  return Array.from(unexpected);
}

function sddlTrusteeToIcaclsPrincipal(trustee: string): string {
  const upper = trustee.toUpperCase();
  if (WINDOWS_SID_REGEX.test(upper)) {
    return `*${upper}`;
  }
  const wellKnownMap: Record<string, string> = {
    WD: '*S-1-1-0', // Everyone
    AU: '*S-1-5-11', // Authenticated Users
    BU: '*S-1-5-32-545', // Builtin Users
    BA: '*S-1-5-32-544', // Builtin Administrators
    BG: '*S-1-5-32-546', // Guests
    AN: '*S-1-5-7', // Anonymous Logon
    IU: '*S-1-5-4', // Interactive
    NU: '*S-1-5-2', // Network
    SY: '*S-1-5-18', // SYSTEM
    LS: '*S-1-5-19', // Local Service
    NS: '*S-1-5-20', // Network Service
    CO: '*S-1-3-0', // Creator Owner
    CG: '*S-1-3-1', // Creator Group
    OW: '*S-1-3-4', // Owner Rights
  };
  return wellKnownMap[upper] || trustee;
}

/**
 * Applies strict SID-based user-only NTFS ACLs on Windows and verifies the resulting SDDL.
 * Fails closed if hardening or verification fails.
 */
export function hardenAndVerifyWindowsAcl(
  targetPath: string,
  isDirectory: boolean,
  scratchDir: string
): void {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to harden symlink or junction "${targetPath}".`);
  }
  if (!isDirectory && stat.nlink > 1) {
    throw new Error(`Refusing to harden hardlinked credential file "${targetPath}" (nlink=${stat.nlink}).`);
  }

  const { sid } = getCurrentWindowsUserSid();
  const userGrant = isDirectory ? `*${sid}:(OI)(CI)(F)` : `*${sid}:(F)`;
  const systemGrant = isDirectory ? `*${WINDOWS_SYSTEM_SID}:(OI)(CI)(F)` : `*${WINDOWS_SYSTEM_SID}:(F)`;

  // Step 1: Disable inheritance (removing inherited ACEs) and grant current user + SYSTEM by SID
  execFileSync(
    'icacls.exe',
    [targetPath, '/inheritance:r', '/grant:r', userGrant, systemGrant, '/L', '/Q'],
    { encoding: 'utf8', windowsHide: true }
  );

  // Step 2: Inspect resulting SDDL and explicitly remove any pre-existing explicit ACEs for other trustees
  let sddl = readWindowsSddlForPath(targetPath, scratchDir);
  const unexpected = getUnexpectedWindowsTrustees(sddl, sid);
  if (unexpected.length > 0) {
    const removeArgs: string[] = [targetPath];
    for (const trustee of unexpected) {
      removeArgs.push('/remove', sddlTrusteeToIcaclsPrincipal(trustee));
    }
    removeArgs.push('/L', '/Q');
    execFileSync('icacls.exe', removeArgs, { encoding: 'utf8', windowsHide: true });
    sddl = readWindowsSddlForPath(targetPath, scratchDir);
  }

  // Step 3: Strict fail-closed verification
  assertWindowsSddlUserOnly(sddl, sid, targetPath);
}

/**
 * Applies and verifies strict owner-only POSIX permissions (0700 dir / 0600 file).
 */
export function hardenAndVerifyPosixMode(targetPath: string, isDirectory: boolean): void {
  const statBefore = fs.lstatSync(targetPath);
  if (statBefore.isSymbolicLink()) {
    throw new Error(`Refusing to harden symlink "${targetPath}".`);
  }
  if (!isDirectory && statBefore.nlink > 1) {
    throw new Error(`Refusing to harden hardlinked file "${targetPath}".`);
  }

  const expectedMode = isDirectory ? 0o700 : 0o600;
  fs.chmodSync(targetPath, expectedMode);

  const statAfter = fs.lstatSync(targetPath);
  if ((statAfter.mode & 0o077) !== 0) {
    throw new Error(
      `POSIX permission verification failed for "${targetPath}": mode ${(statAfter.mode & 0o777).toString(8)} exposes group/other access.`
    );
  }
  if (typeof process.getuid === 'function' && statAfter.uid !== process.getuid()) {
    throw new Error(`POSIX ownership verification failed for "${targetPath}": unexpected owner uid.`);
  }
}

/**
 * Ensures the credential directory exists, is free of symlinks/junctions, and has verified user-only ACLs.
 */
export function ensureSecureAuthDir(
  rawAuthDir: string,
  options: { projectRoot?: string } = {}
): string {
  const authDir = validateAuthDirPath(rawAuthDir, options);

  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  }

  // Re-validate after creation to guard against race/symlink swaps
  validateAuthDirPath(authDir, options);
  const dirStat = fs.lstatSync(authDir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error(`Auth directory "${authDir}" is not a regular directory.`);
  }

  if (process.platform === 'win32') {
    hardenAndVerifyWindowsAcl(authDir, true, authDir);
  } else {
    hardenAndVerifyPosixMode(authDir, true);
  }

  return authDir;
}

/**
 * Atomically writes a secret file inside a verified user-only auth directory.
 * Fails closed and cleans up on any symlink, hardlink, or ACL verification failure.
 */
export function writeSecureFileAtomic(
  authDir: string,
  fileName: string,
  content: string,
  options: { projectRoot?: string } = {}
): string {
  const verifiedDir = ensureSecureAuthDir(authDir, options);
  const targetPath = path.join(verifiedDir, fileName);

  // Inspect pre-existing target file: reject symlinks/junctions/hardlinks and remove pre-existing explicit ACEs
  if (fs.existsSync(targetPath)) {
    const existingStat = fs.lstatSync(targetPath);
    if (existingStat.isSymbolicLink() || existingStat.isDirectory()) {
      throw new Error(`Unsafe pre-existing credential target "${targetPath}".`);
    }
    if (existingStat.nlink > 1) {
      throw new Error(`Unsafe hardlinked credential target "${targetPath}" (nlink=${existingStat.nlink}).`);
    }
    fs.unlinkSync(targetPath);
  }

  const tmpPath = path.join(
    verifiedDir,
    `.${fileName}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  );

  let fd: number | null = null;
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600
    );
    fs.writeFileSync(fd, content, { encoding: 'utf8' });
    fs.closeSync(fd);
    fd = null;

    if (process.platform === 'win32') {
      hardenAndVerifyWindowsAcl(tmpPath, false, verifiedDir);
    } else {
      hardenAndVerifyPosixMode(tmpPath, false);
    }

    fs.renameSync(tmpPath, targetPath);

    // Final post-rename verification (fail closed if anything altered)
    const finalStat = fs.lstatSync(targetPath);
    if (finalStat.isSymbolicLink() || finalStat.nlink > 1) {
      throw new Error(`Post-rename verification failed for "${targetPath}".`);
    }
    if (process.platform === 'win32') {
      hardenAndVerifyWindowsAcl(targetPath, false, verifiedDir);
    } else {
      hardenAndVerifyPosixMode(targetPath, false);
    }

    return targetPath;
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    unlinkIfExists(tmpPath);
    unlinkIfExists(targetPath);
    throw error;
  }
}

export function unlinkIfExists(targetPath: string): void {
  try {
    if (fs.existsSync(targetPath)) {
      const stat = fs.lstatSync(targetPath);
      if (!stat.isDirectory()) {
        fs.unlinkSync(targetPath);
      }
    }
  } catch {
    // best-effort cleanup
  }
}

/**
 * Reads the standalone MCP auth file safely without following symlinks.
 */
export function readMcpAuthFile(
  authDir: string = config.authDir,
  options: { projectRoot?: string } = {}
): { payload: McpAuthFilePayload; mtimeMs: number } | null {
  try {
    const verifiedDir = validateAuthDirPath(authDir, options);
    const filePath = path.join(verifiedDir, MCP_AUTH_FILENAME);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || stat.isDirectory() || stat.nlink > 1) {
      return null;
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<McpAuthFilePayload>;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      parsed.token.length < 32 ||
      parsed.tokenType !== 'mcp-readonly' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }

    return {
      payload: parsed as McpAuthFilePayload,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

/**
 * Validates HTTP/WS `Host` header against exact bound loopback host + port and `localhost:<port>`.
 * Prevents DNS rebinding attacks while preserving IPv4 (`127.0.0.1` and `localhost`) and IPv6 (`[::1]`).
 */
export function isAllowedLoopbackHostHeader(
  hostHeader: string | undefined,
  boundHost: LoopbackHost,
  boundPort: number
): boolean {
  if (!hostHeader || typeof hostHeader !== 'string') {
    return false;
  }

  const normalized = hostHeader.trim().toLowerCase();
  const allowedBound = `${formatLoopbackHostForUrl(boundHost).toLowerCase()}:${boundPort}`;
  const allowedLocalhost = `localhost:${boundPort}`;

  return normalized === allowedBound || normalized === allowedLocalhost;
}

/**
 * Validates that an `Origin` header matches an explicitly allowlisted Chrome extension ID.
 * Fails closed when the allowlist is empty.
 */
export function isAllowedExtensionOrigin(
  originHeader: string | undefined,
  allowedExtensionIds: readonly string[]
): boolean {
  if (!originHeader || allowedExtensionIds.length === 0) {
    return false;
  }

  const trimmed = originHeader.trim();
  const prefix = 'chrome-extension://';
  if (!trimmed.startsWith(prefix)) {
    return false;
  }

  const id = trimmed.slice(prefix.length);
  return allowedExtensionIds.includes(id);
}

/**
 * Bounded in-memory sliding-window rate limiter with no external dependencies.
 */
export class SlidingWindowRateLimiter {
  private hits: Map<string, number[]> = new Map();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: {
    maxRequests: number;
    windowMs: number;
    maxKeys?: number;
    now?: () => number;
  }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 500;
    this.now = options.now ?? (() => Date.now());
  }

  public check(key: string): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const currentTime = this.now();
    const cutoff = currentTime - this.windowMs;

    let timestamps = this.hits.get(key) || [];
    timestamps = timestamps.filter((t) => t > cutoff);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(1000, oldest + this.windowMs - currentTime);
      this.hits.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    timestamps.push(currentTime);
    this.hits.set(key, timestamps);

    if (this.hits.size > this.maxKeys) {
      this.prune(cutoff);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  private prune(cutoff: number): void {
    for (const [key, timestamps] of this.hits.entries()) {
      const active = timestamps.filter((t) => t > cutoff);
      if (active.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, active);
      }
    }
  }

  public reset(): void {
    this.hits.clear();
  }
}

/**
 * Central SR-2 authentication manager for UI Bridge Server.
 *
 * Maintains three strictly separated credentials:
 * 1. Single-use pairing secret (`pairing-code.txt`, 5m TTL, max 5 failed attempts)
 * 2. Origin-bound extension session tokens (RAM-only, 2h TTL, 12h max lifetime, serialized rotation + 30s grace)
 * 3. Read-only MCP runtime token (`bridge-auth.json`, 4h TTL, auto-rotation + 60s grace)
 */
export class BridgeAuthManager {
  private readonly authDir: string;
  private readonly projectRoot: string;
  private readonly allowedExtensionIds: string[];
  private readonly host: LoopbackHost;
  private readonly port: number;
  private readonly pairingTtlMs: number;
  private readonly maxPairingAttempts: number;
  private readonly sessionTtlMs: number;
  private readonly sessionMaxLifetimeMs: number;
  private readonly sessionRotationGraceMs: number;
  private readonly mcpTokenTtlMs: number;
  private readonly mcpRotationGraceMs: number;
  private readonly now: () => number;
  private readonly enableTimers: boolean;

  private activePairing: PairingRecord | null = null;
  private pairingExpiryTimer: NodeJS.Timeout | null = null;
  private sessions: Map<string, ExtensionSessionRecord> = new Map();
  private mcpToken: McpTokenRecord | null = null;
  private mcpRotationTimer: NodeJS.Timeout | null = null;
  private initialized: boolean = false;
  private disposed: boolean = false;

  constructor(options: BridgeAuthManagerOptions = {}) {
    this.projectRoot = options.projectRoot ?? config.projectRoot;
    this.authDir = validateAuthDirPath(options.authDir ?? config.authDir, {
      projectRoot: this.projectRoot,
    });
    this.allowedExtensionIds = options.allowedExtensionIds
      ? parseAllowedExtensionIds(options.allowedExtensionIds.join(','))
      : [...config.allowedExtensionIds];
    this.host = options.host ?? config.httpHost;
    this.port = options.port ?? config.httpPort;
    this.pairingTtlMs = options.pairingTtlMs ?? config.pairingTtlMs;
    this.maxPairingAttempts = options.maxPairingAttempts ?? config.maxPairingAttempts;
    this.sessionTtlMs = options.sessionTtlMs ?? config.sessionTtlMs;
    this.sessionMaxLifetimeMs = options.sessionMaxLifetimeMs ?? config.sessionMaxLifetimeMs;
    this.sessionRotationGraceMs = options.sessionRotationGraceMs ?? config.sessionRotationGraceMs;
    this.mcpTokenTtlMs = options.mcpTokenTtlMs ?? config.mcpTokenTtlMs;
    this.mcpRotationGraceMs = options.mcpRotationGraceMs ?? config.mcpRotationGraceMs;
    this.now = options.now ?? (() => Date.now());
    this.enableTimers = options.enableTimers ?? true;
  }

  public getAuthDir(): string {
    return this.authDir;
  }

  public getPairingFilePath(): string {
    return path.join(this.authDir, PAIRING_CODE_FILENAME);
  }

  public getMcpAuthFilePath(): string {
    return path.join(this.authDir, MCP_AUTH_FILENAME);
  }

  public getAllowedExtensionIds(): readonly string[] {
    return this.allowedExtensionIds;
  }

  public isAllowedOrigin(originHeader: string | undefined): boolean {
    return isAllowedExtensionOrigin(originHeader, this.allowedExtensionIds);
  }

  public isAllowedHost(hostHeader: string | undefined, boundPort: number = this.port): boolean {
    return isAllowedLoopbackHostHeader(hostHeader, this.host, boundPort);
  }

  /**
   * Initializes secure auth directory, read-only MCP runtime token, and initial one-time pairing secret.
   * Fails closed if directory or file ACL verification fails.
   */
  public initialize(boundPort?: number): {
    pairingFilePath: string;
    mcpAuthFilePath: string;
    pairingExpiresAt: number;
    mcpExpiresAt: number;
  } {
    if (this.disposed) {
      throw new Error('Cannot initialize a disposed BridgeAuthManager.');
    }

    const effectivePort = boundPort ?? this.port;
    ensureSecureAuthDir(this.authDir, { projectRoot: this.projectRoot });

    const mcpExpiresAt = this.issueMcpToken(effectivePort);
    const pairingExpiresAt = this.issuePairingCode();
    this.initialized = true;

    return {
      pairingFilePath: this.getPairingFilePath(),
      mcpAuthFilePath: this.getMcpAuthFilePath(),
      pairingExpiresAt,
      mcpExpiresAt,
    };
  }

  public isInitialized(): boolean {
    return this.initialized && !this.disposed;
  }

  public hasActivePairing(): boolean {
    if (!this.activePairing) {
      return false;
    }
    if (this.activePairing.consumed || this.now() >= this.activePairing.expiresAt) {
      this.clearPairingState();
      return false;
    }
    return true;
  }

  private issuePairingCode(): number {
    this.clearPairingState();

    const currentTime = this.now();
    const expiresAt = currentTime + this.pairingTtlMs;
    const rawCode = crypto.randomBytes(24).toString('base64url');

    writeSecureFileAtomic(this.authDir, PAIRING_CODE_FILENAME, `${rawCode}\n`, {
      projectRoot: this.projectRoot,
    });

    this.activePairing = {
      secretHash: sha256Buffer(rawCode),
      issuedAt: currentTime,
      expiresAt,
      consumed: false,
      failedAttempts: 0,
    };

    if (this.enableTimers) {
      this.pairingExpiryTimer = setTimeout(() => {
        this.clearPairingState();
      }, this.pairingTtlMs);
      this.pairingExpiryTimer.unref();
    }

    return expiresAt;
  }

  private clearPairingState(): void {
    if (this.pairingExpiryTimer) {
      clearTimeout(this.pairingExpiryTimer);
      this.pairingExpiryTimer = null;
    }
    this.activePairing = null;
    unlinkIfExists(this.getPairingFilePath());
  }

  /**
   * Synchronously validates and consumes the one-time pairing secret.
   * Zero awaits guarantee atomic single-use behavior even under concurrent requests.
   */
  public consumePairingCode(submittedCode: string, originHeader: string | undefined): PairingConsumeResult {
    if (!this.isAllowedOrigin(originHeader)) {
      return { ok: false, reason: 'origin_not_allowed' };
    }

    const pairing = this.activePairing;
    if (!pairing || pairing.consumed) {
      return { ok: false, reason: 'no_active_pairing' };
    }

    const currentTime = this.now();
    if (currentTime >= pairing.expiresAt) {
      this.clearPairingState();
      return { ok: false, reason: 'pairing_expired' };
    }

    if (pairing.failedAttempts >= this.maxPairingAttempts) {
      this.clearPairingState();
      return { ok: false, reason: 'pairing_locked' };
    }

    const cleanedCode = typeof submittedCode === 'string' ? submittedCode.trim() : '';
    if (!cleanedCode) {
      pairing.failedAttempts += 1;
      if (pairing.failedAttempts >= this.maxPairingAttempts) {
        this.clearPairingState();
        return { ok: false, reason: 'pairing_locked' };
      }
      return { ok: false, reason: 'invalid_pairing_code' };
    }

    const candidateHash = sha256Buffer(cleanedCode);
    if (!timingSafeHashEqual(candidateHash, pairing.secretHash)) {
      pairing.failedAttempts += 1;
      if (pairing.failedAttempts >= this.maxPairingAttempts) {
        this.clearPairingState();
        return { ok: false, reason: 'pairing_locked' };
      }
      return { ok: false, reason: 'invalid_pairing_code' };
    }

    // Atomic single-use consumption BEFORE any I/O or response
    pairing.consumed = true;
    this.clearPairingState();

    const boundOrigin = originHeader!.trim();
    const sessionId = `ext_sess_${crypto.randomBytes(12).toString('hex')}`;
    const token = crypto.randomBytes(32).toString('base64url');
    const absoluteExpiresAt = currentTime + this.sessionMaxLifetimeMs;
    const activeExpiresAt = Math.min(currentTime + this.sessionTtlMs, absoluteExpiresAt);

    this.sessions.set(sessionId, {
      sessionId,
      boundOrigin,
      activeTokenHash: sha256Buffer(token),
      activeExpiresAt,
      graceTokenHash: null,
      graceExpiresAt: 0,
      absoluteExpiresAt,
      revoked: false,
    });

    return {
      ok: true,
      sessionId,
      token,
      expiresAt: activeExpiresAt,
      absoluteExpiresAt,
      boundOrigin,
    };
  }

  /**
   * Verifies an extension session token and enforces expiry, revocation, and origin binding.
   */
  public verifyExtensionToken(
    token: string,
    originHeader: string | undefined
  ): VerifiedExtensionToken | AuthFailureResult {
    if (!token || typeof token !== 'string') {
      return { ok: false, reason: 'invalid_token' };
    }

    const candidateHash = sha256Buffer(token);
    const currentTime = this.now();

    let matchedSession: ExtensionSessionRecord | null = null;
    let matchedKind: 'active' | 'grace' | null = null;

    for (const session of this.sessions.values()) {
      if (timingSafeHashEqual(candidateHash, session.activeTokenHash)) {
        matchedSession = session;
        matchedKind = 'active';
      } else if (
        session.graceTokenHash &&
        timingSafeHashEqual(candidateHash, session.graceTokenHash)
      ) {
        matchedSession = session;
        matchedKind = 'grace';
      }
    }

    if (!matchedSession || !matchedKind || matchedSession.revoked) {
      return { ok: false, reason: 'invalid_token' };
    }

    if (currentTime >= matchedSession.absoluteExpiresAt) {
      this.revokeSession(matchedSession.sessionId);
      return { ok: false, reason: 'invalid_token' };
    }

    let expiresAt: number;
    let isGraceToken: boolean;
    if (matchedKind === 'active') {
      if (currentTime >= matchedSession.activeExpiresAt) {
        return { ok: false, reason: 'invalid_token' };
      }
      expiresAt = matchedSession.activeExpiresAt;
      isGraceToken = false;
    } else {
      if (currentTime >= matchedSession.graceExpiresAt) {
        matchedSession.graceTokenHash = null;
        matchedSession.graceExpiresAt = 0;
        return { ok: false, reason: 'invalid_token' };
      }
      expiresAt = matchedSession.graceExpiresAt;
      isGraceToken = true;
    }

    // Token is valid, unrevoked, and unexpired — now enforce strict Origin binding
    if (!originHeader || !this.isAllowedOrigin(originHeader)) {
      return { ok: false, reason: 'origin_not_allowed' };
    }

    const normalizedOrigin = originHeader.trim();
    if (matchedSession.boundOrigin !== normalizedOrigin) {
      return { ok: false, reason: 'origin_mismatch' };
    }

    return {
      ok: true,
      scope: 'extension',
      sessionId: matchedSession.sessionId,
      boundOrigin: matchedSession.boundOrigin,
      expiresAt,
      absoluteExpiresAt: matchedSession.absoluteExpiresAt,
      isGraceToken,
    };
  }

  /**
   * Synchronously rotates an active extension session token.
   * Only the current active token may rotate; grace-window predecessors are rejected.
   */
  public rotateExtensionSession(
    token: string,
    originHeader: string | undefined
  ): RotationResult {
    const verification = this.verifyExtensionToken(token, originHeader);
    if (!verification.ok) {
      return verification;
    }

    if (verification.isGraceToken) {
      return { ok: false, reason: 'grace_token_not_rotatable' };
    }

    const session = this.sessions.get(verification.sessionId);
    if (!session || session.revoked) {
      return { ok: false, reason: 'invalid_token' };
    }

    const currentTime = this.now();
    if (currentTime >= session.absoluteExpiresAt) {
      this.revokeSession(session.sessionId);
      return { ok: false, reason: 'session_max_lifetime_reached' };
    }

    const newToken = crypto.randomBytes(32).toString('base64url');
    const previousHash = session.activeTokenHash;
    const previousExpiresAt = session.activeExpiresAt;

    // Grace period NEVER extends past previous token expiry or session absolute cap
    const graceExpiresAt = Math.min(
      currentTime + this.sessionRotationGraceMs,
      previousExpiresAt,
      session.absoluteExpiresAt
    );
    const nextExpiresAt = Math.min(currentTime + this.sessionTtlMs, session.absoluteExpiresAt);

    session.graceTokenHash = previousHash;
    session.graceExpiresAt = graceExpiresAt;
    session.activeTokenHash = sha256Buffer(newToken);
    session.activeExpiresAt = nextExpiresAt;

    return {
      ok: true,
      sessionId: session.sessionId,
      token: newToken,
      expiresAt: nextExpiresAt,
      graceExpiresAt,
      absoluteExpiresAt: session.absoluteExpiresAt,
    };
  }

  /**
   * Checks whether an authenticated WebSocket session is still valid (unrevoked and unexpired).
   */
  public isSessionActive(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.revoked) {
      return false;
    }
    const currentTime = this.now();
    if (currentTime >= session.absoluteExpiresAt || currentTime >= session.activeExpiresAt) {
      return false;
    }
    return true;
  }

  public revokeSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.revoked = true;
    session.graceTokenHash = null;
    session.graceExpiresAt = 0;
    this.sessions.delete(sessionId);
  }

  public revokeAllSessions(): void {
    for (const session of this.sessions.values()) {
      session.revoked = true;
      session.graceTokenHash = null;
      session.graceExpiresAt = 0;
    }
    this.sessions.clear();
  }

  private issueMcpToken(boundPort: number): number {
    const currentTime = this.now();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = currentTime + this.mcpTokenTtlMs;

    const payload: McpAuthFilePayload = {
      token: rawToken,
      tokenType: 'mcp-readonly',
      issuedAt: currentTime,
      expiresAt,
      host: this.host,
      port: boundPort,
      pid: process.pid,
    };

    writeSecureFileAtomic(this.authDir, MCP_AUTH_FILENAME, JSON.stringify(payload, null, 2), {
      projectRoot: this.projectRoot,
    });

    const prev = this.mcpToken;
    const graceHash = prev && currentTime < prev.activeExpiresAt ? prev.activeHash : null;
    const graceExpiresAt =
      prev && graceHash
        ? Math.min(currentTime + this.mcpRotationGraceMs, prev.activeExpiresAt)
        : 0;

    this.mcpToken = {
      activeHash: sha256Buffer(rawToken),
      activeExpiresAt: expiresAt,
      graceHash,
      graceExpiresAt,
    };

    if (this.mcpRotationTimer) {
      clearTimeout(this.mcpRotationTimer);
      this.mcpRotationTimer = null;
    }
    if (this.enableTimers && !this.disposed) {
      // Rotate proactively before expiry (at 75% of TTL, minimum 1s)
      const rotateDelay = Math.max(1000, Math.floor(this.mcpTokenTtlMs * 0.75));
      this.mcpRotationTimer = setTimeout(() => {
        if (!this.disposed) {
          try {
            this.rotateMcpToken(boundPort);
          } catch (err: any) {
            console.error('[Bridge Auth] Failed to rotate MCP token:', err?.message || 'unknown error');
          }
        }
      }, rotateDelay);
      this.mcpRotationTimer.unref();
    }

    return expiresAt;
  }

  public rotateMcpToken(boundPort: number = this.port): number {
    if (this.disposed) {
      throw new Error('Cannot rotate MCP token on disposed BridgeAuthManager.');
    }
    return this.issueMcpToken(boundPort);
  }

  /**
   * Verifies a read-only standalone MCP runtime token.
   */
  public verifyMcpToken(token: string): VerifiedMcpToken | AuthFailureResult {
    if (!token || typeof token !== 'string' || !this.mcpToken) {
      return { ok: false, reason: 'invalid_token' };
    }

    const candidateHash = sha256Buffer(token);
    const currentTime = this.now();

    if (timingSafeHashEqual(candidateHash, this.mcpToken.activeHash)) {
      if (currentTime >= this.mcpToken.activeExpiresAt) {
        return { ok: false, reason: 'expired_token' };
      }
      return {
        ok: true,
        scope: 'mcp-readonly',
        expiresAt: this.mcpToken.activeExpiresAt,
        isGraceToken: false,
      };
    }

    if (
      this.mcpToken.graceHash &&
      timingSafeHashEqual(candidateHash, this.mcpToken.graceHash)
    ) {
      if (currentTime >= this.mcpToken.graceExpiresAt) {
        this.mcpToken.graceHash = null;
        this.mcpToken.graceExpiresAt = 0;
        return { ok: false, reason: 'expired_token' };
      }
      return {
        ok: true,
        scope: 'mcp-readonly',
        expiresAt: this.mcpToken.graceExpiresAt,
        isGraceToken: true,
      };
    }

    return { ok: false, reason: 'invalid_token' };
  }

  /**
   * Stops timers, revokes all credentials in RAM, and removes credential files from disk.
   */
  public dispose(): void {
    this.disposed = true;
    this.initialized = false;
    this.clearPairingState();
    this.revokeAllSessions();

    if (this.mcpRotationTimer) {
      clearTimeout(this.mcpRotationTimer);
      this.mcpRotationTimer = null;
    }
    this.mcpToken = null;
    unlinkIfExists(this.getMcpAuthFilePath());
  }
}
