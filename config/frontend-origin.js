const frontendURL = new URL(process.env.FRONTEND_URL || "https://careerondoor.tech");

if (!["http:", "https:"].includes(frontendURL.protocol) || frontendURL.username || frontendURL.password) {
  throw new Error("FRONTEND_URL must be an HTTP or HTTPS URL without credentials");
}

module.exports = frontendURL.origin;
