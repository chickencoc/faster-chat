import { Hono } from "hono";
import { DB_CONSTANTS } from "@faster-chat/shared";
import { z } from "zod";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { dbUtils } from "../lib/db.js";
import { sitePath } from "../lib/db/sites.js";
import { hashPassword, verifyPassword } from "../lib/security.js";
import { HTTP_STATUS } from "../lib/httpStatus.js";
import { RATE_LIMIT, AUTH } from "../lib/constants.js";
import { getClientIP } from "../lib/requestUtils.js";
import { ensureSession } from "../middleware/auth.js";

export const authRouter = new Hono();

authRouter.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

// Validation schemas
const EmailSchema = z.string().trim().max(254).email("Enter a valid email address");

const RegisterSchema = z.object({
  username: z.string().min(3).max(50),
  password: z.string().min(8).max(100),
  inviteToken: z.string().optional(),
  email: EmailSchema.optional(),
});

const LoginSchema = z.object({
  username: z.string(),
  password: z.string(),
  site: z
    .string()
    .regex(/^[a-zA-Z0-9]{7}$/)
    .optional(),
});

export function _resetRateLimits() {
  dbUtils.clearRateLimits();
}

function checkRateLimit(bucketKey) {
  return dbUtils.checkRateLimit(bucketKey, RATE_LIMIT.WINDOW_MS, RATE_LIMIT.MAX_ATTEMPTS);
}

// Cookie settings
const COOKIE_NAME = "session";
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
};

function setSessionCookie(c, sessionId, expiresAt) {
  setCookie(c, COOKIE_NAME, sessionId, {
    ...COOKIE_OPTIONS,
    expires: new Date(expiresAt),
  });
}

authRouter.post("/register", async (c) => {
  const ip = getClientIP(c);
  if (!checkRateLimit(`register:ip:${ip}`)) {
    return c.json(
      { error: "Too many attempts. Please try again later." },
      HTTP_STATUS.TOO_MANY_REQUESTS
    );
  }

  const body = await c.req.json();
  const { username, password, inviteToken, email } = RegisterSchema.parse(body);

  if (!checkRateLimit(`register:user:${username.toLowerCase()}`)) {
    return c.json({ error: "Too many attempts for this username." }, HTTP_STATUS.TOO_MANY_REQUESTS);
  }

  const isFirstUser = dbUtils.getUserCount() === 0;
  let invite = null;
  if (!isFirstUser) {
    if (!inviteToken) {
      return c.json({ error: AUTH.REGISTRATION_LOCK_MESSAGE }, HTTP_STATUS.FORBIDDEN);
    }
    invite = dbUtils.getValidInvite(inviteToken);
    if (!invite) {
      return c.json({ error: AUTH.INVITE_INVALID_MESSAGE }, HTTP_STATUS.FORBIDDEN);
    }
    if (!email) {
      return c.json({ error: "Email is required" }, HTTP_STATUS.BAD_REQUEST);
    }
  }

  // Check if username already exists
  const existingUser = dbUtils.getUserByUsername(username);
  if (existingUser) {
    return c.json({ error: "Registration failed" }, HTTP_STATUS.BAD_REQUEST);
  }

  const role = isFirstUser ? "admin" : "member";

  // Hash password
  const passwordHash = await hashPassword(password);

  // Create user; registration opens a session, so it counts as activity
  const userId = dbUtils.createUser(
    username,
    passwordHash,
    role,
    invite?.created_by ?? null,
    email
  );
  dbUtils.updateLastActive(userId);

  if (invite) {
    dbUtils.markInviteUsed(invite.id, userId);
  }

  dbUtils.createAuditLog(
    userId,
    "register",
    "user",
    String(userId),
    invite ? `invite: ${invite.id}` : null,
    ip
  );

  // Create session
  const { sessionId, expiresAt } = dbUtils.createSession(userId);

  // Set cookie
  setSessionCookie(c, sessionId, expiresAt);

  return c.json(
    {
      user: {
        id: userId,
        username,
        email: email ?? null,
        role,
      },
      session: {
        expiresAt,
      },
    },
    201
  );
});

authRouter.get("/setup", (c) => {
  return c.json({ needsSetup: dbUtils.getUserCount() === 0 });
});

authRouter.get("/invites/:token", (c) => {
  const ip = getClientIP(c);
  if (!checkRateLimit(`invite:ip:${ip}`)) {
    return c.json({ valid: false }, HTTP_STATUS.TOO_MANY_REQUESTS);
  }
  const invite = dbUtils.getValidInvite(c.req.param("token"));
  return c.json({ valid: Boolean(invite) }, invite ? 200 : HTTP_STATUS.NOT_FOUND);
});

authRouter.post("/login", async (c) => {
  const ip = getClientIP(c);

  const body = await c.req.json();
  const { username, password, site } = LoginSchema.parse(body);

  if (
    !checkRateLimit(`login:ip:${ip}`) ||
    !checkRateLimit(`login:user:${username.toLowerCase()}`)
  ) {
    return c.json(
      { error: "Too many attempts. Please try again later." },
      HTTP_STATUS.TOO_MANY_REQUESTS
    );
  }

  // Get user
  const user = dbUtils.getUserByUsername(username);
  if (!user) {
    dbUtils.createAuditLog(null, "login_failed", "user", null, `username: ${username}`, ip);
    return c.json({ error: "Invalid credentials" }, HTTP_STATUS.UNAUTHORIZED);
  }

  // Verify password
  const valid = await verifyPassword(user.password_hash, password);
  if (!valid) {
    dbUtils.createAuditLog(user.id, "login_failed", "user", String(user.id), null, ip);
    return c.json({ error: "Invalid credentials" }, HTTP_STATUS.UNAUTHORIZED);
  }

  if (site) {
    const published = dbUtils.getSiteByKey(site);
    if (published?.user_id !== user.id) {
      return c.json(
        { error: "Only the publisher can access this private site." },
        HTTP_STATUS.FORBIDDEN
      );
    }
    const { sessionId, expiresAt } = dbUtils.createSiteSession(user.id);
    dbUtils.createAuditLog(user.id, "site_login", "site", String(published.id), null, ip);
    setCookie(c, AUTH.SITE_SESSION_COOKIE, sessionId, {
      ...COOKIE_OPTIONS,
      path: "/_/sites/",
      maxAge: AUTH.SITE_SESSION_SECONDS,
      expires: new Date(expiresAt),
    });
    return c.json({ session: { expiresAt }, sitePath: sitePath(published) });
  }
  dbUtils.createAuditLog(user.id, "login", "user", String(user.id), null, ip);

  dbUtils.updateLastActive(user.id);
  const { sessionId, expiresAt } = dbUtils.createSession(user.id);

  // Set cookie
  setSessionCookie(c, sessionId, expiresAt);

  return c.json({
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    },
    session: {
      expiresAt,
    },
  });
});

authRouter.post("/logout", async (c) => {
  const sessionId = getCookie(c, COOKIE_NAME);

  if (sessionId) {
    const session = dbUtils.getSession(sessionId);
    if (session) {
      dbUtils.createAuditLog(
        session.user_id,
        "logout",
        "user",
        String(session.user_id),
        null,
        getClientIP(c)
      );
    }
    dbUtils.deleteSession(sessionId);
  }

  // Clear cookie
  deleteCookie(c, COOKIE_NAME, {
    httpOnly: COOKIE_OPTIONS.httpOnly,
    secure: COOKIE_OPTIONS.secure,
    sameSite: COOKIE_OPTIONS.sameSite,
    path: COOKIE_OPTIONS.path,
  });

  return c.json({ success: true });
});

authRouter.get("/session", async (c) => {
  const sessionId = getCookie(c, COOKIE_NAME);

  if (!sessionId) {
    return c.json({ user: null }, HTTP_STATUS.UNAUTHORIZED);
  }

  const session = dbUtils.getSession(sessionId);

  if (!session) {
    // Session expired or invalid
    deleteCookie(c, COOKIE_NAME, {
      httpOnly: COOKIE_OPTIONS.httpOnly,
      secure: COOKIE_OPTIONS.secure,
      sameSite: COOKIE_OPTIONS.sameSite,
      path: COOKIE_OPTIONS.path,
    });
    return c.json({ user: null }, HTTP_STATUS.UNAUTHORIZED);
  }

  return c.json({
    user: {
      id: session.user_id,
      username: session.username,
      email: session.email,
      role: session.role,
    },
    session: {
      expiresAt: session.expires_at,
      validForMs: Math.max(
        0,
        Math.min(session.expires_at, session.last_seen_at + DB_CONSTANTS.SESSION_IDLE_TIMEOUT_MS) -
          Date.now()
      ),
    },
  });
});

authRouter.put("/email", ensureSession, async (c) => {
  const user = c.get("user");
  const { email } = z.object({ email: EmailSchema }).parse(await c.req.json());
  dbUtils.updateUserEmail(user.id, email);
  return c.json({ user: { ...user, email } });
});

authRouter.put("/change-password", ensureSession, async (c) => {
  const user = c.get("user");
  const body = await c.req.json();
  const { currentPassword, newPassword } = z
    .object({
      currentPassword: z.string(),
      newPassword: z.string().min(8).max(100),
    })
    .parse(body);

  const dbUser = dbUtils.getUserByUsername(user.username);
  const valid = await verifyPassword(dbUser.password_hash, currentPassword);
  if (!valid) {
    return c.json({ error: "Current password is incorrect" }, HTTP_STATUS.UNAUTHORIZED);
  }

  const hash = await hashPassword(newPassword);
  dbUtils.updateUserPassword(user.id, hash);

  // Invalidate all sessions then re-create current one
  dbUtils.deleteUserSessions(user.id);
  const { sessionId, expiresAt } = dbUtils.createSession(user.id);
  setSessionCookie(c, sessionId, expiresAt);

  dbUtils.createAuditLog(
    user.id,
    "password_changed",
    "user",
    String(user.id),
    null,
    getClientIP(c)
  );

  return c.json({ success: true, session: { expiresAt } });
});
