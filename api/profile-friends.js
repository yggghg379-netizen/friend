const { redis, json, methodNotAllowed } = require("../lib/server");

function allowedOrigins() {
  const configured = [
    process.env.PINKORI_PROFILE_ORIGIN,
    process.env.PINKORI_WEB_CLIENT_ORIGIN,
    process.env.PINKORI_MOBILE_CLIENT_ORIGIN
  ].filter(Boolean).flatMap(value => value.split(","));
  const candidates = [
    "https://pinkori-profile.vercel.app",
    "https://pinkori.vercel.app",
    "https://pinkori-mobile-client.vercel.app",
    ...configured
  ];
  return [...new Set(candidates.map(value => {
    try {
      const url = new URL(value.trim());
      return url.protocol === "https:" || url.protocol === "http:" ? url.origin : "";
    } catch {
      return "";
    }
  }).filter(Boolean))];
}

async function getAccount(discordId) {
  const raw = await redis(["GET", `pinkori:account:discord:${discordId}`]);
  return raw ? JSON.parse(raw) : null;
}

async function getProfile(discordId) {
  const raw = await redis(["GET", `pinkori:profile:${discordId}`]);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

async function isPermanentBanned(discordId) {
  const key = `pinkori:moderation:ban:${discordId}`;
  const raw = await redis(["GET", key]);
  if (!raw) return false;
  let ban;
  try { ban = JSON.parse(raw); } catch { return false; }
  if (ban && ban.expiresAt && Date.parse(ban.expiresAt) <= Date.now()) {
    await redis(["DEL", key]);
    return false;
  }
  return !!ban && (ban.duration === "permanent" || !ban.expiresAt);
}

function firstString(values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = value.url || value.avatarUrl || value.avatarURL || value.src || value.hash;
      if (typeof nested === "string" && nested.trim()) return nested.trim();
    }
  }
  return "";
}

async function publicAccount(account, discordId, profile) {
  const avatar = firstString([
    profile.avatarUrl, profile.avatarURL, profile.avatar_url,
    profile.profileAvatar, profile.profile_avatar, profile.avatar,
    account.avatarUrl, account.avatarURL, account.avatar_url,
    account.avatar, account.avatarHash, account.avatar_hash
  ]);
  const result = {
    id: discordId,
    discordId,
    username: profile.profileUsername || profile.profile_username ||
      account.discordUsername || account.username || "username",
    displayName: profile.displayName || profile.display_name ||
      account.displayName || account.globalName || account.username ||
      account.discordUsername || "User",
    avatar,
    avatarUrl: avatar,
    status: "accepted"
  };
  if (!(await isPermanentBanned(discordId))) return result;
  return {
    ...result,
    username: "Account deleted",
    displayName: "Account deleted",
    avatar: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23777'/%3E%3Ccircle cx='32' cy='23' r='11' fill='%23eee'/%3E%3Cpath d='M10 58c2-13 10-20 22-20s20 7 22 20' fill='%23eee'/%3E%3C/svg%3E",
    avatarUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='32' fill='%23777'/%3E%3Ccircle cx='32' cy='23' r='11' fill='%23eee'/%3E%3Cpath d='M10 58c2-13 10-20 22-20s20 7 22 20' fill='%23eee'/%3E%3C/svg%3E",
    accountDeleted: true,
    status: "account_deleted"
  };
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins().includes(origin)) {
    return json(res, 403, { error: "Origin is not allowed." });
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "GET") return methodNotAllowed(res, ["GET", "OPTIONS"]);

  const discordId = String(req.query?.discordId || "").trim();
  if (!/^\d{17,20}$/.test(discordId)) {
    return json(res, 400, { error: "A valid Discord ID is required." });
  }

  try {
    const ownerAccount = await getAccount(discordId);
    const ownerProfile = ownerAccount ? await getProfile(discordId) : {};
    const publicOwner = ownerAccount && String(ownerAccount.discordId || "") === discordId
      ? await publicAccount(ownerAccount, discordId, ownerProfile)
      : null;
    const ids = await redis(["SMEMBERS", `pinkori:friends:${discordId}`]) || [];
    const friends = [];
    for (const rawId of ids) {
      const id = String(rawId || "").trim();
      if (!/^\d{17,20}$/.test(id)) continue;
      const account = await getAccount(id);
      if (!account || String(account.discordId || "") !== id) continue;
      const profile = await getProfile(id);
      friends.push(await publicAccount(account, id, profile));
    }
    return json(res, 200, {
      friends,
      count: friends.length,
      accountDeleted: Boolean(publicOwner && publicOwner.accountDeleted),
      profile: publicOwner
    });
  } catch (error) {
    console.error("PINKORI public profile friends error:", error);
    return json(res, 500, { error: "Could not load profile friends." });
  }
};
