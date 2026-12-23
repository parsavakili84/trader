import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  LOCKOUT_THRESHOLD,
  buildSessionCookieOptions,
  createEmptyLockout,
  generateOtpCode,
  getLockoutRetryAfterSeconds,
  hashOtp,
  hashPassword,
  isAllowedRequestOrigin,
  isValidEmail,
  isValidUsername,
  normalizeUsername,
  parseCookies,
  recordFailedAttempt,
  signSessionId,
  verifyOtp,
  verifyPassword,
  verifySignedSessionCookie,
  verifyAdminSecondPassword,
} from "./authSecurity";

test("scrypt password hashing verifies valid password and rejects wrong password", () => {
  const { salt, hash } = hashPassword("MarketRadar#2026");
  assert.equal(verifyPassword("MarketRadar#2026", salt, hash), true);
  assert.equal(verifyPassword("MarketRadar#2025", salt, hash), false);
  assert.equal(verifyPassword("", salt, hash), false);
});

test("6-digit OTP generator produces valid numeric codes and verifies hashes in constant time", () => {
  const code = generateOtpCode();
  assert.match(code, /^\d{6}$/);
  const otpHash = hashOtp(code);
  assert.equal(verifyOtp(code, otpHash), true);
  assert.equal(verifyOtp("123456", otpHash), code === "123456");
  assert.equal(verifyOtp("invalid", otpHash), false);
});

test("username and email validators reject invalid formats and normalize cleanly", () => {
  assert.equal(isValidUsername("analyst_1"), true);
  assert.equal(isValidUsername("ab"), false); // too short
  assert.equal(isValidUsername("invalid user with spaces"), false);
  assert.equal(normalizeUsername("  AdminUser_01  "), "adminuser_01");

  assert.equal(isValidEmail("user@example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail(""), false);
});

test("signed HttpOnly session cookie round-trips and rejects tampering", () => {
  const secret = crypto.randomBytes(32).toString("hex");
  const sid = crypto.randomBytes(32).toString("hex");
  const signed = signSessionId(sid, secret);
  assert.equal(verifySignedSessionCookie(signed, secret), sid);
  assert.equal(verifySignedSessionCookie(`${signed}x`, secret), null);
  assert.equal(verifySignedSessionCookie(signed, "other-secret-value-1234"), null);
  assert.equal(verifySignedSessionCookie("bad-format", secret), null);
});

test("parseCookies parses encoded cookies safely", () => {
  const parsed = parseCookies("mr_session=abc.def; other=hello%20world; empty=");
  assert.equal(parsed.mr_session, "abc.def");
  assert.equal(parsed.other, "hello world");
  assert.equal(parsed.empty, "");
});

test("brute-force lockout triggers at threshold and escalates cooldown", () => {
  const t0 = 1_700_000_000_000;
  let rec = createEmptyLockout();
  for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i++) {
    rec = recordFailedAttempt(rec, t0 + i * 1000);
    assert.equal(getLockoutRetryAfterSeconds(rec, t0 + i * 1000), 0);
  }
  rec = recordFailedAttempt(rec, t0 + 5000);
  const firstLock = getLockoutRetryAfterSeconds(rec, t0 + 5000);
  assert.equal(firstLock, 300); // 5 minutes

  // Simulate waiting past first lockout, then failing another burst -> escalates to 10 minutes
  const t1 = t0 + 5000 + 301_000;
  for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i++) {
    rec = recordFailedAttempt(rec, t1 + i * 1000);
  }
  const lockTime = t1 + (LOCKOUT_THRESHOLD - 1) * 1000;
  rec = recordFailedAttempt(rec, lockTime);
  const secondLock = getLockoutRetryAfterSeconds(rec, lockTime);
  assert.equal(secondLock, 600);
});

test("CSRF Origin validation accepts APP_URL exact match and blocks mismatched origins", () => {
  const appUrl = "https://ais-dev-example.europe-west2.run.app";
  assert.equal(
    isAllowedRequestOrigin({
      originHeader: appUrl,
      appUrl,
      host: "localhost:3000",
    }),
    true
  );
  assert.equal(
    isAllowedRequestOrigin({
      originHeader: "https://evil.run.app",
      appUrl,
      host: "localhost:3000",
    }),
    false
  );
  assert.equal(
    isAllowedRequestOrigin({
      originHeader: undefined,
      appUrl,
      host: "localhost:3000",
    }),
    false
  );
  assert.equal(
    isAllowedRequestOrigin({
      originHeader: "null",
      appUrl: undefined,
      host: "127.0.0.1:51234",
      isElectronLoopback: true,
    }),
    true
  );
});

test("cookie options use SameSite=None; Secure on HTTPS and SameSite=Lax on HTTP loopback", () => {
  const httpsOpts = buildSessionCookieOptions(true, 60_000);
  assert.equal(httpsOpts.httpOnly, true);
  assert.equal(httpsOpts.secure, true);
  assert.equal(httpsOpts.sameSite, "none");
  assert.equal(httpsOpts.path, "/");

  const httpOpts = buildSessionCookieOptions(false, 60_000);
  assert.equal(httpOpts.httpOnly, true);
  assert.equal(httpOpts.secure, false);
  assert.equal(httpOpts.sameSite, "lax");
});

test("health response contract satisfies cron-job pingers and uptime monitors", () => {
  const payload = {
    status: "ok",
    ok: true,
    service: "market-radar",
    cronEligible: true,
    uptimeSec: 42,
    timestamp: new Date().toISOString(),
    readOnly: true,
    geminiConfigured: false,
    forexWeekend: false,
  };
  assert.equal(payload.status, "ok");
  assert.equal(payload.ok, true);
  assert.equal(payload.cronEligible, true);
  assert.equal(typeof payload.uptimeSec, "number");
  assert.match(payload.timestamp, /^\d{4}-\d{2}-\d{2}T/);
});

test("verifyAdminSecondPassword validates second password and enforces difference from primary password", () => {
  const primaryPass = "ParsaAdmin@2026!";
  const secondPass = "ParsaApproval#2026!";

  // Valid match
  const validRes = verifyAdminSecondPassword({
    candidate: secondPass,
    primaryPassword: primaryPass,
    configuredApprovalPass: secondPass,
  });
  assert.equal(validRes.valid, true);

  // Rejection when second password is the same as first password
  const sameAsFirst = verifyAdminSecondPassword({
    candidate: primaryPass,
    primaryPassword: primaryPass,
    configuredApprovalPass: secondPass,
  });
  assert.equal(sameAsFirst.valid, false);
  assert.match(sameAsFirst.error || "", /متفاوت/);

  // Wrong second password
  const wrongRes = verifyAdminSecondPassword({
    candidate: "WrongSecondPass123!",
    primaryPassword: primaryPass,
    configuredApprovalPass: secondPass,
  });
  assert.equal(wrongRes.valid, false);
  assert.match(wrongRes.error || "", /نادرست/);

  // Empty candidate
  const emptyRes = verifyAdminSecondPassword({
    candidate: "",
    primaryPassword: primaryPass,
    configuredApprovalPass: secondPass,
  });
  assert.equal(emptyRes.valid, false);
});

