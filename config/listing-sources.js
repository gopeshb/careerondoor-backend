const isHttpsUrl = require("./https-url");

const nonPostingUrl = /^https:\/\/[^/?#]+\/?(?:[?#]|$)|^https:\/\/[^/?#]+\/(?:[^/?#]+\/)?(?:search(?:-jobs)?|job-search|careers|jobs)\/?(?:[?#]|$)|^https:\/\/(?:[^/?#]+\.)?instahyre\.com\/(?:[^/?#]*-jobs(?:-in-[^/?#]+)?|search)\/?(?:[?#]|$)|^https:\/\/(?:[^/?#]+\.)?remoterocketship\.com\/(?:country|regions?)\/|^https:\/\/(?:[^/?#]+\.)?indeed\.com\/(?:q-|jobs(?:[/?#]|$))|^https:\/\/(?:[^/?#]+\.)?glassdoor\.(?:co\.in|com)\/Job\//i;

function canonicalUrl(value) {
  if (!isHttpsUrl(value)) return null;
  const url = new URL(value);
  if (url.port || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(url.hostname) ||
      /\.(?:localhost|local|internal|lan|home|test|invalid)$/i.test(url.hostname)) return null;
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (/^utm_|^(gclid|fbclid)$/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url;
}

function approvedSource(url, sources) {
  return sources.find(source => {
    const prefix = source.pathPrefix.replace(/\/$/, "");
    return url.hostname === source.hostname &&
      (url.pathname === prefix || url.pathname.startsWith(prefix + "/"));
  });
}

function postingUrl(value) {
  const url = canonicalUrl(value);
  return url && !nonPostingUrl.test(url.href) ? url : null;
}

module.exports = { canonicalUrl, approvedSource, postingUrl, nonPostingUrl };
