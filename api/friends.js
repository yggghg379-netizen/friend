const { redis, sha256, randomToken, json, methodNotAllowed } = require("../lib/server");

const SESSION_TTL = 60 * 60 * 24 * 30;
const NOTIFICATION_TTL = 60 * 60 * 24 * 90;
const DEFAULT_SETTINGS = { friendRequests: true, friendAccepted: true };

function allowedOrigins() {
  // Keep the canonical PINKORI clients allowed even when an environment
  // variable is set to an additional/custom domain instead of the default.
  const configured = [
    process.env.PINKORI_WEB_CLIENT_ORIGIN,
    process.env.PINKORI_MOBILE_CLIENT_ORIGIN,
    process.env.PINKORI_STUDIO_ORIGIN
  ].filter(Boolean).flatMap(value => value.split(","));

  const candidates = [
    "https://pinkori.vercel.app",
    "https://pinkori-mobile-client.vercel.app",
    "https://pinkoristudio.vercel.app",
    ...configured
  ];

  return [...new Set(candidates.map(value => {
    try {
      const url = new URL(value.trim());
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      return url.origin;
    } catch {
      return "";
    }
  }).filter(Boolean))];
}

async function getAccount(discordId) {
  const raw = await redis(["GET", `pinkori:account:discord:${discordId}`]);
  return raw ? JSON.parse(raw) : null;
}

function publicAccount(account) {
  return {
    id: account.id,
    discordId: account.discordId,
    username: account.username,
    discordUsername: account.discordUsername,
    avatar: account.avatar || null
  };
}

async function publicAccountWithModeration(account) {
  const result = publicAccount(account);
  const discordId = String(account.discordId || "");
  if (!/^\d{17,20}$/.test(discordId)) return result;
  const key = `pinkori:moderation:ban:${discordId}`;
  const raw = await redis(["GET", key]);
  if (!raw) return result;
  let ban;
  try { ban = JSON.parse(raw); } catch { return result; }
  if (ban && ban.expiresAt && Date.parse(ban.expiresAt) <= Date.now()) {
    await redis(["DEL", key]);
    return result;
  }
  if (!ban || (ban.duration !== "permanent" && ban.expiresAt)) return result;
  return {
    ...result,
    username: "Account deleted",
    discordUsername: "Account deleted",
    displayName: "Account deleted",
    avatar: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23777'/%3E%3Ccircle cx='32' cy='23' r='11' fill='%23eee'/%3E%3Cpath d='M10 58c2-13 10-20 22-20s20 7 22 20' fill='%23eee'/%3E%3C/svg%3E",
    avatarUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23777'/%3E%3Ccircle cx='32' cy='23' r='11' fill='%23eee'/%3E%3Cpath d='M10 58c2-13 10-20 22-20s20 7 22 20' fill='%23eee'/%3E%3C/svg%3E",
    accountDeleted: true,
    status: "account_deleted"
  };
}

async function getSettings(discordId) {
  const raw = await redis(["GET", `pinkori:notification-settings:${discordId}`]);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function addNotification(recipientId, type, actor, message) {
  const settings = await getSettings(recipientId);
  const settingName = type === "friend_request" ? "friendRequests" : "friendAccepted";
  if (settings[settingName] === false) return;
  const item = {
    id: randomToken(12),
    type,
    message,
    actor: actor ? await publicAccountWithModeration(actor) : null,
    createdAt: new Date().toISOString()
  };
  const key = `pinkori:notifications:${recipientId}`;
  await redis(["LPUSH", key, JSON.stringify(item)]);
  await redis(["LTRIM", key, "0", "99"]);
  await redis(["EXPIRE", key, NOTIFICATION_TTL]);
}

async function getNotifications(discordId) {
  const raw = await redis(["LRANGE", `pinkori:notifications:${discordId}`, "0", "99"]) || [];
  const items = [];
  for (const value of raw) {
    try {
      const item = JSON.parse(value);
      const read = await redis(["GET", `pinkori:notification-read:${discordId}:${item.id}`]);
      items.push({ ...item, read: Boolean(read) });
    } catch {}
  }
  return items;
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins().includes(origin)) {
    return json(res, 403, { error: "Origin is not allowed." });
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") return methodNotAllowed(res, ["POST", "OPTIONS"]);

  const authorization = req.headers.authorization || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(token)) {
    return json(res, 401, { error: "Sign in with Discord to use Friends." });
  }

  try {
    const sessionRaw = await redis(["GET", `pinkori:api-session:${sha256(token)}`]);
    if (!sessionRaw) return json(res, 401, { error: "Your PINKORI session expired. Sign in again." });
    const session = JSON.parse(sessionRaw);
    const me = await getAccount(String(session.discordId || ""));
    if (!me) return json(res, 401, { error: "Your PINKORI account could not be found." });

    const myId = String(me.discordId);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = String(body.action || "");

    if (action === "search") {
      const targetId = String(body.discordId || "").trim();
      if (!/^\d{17,20}$/.test(targetId)) return json(res, 400, { error: "Enter a valid Discord ID." });
      if (targetId === myId) return json(res, 200, { account: null, reason: "self" });
      const target = await getAccount(targetId);
      return json(res, 200, { account: target ? await publicAccountWithModeration(target) : null });
    }

    if (action === "send") {
      const targetId = String(body.discordId || "").trim();
      if (!/^\d{17,20}$/.test(targetId)) return json(res, 400, { error: "Enter a valid Discord ID." });
      if (targetId === myId) return json(res, 400, { error: "You cannot add yourself." });
      const target = await getAccount(targetId);
      if (!target) return json(res, 404, { error: "No PINKORI account was found for this Discord ID." });
      if (Number(await redis(["SISMEMBER", `pinkori:friends:${myId}`, targetId])) === 1) {
        return json(res, 409, { error: "You are already friends." });
      }
      if (await redis(["GET", `pinkori:friendrequest:${targetId}:${myId}`])) {
        // Repeating the same request is an idempotent success, not a failure.
        // The client can keep the button in Pending state instead of showing HTTP 409.
        return json(res, 200, { sent: true, alreadyPending: true });
      }
      if (await redis(["GET", `pinkori:friendrequest:${myId}:${targetId}`])) {
        return json(res, 409, { error: "This user has already sent you a friend request. Check notifications." });
      }
      const request = { from: myId, to: targetId, createdAt: new Date().toISOString() };
      await redis(["SET", `pinkori:friendrequest:${targetId}:${myId}`, JSON.stringify(request), "EX", SESSION_TTL]);
      await redis(["SADD", `pinkori:friendrequests:in:${targetId}`, myId]);
      await addNotification(targetId, "friend_request", me, `${me.username || "Someone"} sent you a friend request.`);
      return json(res, 200, { sent: true });
    }

    if (action === "list") {
      const friendIds = await redis(["SMEMBERS", `pinkori:friends:${myId}`]) || [];
      const incomingIds = await redis(["SMEMBERS", `pinkori:friendrequests:in:${myId}`]) || [];
      const friends = [], requests = [];
      for (const id of friendIds) {
        const account = await getAccount(String(id));
        if (account) friends.push(await publicAccountWithModeration(account));
      }
      for (const id of incomingIds) {
        const requestRaw = await redis(["GET", `pinkori:friendrequest:${myId}:${id}`]);
        if (!requestRaw) {
          await redis(["SREM", `pinkori:friendrequests:in:${myId}`, String(id)]);
          continue;
        }
        const account = await getAccount(String(id));
        if (account) requests.push({ ...await publicAccountWithModeration(account), createdAt: JSON.parse(requestRaw).createdAt });
      }
      const notifications = await getNotifications(myId);
      return json(res, 200, {
        friends,
        requests,
        notifications,
        unreadCount: notifications.filter(item => !item.read).length
      });
    }

    if (action === "respond") {
      const fromId = String(body.discordId || "").trim();
      const decision = String(body.decision || "");
      if (!/^\d{17,20}$/.test(fromId) || !["accept", "decline"].includes(decision)) {
        return json(res, 400, { error: "Invalid friend request response." });
      }
      const requestKey = `pinkori:friendrequest:${myId}:${fromId}`;
      const requestRaw = await redis(["GET", requestKey]);
      if (!requestRaw) return json(res, 404, { error: "This friend request is no longer available." });
      await redis(["DEL", requestKey]);
      await redis(["SREM", `pinkori:friendrequests:in:${myId}`, fromId]);
      if (decision === "accept") {
        await redis(["SADD", `pinkori:friends:${myId}`, fromId]);
        await redis(["SADD", `pinkori:friends:${fromId}`, myId]);
        await addNotification(fromId, "friend_accepted", me, `${me.username || "Someone"} accepted your friend request.`);
      }
      return json(res, 200, { accepted: decision === "accept" });
    }

    if (action === "remove") {
      const targetId = String(body.discordId || "").trim();
      if (!/^\d{17,20}$/.test(targetId)) return json(res, 400, { error: "Invalid Discord ID." });
      await redis(["SREM", `pinkori:friends:${myId}`, targetId]);
      await redis(["SREM", `pinkori:friends:${targetId}`, myId]);
      return json(res, 200, { removed: true });
    }

    if (action === "notifications") {
      const notifications = await getNotifications(myId);
      return json(res, 200, { notifications, unreadCount: notifications.filter(item => !item.read).length });
    }

    if (action === "markNotificationRead") {
      const notificationId = String(body.notificationId || "");
      if (!/^[A-Za-z0-9_-]{10,40}$/.test(notificationId)) return json(res, 400, { error: "Invalid notification ID." });
      const current = await getNotifications(myId);
      if (!current.some(item => item.id === notificationId)) return json(res, 404, { error: "Notification not found." });
      await redis(["SET", `pinkori:notification-read:${myId}:${notificationId}`, "1", "EX", NOTIFICATION_TTL]);
      return json(res, 200, { read: true });
    }

    if (action === "markAllNotificationsRead") {
      const current = await getNotifications(myId);
      for (const item of current) {
        await redis(["SET", `pinkori:notification-read:${myId}:${item.id}`, "1", "EX", NOTIFICATION_TTL]);
      }
      return json(res, 200, { read: true, count: current.length });
    }

    if (action === "clearNotifications") {
      await redis(["DEL", `pinkori:notifications:${myId}`]);
      return json(res, 200, { cleared: true });
    }

    if (action === "getNotificationSettings") {
      return json(res, 200, { settings: await getSettings(myId) });
    }

    if (action === "updateNotificationSettings") {
      const settings = body.settings && typeof body.settings === "object" ? body.settings : {};
      const next = {
        friendRequests: typeof settings.friendRequests === "boolean" ? settings.friendRequests : true,
        friendAccepted: typeof settings.friendAccepted === "boolean" ? settings.friendAccepted : true
      };
      await redis(["SET", `pinkori:notification-settings:${myId}`, JSON.stringify(next)]);
      return json(res, 200, { settings: next, saved: true });
    }

    return json(res, 400, { error: "Unknown Friends action." });
  } catch (error) {
    console.error("PINKORI Friend API error:", error);
    return json(res, 500, { error: "Could not complete the Friends request." });
  }
};
