function isHttpsUrl(value) {
  if (typeof value !== "string" || /[\s\\]/.test(value.trim())) return false;
  if (!/^https:\/\//i.test(value.trim())) return false;

  try {
    const url = new URL(value.trim());
    return Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

module.exports = isHttpsUrl;
