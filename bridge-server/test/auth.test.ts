import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { parseAllowedExtensionIds } from '../src/config.js';
import {
  BridgeAuthManager,
  isAllowedExtensionOrigin,
  isAllowedLoopbackHostHeader,
  MCP_AUTH_FILENAME,
  PAIRING_CODE_FILENAME,
  parseSddlDacl,
  readMcpAuthFile,
  SlidingWindowRateLimiter,
  validateAuthDirPath,
  writeSecureFileAtomic,
} from '../src/auth.js';

const EXT_A_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EXT_B_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const EXT_A_ORIGIN = `chrome-extension://${EXT_A_ID}`;
const EXT_B_ORIGIN = `chrome-extension://${EXT_B_ID}`;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirRecursive(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

async function runAuthStage1Tests() {
  console.log('🔐 Starting SR-2 Stage 1 Auth & ACL Security Tests...\n');

  // 1. Config: ALLOWED_EXTENSION_IDS parsing
  console.log('1. Testing ALLOWED_EXTENSION_IDS parsing...');
  assert.deepStrictEqual(parseAllowedExtensionIds(undefined), []);
  assert.deepStrictEqual(parseAllowedExtensionIds(''), []);
  assert.deepStrictEqual(parseAllowedExtensionIds('   '), []);
  assert.deepStrictEqual(parseAllowedExtensionIds(EXT_A_ID), [EXT_A_ID]);
  assert.deepStrictEqual(
    parseAllowedExtensionIds(` ${EXT_A_ID} , ${EXT_B_ID} , ${EXT_A_ID} `),
    [EXT_A_ID, EXT_B_ID]
  );

  for (const badId of [
    '*',
    'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
    'shortid',
    'http://localhost:5173',
  ]) {
    assert.throws(
      () => parseAllowedExtensionIds(badId),
      /Invalid Chrome extension ID/,
      `Expected invalid extension ID "${badId}" to throw`
    );
  }
  console.log('   ✅ Extension ID allowlist validation passed.');

  // 2. Host & Origin validators
  console.log('2. Testing Host (DNS rebinding) & Origin allowlist validators...');
  assert.strictEqual(isAllowedLoopbackHostHeader('127.0.0.1:49152', '127.0.0.1', 49152), true);
  assert.strictEqual(isAllowedLoopbackHostHeader('localhost:49152', '127.0.0.1', 49152), true);
  assert.strictEqual(isAllowedLoopbackHostHeader('LOCALHOST:49152', '127.0.0.1', 49152), true);
  assert.strictEqual(isAllowedLoopbackHostHeader('[::1]:49152', '::1', 49152), true);
  assert.strictEqual(isAllowedLoopbackHostHeader('localhost:49152', '::1', 49152), true);

  for (const badHost of [
    undefined,
    '',
    'evil.com:49152',
    '127.0.0.1.evil.com:49152',
    '127.0.0.1:9999',
    '0.0.0.0:49152',
    '127.0.0.1',
    '[::1]:49152',
  ]) {
    assert.strictEqual(
      isAllowedLoopbackHostHeader(badHost, '127.0.0.1', 49152),
      false,
      `Expected Host "${badHost}" to be rejected for 127.0.0.1:49152`
    );
  }

  assert.strictEqual(isAllowedExtensionOrigin(EXT_A_ORIGIN, []), false);
  assert.strictEqual(isAllowedExtensionOrigin(EXT_A_ORIGIN, [EXT_A_ID]), true);
  assert.strictEqual(isAllowedExtensionOrigin(EXT_B_ORIGIN, [EXT_A_ID]), false);
  assert.strictEqual(isAllowedExtensionOrigin('http://localhost:5173', [EXT_A_ID]), false);
  assert.strictEqual(isAllowedExtensionOrigin('http://127.0.0.1:5173', [EXT_A_ID]), false);
  assert.strictEqual(isAllowedExtensionOrigin('https://evil.example', [EXT_A_ID]), false);
  assert.strictEqual(isAllowedExtensionOrigin('null', [EXT_A_ID]), false);
  assert.strictEqual(isAllowedExtensionOrigin(undefined, [EXT_A_ID]), false);
  console.log('   ✅ Host and Origin validation passed.');

  // 3. Auth directory validation & Windows ACL security
  console.log('3. Testing auth directory path safety, symlink/junction guards, and ACL verification...');
  const fakeRepoRoot = makeTempDir('ui-bridge-fake-repo-');
  const tempRoot = makeTempDir('ui-bridge-auth-tests-');

  try {
    // Reject relative, UNC, and inside-repo paths
    assert.throws(() => validateAuthDirPath('relative/auth', { projectRoot: fakeRepoRoot }), /absolute/);
    assert.throws(() => validateAuthDirPath('\\\\server\\share\\ui-bridge', { projectRoot: fakeRepoRoot }), /UNC/);
    assert.throws(
      () => validateAuthDirPath(path.join(fakeRepoRoot, 'auth'), { projectRoot: fakeRepoRoot }),
      /repository root/
    );

    // Reject junction / symlink auth directory
    const realTargetDir = path.join(tempRoot, 'real-target');
    fs.mkdirSync(realTargetDir, { recursive: true });
    const linkDir = path.join(tempRoot, 'link-auth');
    fs.symlinkSync(realTargetDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => validateAuthDirPath(linkDir, { projectRoot: fakeRepoRoot }),
      /symlink|junction|realpath/i
    );

    // Custom auth directory outside repo succeeds & passes ACL hardening
    const customAuthDir = path.join(tempRoot, 'custom-auth');
    const writtenPath = writeSecureFileAtomic(customAuthDir, 'test-secret.txt', 'secret-payload', {
      projectRoot: fakeRepoRoot,
    });
    assert.strictEqual(fs.readFileSync(writtenPath, 'utf8'), 'secret-payload');

    if (process.platform === 'win32') {
      // Pre-existing file with explicit permissive Everyone ACE must be stripped & verified user-only
      execFileSync('icacls.exe', [writtenPath, '/grant', '*S-1-1-0:(R)', '/Q'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      writeSecureFileAtomic(customAuthDir, 'test-secret.txt', 'rehardened-payload', {
        projectRoot: fakeRepoRoot,
      });
      assert.strictEqual(fs.readFileSync(writtenPath, 'utf8'), 'rehardened-payload');

      // Verify SDDL parser catches Everyone (WD) if present
      const badSddl = parseSddlDacl('D:P(A;;FA;;;S-1-5-21-1-2-3)(A;;FR;;;WD)');
      assert.strictEqual(badSddl.protectedDacl, true);
      assert.ok(badSddl.aces.some((a) => a.trustee === 'WD'));
    }

    // Hardlinked target file must fail closed
    const hardlinkOriginal = path.join(tempRoot, 'hardlink-orig.txt');
    const hardlinkTarget = path.join(customAuthDir, 'hardlinked-secret.txt');
    fs.writeFileSync(hardlinkOriginal, 'outside');
    fs.linkSync(hardlinkOriginal, hardlinkTarget);
    assert.throws(
      () =>
        writeSecureFileAtomic(customAuthDir, 'hardlinked-secret.txt', 'new-secret', {
          projectRoot: fakeRepoRoot,
        }),
      /hardlink/i
    );
    fs.unlinkSync(hardlinkTarget);
    console.log('   ✅ Auth directory, ACL hardening, symlink/junction, and hardlink guards passed.');

    // 4. Pairing security: fail-closed empty allowlist, atomic single-use, concurrent race, expiry, lockout
    console.log('4. Testing pairing secret lifecycle, atomic consumption, expiry, and lockout...');
    const noAllowlistDir = path.join(tempRoot, 'auth-no-allowlist');
    const noAllowlistMgr = new BridgeAuthManager({
      authDir: noAllowlistDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [],
      enableTimers: false,
    });
    try {
      noAllowlistMgr.initialize(49152);
      const rawCode = fs.readFileSync(noAllowlistMgr.getPairingFilePath(), 'utf8').trim();
      const res = noAllowlistMgr.consumePairingCode(rawCode, EXT_A_ORIGIN);
      assert.strictEqual(res.ok, false);
      if (!res.ok) assert.strictEqual(res.reason, 'origin_not_allowed');
      // Pairing file remains untouched on disallowed origin
      assert.strictEqual(fs.existsSync(noAllowlistMgr.getPairingFilePath()), true);
    } finally {
      noAllowlistMgr.dispose();
    }

    // Concurrent pairing attempts with same code: exactly 1 succeeds, file deleted immediately
    const pairDir = path.join(tempRoot, 'auth-pairing');
    let clock = 1_700_000_000_000;
    const pairMgr = new BridgeAuthManager({
      authDir: pairDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID, EXT_B_ID],
      pairingTtlMs: 5 * 60 * 1000,
      maxPairingAttempts: 5,
      sessionTtlMs: 2 * 60 * 60 * 1000,
      sessionMaxLifetimeMs: 12 * 60 * 60 * 1000,
      sessionRotationGraceMs: 30 * 1000,
      mcpTokenTtlMs: 4 * 60 * 60 * 1000,
      mcpRotationGraceMs: 60 * 1000,
      now: () => clock,
      enableTimers: false,
    });
    try {
      pairMgr.initialize(49152);
      const pairingFile = pairMgr.getPairingFilePath();
      assert.strictEqual(fs.existsSync(pairingFile), true);
      const pairingCode = fs.readFileSync(pairingFile, 'utf8').trim();
      assert.ok(pairingCode.length >= 32, 'Pairing code must have high entropy');

      // Concurrent Promise.all consumption test
      const concurrentResults = await Promise.all([
        Promise.resolve().then(() => pairMgr.consumePairingCode(pairingCode, EXT_A_ORIGIN)),
        Promise.resolve().then(() => pairMgr.consumePairingCode(pairingCode, EXT_A_ORIGIN)),
        Promise.resolve().then(() => pairMgr.consumePairingCode(pairingCode, EXT_B_ORIGIN)),
      ]);
      const successes = concurrentResults.filter((r) => r.ok);
      const failures = concurrentResults.filter((r) => !r.ok);
      assert.strictEqual(successes.length, 1, 'Exactly one concurrent pairing request may succeed');
      assert.strictEqual(failures.length, 2, 'All replay/concurrent pairing attempts must fail');
      assert.strictEqual(
        fs.existsSync(pairingFile),
        false,
        'pairing-code.txt must be deleted immediately after single-use consumption'
      );

      // Replay attempt after pairing fails
      const replayRes = pairMgr.consumePairingCode(pairingCode, EXT_A_ORIGIN);
      assert.strictEqual(replayRes.ok, false);

      // 5. Extension session token origin-binding, serialized rotation, grace cap, expiry
      console.log('5. Testing extension session tokens, origin binding, serialized rotation, and grace cap...');
      const firstPair = successes[0];
      assert.ok(firstPair.ok);
      const t1 = firstPair.token;
      const sessionId = firstPair.sessionId;

      const validVerify = pairMgr.verifyExtensionToken(t1, EXT_A_ORIGIN);
      assert.strictEqual(validVerify.ok, true);
      if (validVerify.ok) {
        assert.strictEqual(validVerify.scope, 'extension');
        assert.strictEqual(validVerify.isGraceToken, false);
        assert.strictEqual(validVerify.sessionId, sessionId);
      }

      // Cross-extension replay (token bound to EXT_A used with allowlisted EXT_B) must fail!
      const crossExtVerify = pairMgr.verifyExtensionToken(t1, EXT_B_ORIGIN);
      assert.strictEqual(crossExtVerify.ok, false);
      if (!crossExtVerify.ok) assert.strictEqual(crossExtVerify.reason, 'origin_mismatch');

      // Concurrent rotation race: only 1 succeeds, second with T1 sees grace_token_not_rotatable
      const rotResults = await Promise.all([
        Promise.resolve().then(() => pairMgr.rotateExtensionSession(t1, EXT_A_ORIGIN)),
        Promise.resolve().then(() => pairMgr.rotateExtensionSession(t1, EXT_A_ORIGIN)),
      ]);
      const rotSuccesses = rotResults.filter((r) => r.ok);
      const rotFailures = rotResults.filter((r) => !r.ok);
      assert.strictEqual(rotSuccesses.length, 1, 'Exactly one concurrent rotation may succeed');
      assert.strictEqual(rotFailures.length, 1);
      if (!rotFailures[0].ok) {
        assert.strictEqual(rotFailures[0].reason, 'grace_token_not_rotatable');
      }

      const t2 = rotSuccesses[0].ok ? rotSuccesses[0].token : '';
      assert.notStrictEqual(t2, t1);

      // During 30s grace window, both T1 (isGraceToken=true) and T2 (isGraceToken=false) work for normal calls
      clock += 15 * 1000;
      const t1Grace = pairMgr.verifyExtensionToken(t1, EXT_A_ORIGIN);
      assert.strictEqual(t1Grace.ok, true);
      if (t1Grace.ok) assert.strictEqual(t1Grace.isGraceToken, true);
      const t2Active = pairMgr.verifyExtensionToken(t2, EXT_A_ORIGIN);
      assert.strictEqual(t2Active.ok, true);
      if (t2Active.ok) assert.strictEqual(t2Active.isGraceToken, false);

      // After 30s grace window, T1 is rejected
      clock += 16 * 1000;
      const t1ExpiredGrace = pairMgr.verifyExtensionToken(t1, EXT_A_ORIGIN);
      assert.strictEqual(t1ExpiredGrace.ok, false);
      assert.strictEqual(pairMgr.isSessionActive(sessionId), true);

      // Grace cap check: rotating 5s before expiry must cap grace at 5s (NOT 30s!)
      clock = (rotSuccesses[0].ok ? rotSuccesses[0].expiresAt : 0) - 5_000;
      const nearExpiryRot = pairMgr.rotateExtensionSession(t2, EXT_A_ORIGIN);
      assert.strictEqual(nearExpiryRot.ok, true);
      if (nearExpiryRot.ok) {
        assert.strictEqual(
          nearExpiryRot.graceExpiresAt - clock,
          5_000,
          'Grace window must never extend past predecessor token expiry'
        );
      }
      clock += 5_000;
      const t2AfterOriginalExpiry = pairMgr.verifyExtensionToken(t2, EXT_A_ORIGIN);
      assert.strictEqual(t2AfterOriginalExpiry.ok, false);

      // Advance past 12h absolute max lifetime: session becomes inactive & revoked
      const t3 = nearExpiryRot.ok ? nearExpiryRot.token : '';
      clock = firstPair.absoluteExpiresAt + 1;
      assert.strictEqual(pairMgr.isSessionActive(sessionId), false);
      const t3AfterMax = pairMgr.verifyExtensionToken(t3, EXT_A_ORIGIN);
      assert.strictEqual(t3AfterMax.ok, false);

      // 6. Read-only MCP token isolation & rotation
      console.log('6. Testing read-only MCP token isolation and rotation...');
      const mcpFileData = readMcpAuthFile(pairDir, { projectRoot: fakeRepoRoot });
      assert.ok(mcpFileData, 'bridge-auth.json must be readable by standalone MCP helper');
      assert.strictEqual(mcpFileData.payload.tokenType, 'mcp-readonly');
      const mcp1 = mcpFileData.payload.token;

      // At +12h (past 4h MCP TTL), mcp1 must be rejected as expired
      const mcpExpiredCheck = pairMgr.verifyMcpToken(mcp1);
      assert.strictEqual(mcpExpiredCheck.ok, false);
      if (!mcpExpiredCheck.ok) assert.strictEqual(mcpExpiredCheck.reason, 'expired_token');

      // Reset clock inside the 4h MCP TTL window to test valid verification, isolation, and rotation
      clock = mcpFileData.payload.issuedAt + 10_000;

      // MCP token works on verifyMcpToken, MUST fail verifyExtensionToken
      const mcpVerify = pairMgr.verifyMcpToken(mcp1);
      assert.strictEqual(mcpVerify.ok, true);
      if (mcpVerify.ok) assert.strictEqual(mcpVerify.scope, 'mcp-readonly');
      const mcpAsExtension = pairMgr.verifyExtensionToken(mcp1, EXT_A_ORIGIN);
      assert.strictEqual(mcpAsExtension.ok, false, 'MCP token must NEVER authorize extension operations');

      // Extension token MUST fail verifyMcpToken
      const extAsMcp = pairMgr.verifyMcpToken(t3);
      assert.strictEqual(extAsMcp.ok, false);

      pairMgr.rotateMcpToken(49152);
      const mcpFileData2 = readMcpAuthFile(pairDir, { projectRoot: fakeRepoRoot });
      assert.ok(mcpFileData2);
      const mcp2 = mcpFileData2.payload.token;
      assert.notStrictEqual(mcp2, mcp1);

      // Old MCP token valid during 60s grace, invalid after 60s
      clock += 30_000;
      const mcp1Grace = pairMgr.verifyMcpToken(mcp1);
      assert.strictEqual(mcp1Grace.ok, true);
      if (mcp1Grace.ok) assert.strictEqual(mcp1Grace.isGraceToken, true);
      clock += 31_000;
      const mcp1Expired = pairMgr.verifyMcpToken(mcp1);
      assert.strictEqual(mcp1Expired.ok, false);
      assert.strictEqual(pairMgr.verifyMcpToken(mcp2).ok, true);
    } finally {
      pairMgr.dispose();
    }
    assert.strictEqual(
      fs.existsSync(path.join(pairDir, MCP_AUTH_FILENAME)),
      false,
      'dispose() must remove bridge-auth.json'
    );
    assert.strictEqual(
      fs.existsSync(path.join(pairDir, PAIRING_CODE_FILENAME)),
      false,
      'dispose() must remove pairing-code.txt'
    );
    console.log('   ✅ Pairing, session rotation, grace caps, MCP isolation, and dispose cleanup passed.');

    // 7. Pairing lockout (5 failed attempts) & automatic timer expiry cleanup
    console.log('7. Testing pairing lockout and automatic expiry timer cleanup...');
    const lockoutDir = path.join(tempRoot, 'auth-lockout');
    const lockoutMgr = new BridgeAuthManager({
      authDir: lockoutDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      maxPairingAttempts: 5,
      enableTimers: false,
    });
    try {
      lockoutMgr.initialize(49152);
      const realCode = fs.readFileSync(lockoutMgr.getPairingFilePath(), 'utf8').trim();
      for (let i = 0; i < 4; i++) {
        const fail = lockoutMgr.consumePairingCode('wrong-code', EXT_A_ORIGIN);
        assert.strictEqual(fail.ok, false);
        if (!fail.ok) assert.strictEqual(fail.reason, 'invalid_pairing_code');
      }
      const fifthFail = lockoutMgr.consumePairingCode('wrong-code', EXT_A_ORIGIN);
      assert.strictEqual(fifthFail.ok, false);
      if (!fifthFail.ok) assert.strictEqual(fifthFail.reason, 'pairing_locked');
      assert.strictEqual(
        fs.existsSync(lockoutMgr.getPairingFilePath()),
        false,
        'pairing-code.txt must be deleted on lockout'
      );
      // Even real code fails after lockout
      assert.strictEqual(lockoutMgr.consumePairingCode(realCode, EXT_A_ORIGIN).ok, false);
    } finally {
      lockoutMgr.dispose();
    }

    // Automatic timer expiry cleanup without any incoming request
    const timerDir = path.join(tempRoot, 'auth-timer-expiry');
    const timerMgr = new BridgeAuthManager({
      authDir: timerDir,
      projectRoot: fakeRepoRoot,
      allowedExtensionIds: [EXT_A_ID],
      pairingTtlMs: 80,
      enableTimers: true,
    });
    try {
      timerMgr.initialize(49152);
      assert.strictEqual(fs.existsSync(timerMgr.getPairingFilePath()), true);
      await new Promise((resolve) => setTimeout(resolve, 160));
      assert.strictEqual(
        fs.existsSync(timerMgr.getPairingFilePath()),
        false,
        'Expired pairing-code.txt must be automatically deleted by expiry timer'
      );
      assert.strictEqual(timerMgr.hasActivePairing(), false);
    } finally {
      timerMgr.dispose();
    }
    console.log('   ✅ Lockout and automatic expiry cleanup passed.');

    // 8. Sliding-window rate limiter
    console.log('8. Testing SlidingWindowRateLimiter...');
    let rlClock = 10_000;
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 3,
      windowMs: 1000,
      now: () => rlClock,
    });
    assert.strictEqual(limiter.check('k').allowed, true);
    assert.strictEqual(limiter.check('k').allowed, true);
    assert.strictEqual(limiter.check('k').allowed, true);
    const blocked = limiter.check('k');
    assert.strictEqual(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
    rlClock += 1001;
    assert.strictEqual(limiter.check('k').allowed, true);
    console.log('   ✅ SlidingWindowRateLimiter passed.');
  } finally {
    removeDirRecursive(tempRoot);
    removeDirRecursive(fakeRepoRoot);
  }

  console.log('\n🎉 ALL SR-2 STAGE 1 AUTH & ACL TESTS PASSED!\n');
}

runAuthStage1Tests().catch((err) => {
  console.error('❌ SR-2 Stage 1 test failed:', err);
  process.exitCode = 1;
});
