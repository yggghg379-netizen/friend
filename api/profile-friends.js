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

function publicAccount(account) {
  return {
    discordId: String(account.discordId || ""),
    username: account.username || account.discordUsername || "username",
    displayName: account.displayName || account.globalName || account.username || account.discordUsername || "User",
    avatar: account.avatarUrl || account.avatarURL || account.avatar_url || account.avatar || account.avatarHash || account.avatar_hash || null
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
    const ids = await redis(["SMEMBERS", `pinkori:friends:${discordId}`]) || [];
    const friends = [];
    for (const id of ids) {
      const account = await getAccount(String(id));
      if (account) friends.push(publicAccount(account));
    }
    return json(res, 200, { friends, count: friends.length });
  } catch (error) {
    console.error("PINKORI public profile friends error:", error);
    return json(res, 500, { error: "Could not load profile friends." });
  }
};
