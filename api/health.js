const { redis, json, methodNotAllowed } = require("../lib/server");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  try {
    await redis(["PING"]);
    return json(res, 200, { ok: true, service: "PINKORI Friend", redis: "connected" });
  } catch (error) {
    console.error("PINKORI Friend health check failed:", error);
    return json(res, 503, {
      ok: false,
      service: "PINKORI Friend",
      redis: "unavailable",
      error: "Redis is not configured or could not be reached."
    });
  }
};
