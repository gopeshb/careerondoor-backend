const User = require("../models/User");
const jwt = require("jsonwebtoken");
const getSessionKey = require("../config/session-key");
const bcrypt = require("bcryptjs");
const nodemailer = require("nodemailer");
const winston = require("winston");
const authStore = require("../config/auth-store");
const validator = require("validator");
require("dotenv").config();
const frontendOrigin = require("../config/frontend-origin");
const crypto = require("crypto");

// Configure logger
const logger = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    ...(process.env.NODE_ENV === "production" ? [] : [
      new winston.transports.File({ filename: "error.log", level: "error" }),
      new winston.transports.File({ filename: "combined.log" }),
    ]),
  ],
});

// Custom error class
class AppError extends Error {
  constructor(message, statusCode, code = "UNKNOWN") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

// OTP and reset token configuration
const OTP_EXPIRY_TIME = 10 * 60; // 10 minutes in seconds
const OTP_LENGTH = 6;
const PENDING_REGISTRATION_DURATION = 30 * 60;
const RESET_TOKEN_EXPIRY = 30 * 60; // 30 minutes in seconds

// Rate limiter configurations
const RATE_LIMIT_POINTS = 3;
const EMAIL_ACTION_IP_LIMIT = 30;
const RATE_LIMIT_DURATION = 30 * 60; // 30 minutes in seconds

// OTP rate limiters (email and IP-based)
const otpEmailLimiter = authStore.makeLimiter({
  keyPrefix: "rl:otp:email",
  points: RATE_LIMIT_POINTS,
  duration: RATE_LIMIT_DURATION,
});

const otpIpLimiter = authStore.makeLimiter({
  keyPrefix: "rl:otp:ip",
  points: EMAIL_ACTION_IP_LIMIT,
  duration: RATE_LIMIT_DURATION,
});

// Resend OTP rate limiters (email and IP-based)
const resendOtpEmailLimiter = authStore.makeLimiter({
  keyPrefix: "rl:resendotp:email",
  points: RATE_LIMIT_POINTS,
  duration: RATE_LIMIT_DURATION,
});

const resendOtpIpLimiter = authStore.makeLimiter({
  keyPrefix: "rl:resendotp:ip",
  points: EMAIL_ACTION_IP_LIMIT,
  duration: RATE_LIMIT_DURATION,
});

// Password reset rate limiters (email and IP-based)
const passwordResetEmailLimiter = authStore.makeLimiter({
  keyPrefix: "rl:pwreset:email",
  points: RATE_LIMIT_POINTS,
  duration: RATE_LIMIT_DURATION,
});

const passwordResetIpLimiter = authStore.makeLimiter({
  keyPrefix: "rl:pwreset:ip",
  points: EMAIL_ACTION_IP_LIMIT,
  duration: RATE_LIMIT_DURATION,
});

// Login rate limiters (email and IP-based)
const loginEmailLimiter = authStore.makeLimiter({
  keyPrefix: "rl:login:email",
  points: RATE_LIMIT_POINTS,
  duration: RATE_LIMIT_DURATION,
});

const loginIpLimiter = authStore.makeLimiter({
  keyPrefix: "rl:login:ip",
  points: 60,
  duration: RATE_LIMIT_DURATION,
});

// Nodemailer Config
let transporter;
try {
  transporter = nodemailer.createTransport({
    ...(process.env.SMTP_HOST
      ? { host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
          secure: Number(process.env.SMTP_PORT) === 465 }
      : { service: "gmail" }),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });
} catch (error) {
  logger.error("Email configuration error", { error: error.message });
  throw new AppError("Email service not configured", 500, "EMAIL_CONFIG_ERROR");
}

// Helper: Validate email format
const isValidEmail = (email) => typeof email === "string" && validator.isEmail(email);
const normalizeEmail = (email) => typeof email === "string" ? email.trim().toLowerCase() : "";

const verifyOtpLimiter = authStore.makeLimiter({
  keyPrefix: "rl:verifyotp:email",
  points: 8,
  duration: OTP_EXPIRY_TIME,
});

const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
};

function getVerificationCode(email, data) {
  // Pending codes from before deployment remain usable until they expire.
  if (!data.otpNonce) return data.otp;

  const digest = crypto.createHmac("sha256", getSessionKey())
    .update("careerondoor:registration-otp:v1\0")
    .update(email)
    .update("\0")
    .update(data.otpNonce)
    .digest();
  return String(digest.readUInt32BE() % (10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");
}

const generateAndStoreOTP = async (email, userData, currentValue) => {
  const otpData = {
    ...userData,
    otpNonce: crypto.randomBytes(24).toString("hex"),
    expiryTime: Date.now() + OTP_EXPIRY_TIME * 1000,
  };
  delete otpData.otp;
  const otp = getVerificationCode(email, otpData);
  try {
    const key = `otp:${email}`;
    const value = JSON.stringify(otpData);
    if (currentValue === undefined) {
      await authStore.set(key, PENDING_REGISTRATION_DURATION, value);
    } else if (!await authStore.replaceIfCurrent(key, currentValue, PENDING_REGISTRATION_DURATION, value)) {
      throw new AppError("The verification code changed. Try resending again.", 409, "OTP_CHANGED");
    }
    logger.info("OTP stored in MongoDB", { email });
  } catch (error) {
    if (error.isOperational) throw error;
    logger.error("Failed to store OTP in MongoDB", { email, error: error.message });
    throw new AppError("Failed to store OTP", 500, "AUTH_STORE_ERROR");
  }
  return otp;
};

// Helper: Send OTP email
const sendOTPEmail = async (email, otp) => {
  if (!transporter) {
    throw new AppError("Email service not configured", 500, "EMAIL_CONFIG_ERROR");
  }
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: email,
      subject: "Your CareerOnDoor Verification Code",
      html: `
        <html>
          <head>
            <meta charset="UTF-8" />
            <title>Verify Your Account - CareerOnDoor</title>
            <style>
              body {
                font-family: Arial, sans-serif;
                background-color: #f6f9fc;
                margin: 0;
                padding: 20px;
              }
              .container {
                max-width: 600px;
                margin: 0 auto;
                background-color: #ffffff;
                padding: 30px;
                border: 1px solid #e0e0e0;
                border-radius: 8px;
                box-shadow: 0 2px 8px rgba(0,0,0,0.05);
              }
              .header {
                text-align: center;
                color: #0d9488;
              }
              .otp-box {
                background-color: #e6fffa;
                padding: 20px;
                border-radius: 6px;
                text-align: center;
                font-size: 28px;
                font-weight: bold;
                letter-spacing: 6px;
                color: #0d9488;
                margin: 30px 0;
              }
              .footer {
                text-align: center;
                font-size: 12px;
                color: #999999;
                margin-top: 40px;
              }
            </style>
          </head>
          <body>
            <div class="container">
              <h2 class="header">Verify Your Account</h2>
              <p>Thank you for signing up with <strong>CareerOnDoor</strong>. To complete your registration, please enter the verification code below:</p>
              <div class="otp-box">${otp}</div>
              <p>This code will expire in 10 minutes.</p>
              <p>If you didn’t request this code, you can safely ignore this email.</p>
              <div class="footer">
                CareerOnDoor © ${new Date().getFullYear()}<br />
                You are receiving this email because you registered on our platform.
              </div>
            </div>
          </body>
        </html>
      `,
    });
    logger.info("OTP email sent", { email });
    return true;
  } catch (error) {
    logger.error("Failed to send OTP email", { email, error: error.message });
    throw new AppError("Failed to send verification email", 502, "EMAIL_SEND_FAILED");
  }
};

// Helper: Generate a secure random token
const generateResetToken = () => crypto.randomBytes(32).toString("hex");
const hashResetToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

function matchesResetToken(data, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
  if (!data.tokenHash) return data.token === token;

  const expected = Buffer.from(data.tokenHash, "hex");
  const actual = Buffer.from(hashResetToken(token), "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// Helper: Store reset token in MongoDB
const storeResetToken = async (email, token) => {
  try {
    await authStore.set(
      `reset:${email}`,
      RESET_TOKEN_EXPIRY,
      JSON.stringify({ tokenHash: hashResetToken(token), expiryTime: Date.now() + RESET_TOKEN_EXPIRY * 1000 })
    );
    logger.info("Reset token stored in MongoDB", { email });
  } catch (error) {
    logger.error("Failed to store reset token in MongoDB", { email, error: error.message });
    throw new AppError("Failed to store reset token", 500, "AUTH_STORE_ERROR");
  }
};

// Helper: Send password reset email
const sendResetEmail = async (email, token) => {
  if (!transporter) {
    throw new AppError("Email service not configured", 500, "EMAIL_CONFIG_ERROR");
  }
  const resetUrl = new URL("/reset-password", frontendOrigin);
  resetUrl.search = new URLSearchParams({ token, email }).toString();
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: email,
      subject: "Here’s the link to reset your CareerOnDoor password",
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8" />
            <title>Reset Your Password - CareerOnDoor</title>
            <style>
              body {
                font-family: Arial, sans-serif;
                background-color: #f4f4f4;
                margin: 0;
                padding: 20px;
              }
              .container {
                max-width: 600px;
                margin: 0 auto;
                background-color: #ffffff;
                padding: 30px;
                border-radius: 8px;
                border: 1px solid #e0e0e0;
                box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
              }
              .header {
                text-align: center;
                color: #0d9488;
              }
              .button-container {
                text-align: center;
                margin: 30px 0;
              }
              .button-link {
                background: linear-gradient(to right, #0d9488, #0369a1);
                color: #0d9488;
                text-decoration: none;
                padding: 14px 28px;
                font-weight: bold;
                font-size: 16px;
                border-radius: 5px;
                display: inline-block;
              }
              .footer {
                text-align: center;
                font-size: 12px;
                color: #888888;
                margin-top: 40px;
              }
            </style>
          </head>
          <body>
            <div class="container">
              <h2 class="header">Reset Your Password</h2>
              <p>Hello,</p>
              <p>You requested to reset your CareerOnDoor account password. Please click the button below to proceed:</p>
              <div class="button-container">
                <a href="${resetUrl}" class="button-link" target="_blank">Reset Password</a>
              </div>
              <p>This link will expire in 30 minutes.</p>
              <p>If you didn't request this, please ignore the email. No action will be taken.</p>
              <div class="footer">
                CareerOnDoor © ${new Date().getFullYear()}<br />
                <a href="https://careerondoor.com" style="color: #0d9488; text-decoration: none;">www.careerondoor.com</a>
              </div>
            </div>
          </body>
        </html>
      `,
    });
    logger.info("Reset email sent", { email });
    return true;
  } catch (error) {
    logger.error("Failed to send reset email", { email, error: error.message });
    await authStore.remove(`reset:${email}`);
    throw new AppError("Failed to send reset email", 502, "EMAIL_SEND_FAILED");
  }
};

// Register User & Send OTP
exports.register = async (req, res) => {
  try {
    const { firstName, lastName, username, password, avatar } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!firstName || !lastName || !username || !email || !password || !avatar) {
      throw new AppError("All fields are required", 400, "MISSING_FIELDS");
    }
    if (!isValidEmail(email)) {
      throw new AppError("Invalid email format", 400, "INVALID_EMAIL");
    }
    if (password.length < 6) {
      throw new AppError("Password must be at least 6 characters long", 400, "WEAK_PASSWORD");
    }

    try {
      await Promise.all([
        otpEmailLimiter.consume(email),
        otpIpLimiter.consume(req.ip),
      ]);
    } catch (error) {
      if (!error.msBeforeNext) throw error;
      logger.warn("Rate limit exceeded for OTP generation", { email, ip: req.ip });
      throw new AppError(
        `Too many OTP requests from this ${error.key.includes("email") ? "email" : "IP"}. Try again in ${Math.round(error.msBeforeNext / 1000)} seconds.`,
        429,
        "RATE_LIMIT_EXCEEDED"
      );
    }

    const [existingUser, existingUsername] = await Promise.all([
      User.exists({ email }),
      User.exists({ username }),
    ]);
    if (existingUser) {
      throw new AppError("User already exists", 400, "USER_EXISTS");
    }

    if (existingUsername) {
      throw new AppError("Username already taken", 400, "USERNAME_TAKEN");
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const otp = await generateAndStoreOTP(email, { firstName, lastName, username, passwordHash, avatar });
    await sendOTPEmail(email, otp);

    res.status(200).json({ success: true, message: "OTP sent to email, verify to complete registration" });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Registration error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Verify OTP & Create User
exports.verifyOTP = async (req, res) => {
  try {
    const { otp } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!isValidEmail(email) || typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
      throw new AppError("Email and OTP are required", 400, "MISSING_FIELDS");
    }

    try {
      await verifyOtpLimiter.consume(email);
    } catch (error) {
      if (!error.msBeforeNext) throw error;
      res.set("Retry-After", String(Math.ceil(error.msBeforeNext / 1000)));
      throw new AppError("Too many verification attempts. Try again later.", 429, "RATE_LIMIT_EXCEEDED");
    }

    let storedData;
    try {
      const storedDataStr = await authStore.get(`otp:${email}`);
      if (!storedDataStr) {
        throw new AppError("OTP expired or not found. Request a new one.", 400, "OTP_NOT_FOUND");
      }
      storedData = JSON.parse(storedDataStr);
    } catch (error) {
      if (error.isOperational) throw error;
      logger.error("Failed to retrieve OTP from MongoDB", { email, error: error.message });
      throw new AppError("Failed to verify OTP", 500, "AUTH_STORE_ERROR");
    }

    if (!storedData.expiryTime || Date.now() >= storedData.expiryTime) {
      throw new AppError("OTP expired. Request a new one.", 400, "OTP_EXPIRED");
    }

    if (getVerificationCode(email, storedData) !== otp) {
      throw new AppError("Invalid OTP", 400, "INVALID_OTP");
    }

    if (!storedData.firstName || !storedData.lastName || !storedData.username || !storedData.passwordHash) {
      await authStore.remove(`otp:${email}`);
      throw new AppError("Registration data missing. Sign up again.", 400, "MISSING_DATA");
    }

    const id = new User()._id;
    const token = jwt.sign({ id }, getSessionKey(), { algorithm: "HS256", expiresIn: "6h" });
    const newUser = await User.create({
      _id: id,
      firstName: storedData.firstName,
      lastName: storedData.lastName,
      username: storedData.username,
      email,
      avatar: storedData.avatar,
      password: storedData.passwordHash,
    });

    await authStore.remove(`otp:${email}`);

    res.cookie("auth_token", token, {
      ...sessionCookieOptions,
      maxAge: 6 * 60 * 60 * 1000, // 6 hours
    });

    const expiry = Date.now() + 6 * 60 * 60 * 1000; // 6 hours
    res.status(201).json({
      success: true,
      message: "User registered successfully",
      user: {
        id: newUser._id,
        firstName: newUser.firstName,
        lastName: newUser.lastName,
        username: newUser.username,
        email: newUser.email,
        avatar: newUser.avatar,
        admin: newUser.admin,
        tokenExpiry: expiry,
      },
    });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("OTP verification error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Resend OTP
exports.resendOTP = async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);

    if (!email) {
      throw new AppError("Email is required", 400, "MISSING_EMAIL");
    }
    if (!isValidEmail(email)) {
      throw new AppError("Invalid email format", 400, "INVALID_EMAIL");
    }

    try {
      await Promise.all([
        resendOtpEmailLimiter.consume(email),
        resendOtpIpLimiter.consume(req.ip),
      ]);
    } catch (error) {
      if (!error.msBeforeNext) throw error;
      res.set("Retry-After", String(Math.ceil(error.msBeforeNext / 1000)));
      logger.warn("Rate limit exceeded for OTP resend", { email, ip: req.ip });
      throw new AppError(
        `Too many OTP resend requests from this ${error.key.includes("email") ? "email" : "IP"}. Try again in ${Math.round(error.msBeforeNext / 1000)} seconds.`,
        429,
        "RATE_LIMIT_EXCEEDED"
      );
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      throw new AppError("Account already verified. Please login.", 400, "ALREADY_VERIFIED");
    }

    let storedData;
    let storedDataStr;
    try {
      storedDataStr = await authStore.get(`otp:${email}`);
      if (!storedDataStr) {
        throw new AppError("Your registration expired. Sign up again to get a new code.", 404, "NO_REGISTRATION");
      }
      storedData = JSON.parse(storedDataStr);
    } catch (error) {
      if (error.isOperational) throw error;
      logger.error("Failed to retrieve OTP from MongoDB", { email, error: error.message });
      throw new AppError("Failed to resend OTP", 500, "AUTH_STORE_ERROR");
    }

    // Resending a usable code keeps the previous email valid if delivery fails.
    const otp = storedData.expiryTime > Date.now()
      ? getVerificationCode(email, storedData)
      : await generateAndStoreOTP(email, storedData, storedDataStr);
    await sendOTPEmail(email, otp);

    res.status(200).json({ success: true, message: "Verification code sent to your email" });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Resend OTP error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Forgot Password - Send reset link
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      throw new AppError("Email is required", 400, "MISSING_EMAIL");
    }
    if (!isValidEmail(email)) {
      throw new AppError("Invalid email format", 400, "INVALID_EMAIL");
    }

    try {
      await Promise.all([
        passwordResetEmailLimiter.consume(normalizeEmail(email)),
        passwordResetIpLimiter.consume(req.ip),
      ]);
    } catch (errors) {
      if (!errors.msBeforeNext) throw errors;
      logger.warn("Rate limit exceeded for password reset", { email, ip: req.ip });
      // Handle multiple errors from Promise.all
      let msBeforeNext = 0;
      let source = "source";
      if (Array.isArray(errors)) {
        // Multiple rate limit errors
        const emailError = errors.find(err => err.key?.includes("email"));
        const ipError = errors.find(err => err.key?.includes("ip"));
        msBeforeNext = Math.max(
          emailError?.msBeforeNext || 0,
          ipError?.msBeforeNext || 0
        );
        source = emailError && ipError ? "email or IP" : emailError ? "email" : "IP";
      } else {
        // Single error
        msBeforeNext = errors.msBeforeNext || RATE_LIMIT_DURATION * 1000;
        source = errors.key?.includes("email") ? "email" : "IP";
      }
      throw new AppError(
        `Too many password reset requests from this ${source}. Try again in ${Math.round(msBeforeNext / 1000)} seconds.`,
        429,
        "RATE_LIMIT_EXCEEDED"
      );
    }

    const user = await User.findOne({ email }) ??
      (email !== normalizeEmail(email) ? await User.findOne({ email: normalizeEmail(email) }) : null);
    if (!user) {
      logger.info("Password reset requested for non-existent email", { email, ip: req.ip });
      return res.status(200).json({
        success: true,
        message: "If your email is registered, you will receive a password reset link",
      });
    }

    const resetToken = generateResetToken();
    await storeResetToken(email, resetToken);
    await sendResetEmail(email, resetToken);

    res.status(200).json({ success: true, message: "Password reset link sent to your email" });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Forgot password error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Validate Reset Token
exports.validateResetToken = async (req, res) => {
  try {
    const { email, token } = req.body;

    if (!email || !token) {
      throw new AppError("Email and token are required", 400, "MISSING_FIELDS");
    }

    let storedData;
    try {
      const storedDataStr = await authStore.get(`reset:${email}`);
      if (!storedDataStr) {
        throw new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN");
      }
      storedData = JSON.parse(storedDataStr);
    } catch (error) {
      if (error.isOperational) throw error;
      logger.error("Failed to retrieve reset token from MongoDB", { email, error: error.message });
      throw new AppError("Failed to validate token", 500, "AUTH_STORE_ERROR");
    }

    if (!matchesResetToken(storedData, token)) {
      throw new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN");
    }

    if (Date.now() > storedData.expiryTime) {
      throw new AppError("Reset token has expired", 400, "TOKEN_EXPIRED");
    }

    res.status(200).json({ success: true, message: "Token is valid" });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Validate reset token error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Reset Password
exports.resetPassword = async (req, res) => {
  try {
    const { email, token, password } = req.body;

    if (!email || !token || typeof password !== "string" || !password) {
      throw new AppError("Email, token, and password are required", 400, "MISSING_FIELDS");
    }

    let storedData;
    let storedDataStr;
    try {
      storedDataStr = await authStore.get(`reset:${email}`);
      if (!storedDataStr) {
        throw new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN");
      }
      storedData = JSON.parse(storedDataStr);
    } catch (error) {
      if (error.isOperational) throw error;
      logger.error("Failed to retrieve reset token from MongoDB", { email, error: error.message });
      throw new AppError("Failed to reset password", 500, "AUTH_STORE_ERROR");
    }

    if (!matchesResetToken(storedData, token)) {
      throw new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN");
    }

    if (Date.now() > storedData.expiryTime) {
      throw new AppError("Reset token has expired", 400, "TOKEN_EXPIRED");
    }

    const user = await User.findOne({ email }) ??
      (email !== normalizeEmail(email) ? await User.findOne({ email: normalizeEmail(email) }) : null);
    if (!user) {
      throw new AppError("User not found", 404, "USER_NOT_FOUND");
    }

    if (password.length < 6) {
      throw new AppError("Password must be at least 6 characters long", 400, "WEAK_PASSWORD");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    if (!await authStore.removeIfCurrent(`reset:${email}`, storedDataStr)) {
      throw new AppError("Invalid or expired reset token", 400, "INVALID_TOKEN");
    }
    user.password = hashedPassword;
    await user.save();

    res.status(200).json({ success: true, message: "Password reset successful" });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Reset password error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Login User
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
      throw new AppError("Email and password are required", 400, "MISSING_FIELDS");
    }

    const emailKey = normalizeEmail(email);
    if (!isValidEmail(emailKey)) {
      throw new AppError("Invalid email format", 400, "INVALID_EMAIL");
    }

    const limitCheck = Promise.all([
      loginEmailLimiter.consume(emailKey),
      loginIpLimiter.consume(req.ip),
    ]).catch(error => {
      if (!Number.isFinite(error?.msBeforeNext)) {
        logger.error("Login rate limiter unavailable", { error: error?.message });
        throw new AppError("Login is temporarily unavailable. Please try again shortly.", 503, "LOGIN_UNAVAILABLE");
      }
      const retryAfter = Math.max(1, Math.ceil(error.msBeforeNext / 1000));
      res.set("Retry-After", String(retryAfter));
      throw new AppError(
        `Too many login attempts. Try again in ${retryAfter} seconds.`,
        429,
        "RATE_LIMIT_EXCEEDED"
      );
    });

    const [, accounts] = await Promise.all([
      limitCheck,
      User.find({ email: { $in: [email, emailKey] } })
        .select("firstName lastName username email password avatar admin")
        .lean(),
    ]);
    const user = accounts.find(account => account.email === email) ?? accounts[0];
    if (!user) {
      throw new AppError("User not found", 404, "USER_NOT_FOUND");
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      throw new AppError("Invalid credentials", 400, "INVALID_CREDENTIALS");
    }

    await loginEmailLimiter.delete(emailKey).catch(() => {
      logger.warn("Could not reset the email login rate limiter");
    });

    const token = jwt.sign({ id: user._id }, getSessionKey(), { algorithm: "HS256", expiresIn: "6h" });

    res.cookie("auth_token", token, {
      ...sessionCookieOptions,
      maxAge: 6 * 60 * 60 * 1000, // 6 hours
    });
    const expiry = Date.now() + 6 * 60 * 60 * 1000;

    res.status(200).json({
      success: true,
      message: "Login successful",
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        email: user.email,
        avatar: user.avatar,
        admin: user.admin,
        tokenExpiry: expiry,
      },
    });
  } catch (error) {
    if (error.isOperational) {
      res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
    } else {
      logger.error("Login error", { email: req.body.email, error: error.message, stack: error.stack });
      res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
    }
  }
};

// Logout User
exports.logout = (req, res) => {
  try {
    res.clearCookie("auth_token", {
      ...sessionCookieOptions,
    });
    res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (error) {
    logger.error("Logout error", { error: error.message, stack: error.stack });
    res.status(500).json({ success: false, message: "Server error", code: "SERVER_ERROR" });
  }
};
