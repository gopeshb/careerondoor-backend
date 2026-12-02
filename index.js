const express = require("express");
const { performance } = require("node:perf_hooks");
require("dotenv").config();
const cors = require("cors");
const morgan = require("morgan");
const connectDB = require("./config/db");
const frontendOrigin = require("./config/frontend-origin");
const userRoutes = require("./routes/userRoutes");
const errorHandler = require("./middlewares/errorHandler");
const reviewRoutes = require("./routes/reviewRoutes");
const authRoutes = require("./routes/authRoutes");
const companyRoutes = require("./routes/companyRoutes");
const cookieParser = require("cookie-parser");
const jobRoutes = require("./routes/jobRoutes");
const internshipRoutes = require("./routes/internshipRoutes");

const allowedOrigins = [
  frontendOrigin,
  "https://careerondoor.tech",
  "https://www.careerondoor.tech",
  "https://careerondoor.vercel.app",
  /^https:\/\/careerondoor-[a-z0-9-]+-gopesh-bhatias-projects\.vercel\.app$/,
  "http://localhost:3000",
  "http://127.0.0.1:3000"
];

const app = express();
app.disable("x-powered-by");

app.use((req, res, next) => {
  const start = performance.now();
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    res.append("Server-Timing", `app;dur=${(performance.now() - start).toFixed(1)}`);
    return writeHead.apply(this, args);
  };
  next();
});

if (process.env.TRUST_PROXY) {
  app.set("trust proxy", process.env.TRUST_PROXY);
}

app.use((req, res, next) => {
  const origin = req.get("Origin");
  const safeMethod = ["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (!safeMethod && origin && !allowedOrigins.some((allowed) =>
    typeof allowed === "string" ? origin === allowed : allowed.test(origin)
  )) {
    return res.status(403).json({ message: "Request origin is not allowed" });
  }
  res.set("X-Content-Type-Options", "nosniff");
  next();
});


app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    exposedHeaders: ["Retry-After", "Server-Timing"],
  })
);

app.use(express.json());
app.use(morgan("dev"));
app.use(cookieParser());

app.get("/", (req, res) => {
  res.send("API is running...");
});

// Routes
app.use("/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/companies", companyRoutes);
app.use("/api/internal/listings/import", require("./routes/listingImportRoutes"));
app.use("/api/internal/listings/sync", require("./routes/listingSyncRoutes"));
app.use("/api/jobs", jobRoutes);
app.use("/api/internships", internshipRoutes);

// Error handling middleware
app.use(errorHandler);

// Start Server
if (require.main === module) {
  const port = process.env.PORT || 5001;
  connectDB().then(() => {
    app.listen(port, () => console.log(`Server listening on port ${port}`));
  });
}

module.exports = app;
