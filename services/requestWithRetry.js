const retryable = new Set([408, 429, 500, 502, 503, 504]);

async function requestWithRetry(url, request, {
  label, fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), timeoutMs = 15000,
  readFailureReason, retryUnknownPermissionDenied = false,
}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, { ...request, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      // Keep transport errors out of logs. Provider URLs and headers may contain credentials.
    }
    if (response?.ok) return response;

    const status = response?.status;
    const inspectPermission = status === 403 && retryUnknownPermissionDenied && readFailureReason;
    const permissionReason = inspectPermission ? await readFailureReason(response).catch(() => undefined) : undefined;
    const retryPermission = inspectPermission && permissionReason === "PERMISSION_DENIED";
    const retryAfter = response?.headers.get("retry-after");
    const delay = retryAfter == null ? 500 * 2 ** attempt :
      /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
    if (attempt === 2 || (response && !retryable.has(status) && !retryPermission) || !Number.isFinite(delay) || delay > 5000) {
      const error = new Error(label + (status ? " failed (HTTP " + status + ")" : " connection failed"));
      error.status = status;
      if (inspectPermission) {
        error.providerReason = permissionReason;
      } else if (response && readFailureReason) {
        error.providerReason = await readFailureReason(response).catch(() => undefined);
      }
      if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {});
      throw error;
    }
    if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {});
    await sleep(delay);
  }
}

module.exports = { requestWithRetry };
