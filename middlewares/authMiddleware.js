const jwt = require("jsonwebtoken");
const getSessionKey = require("../config/session-key");
const User = require("../models/User");

exports.protect = (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const token = req.cookies?.auth_token;
  if (!token) {
    return res.status(401).json({ success: false, message: "Unauthorized: Try logging in again." });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, getSessionKey(), { algorithms: ["HS256"] });
  } catch {
    return res.status(401).json({ success: false, message: "Unauthorized: Invalid or expired token" });
  }

  if (typeof decoded.id !== "string" || !/^[a-f0-9]{24}$/i.test(decoded.id)) {
    return res.status(401).json({ success: false, message: "Invalid session" });
  }

  req.user = decoded;
  next();
};

exports.requireAdmin = async (req, res, next) => {
  try {
    const admin = await User.exists({ _id: req.user.id, admin: true });
    if (!admin) {
      return res.status(403).json({ message: "Administrator access required" });
    }
    next();
  } catch (error) {
    next(error);
  }
};
