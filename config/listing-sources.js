const isHttpsUrl = require("./https-url");

const nonPostingUrl = /^https:\/\/[^/?#]+\/?(?:[?#]|$)|^https:\/\/[^/?#]+\/(?:[^/?#]+\/)?(?:search(?:-jobs)?|job-search|careers|jobs)\/?(?:[?#]|$)|^https:\/\/(?:[^/?#]+\.)?instahyre\.com\/(?:[^/?#]*-jobs(?:-in-[^/?#]+)?|search)\/?(?:[?#]|$)|^https:\/\/(?:[^/?#]+\.)?remoterocketship\.com\/(?:country|regions?)\/|^https:\/\/(?:[^/?#]+\.)?indeed\.com\/(?:q-|jobs(?:[/?#]|$))|^https:\/\/(?:[^/?#]+\.)?glassdoor\.(?:co\.in|com)\/Job\//i;

const thirdPartyUrl = /^https:\/\/(?:[^/?#]+\.)?(?:instahyre\.com|remoterocketship\.com|indeed\.com|linkedin\.com|glassdoor\.(?:co\.in|com)|naukri\.com|foundit\.in|hirist\.tech|jooble\.org|talent\.com|cutshort\.io|wellfound\.com|shine\.com|himalayas\.app|apna\.co)(?=[/?#]|$)/i;
const jobDetailPatterns = [
  /^https:\/\/jobs\.apple\.com\/[\w-]+\/details\/\d+(?:[/?#]|$)/i,
  /^https:\/\/www\.amazon\.jobs\/[\w-]+\/jobs\/\d+(?:[/?#]|$)/i,
  /^https:\/\/www\.google\.com\/about\/careers\/applications\/jobs\/results\/\d+(?:[-/?#]|$)/i,
  /^https:\/\/(?:job-)?boards\.(?:eu\.)?greenhouse\.io\/[\w-]+\/jobs\/\d+(?:[/?#]|$)/i,
  /^https:\/\/jobs\.(?:(?:eu\.)?lever\.co|ashbyhq\.com)\/[\w-]+\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:[/?#]|$)/i,
  /^https:\/\/[\w.-]+\.myworkdayjobs\.com\/(?:[\w-]+\/){0,2}job\/.+_[\w-]+/i,
  /^https:\/\/jobs\.smartrecruiters\.com\/[\w-]+\/\d+(?:[-/?#]|$)/i,
  /^https:\/\/jobs\.workable\.com\/view\/[a-z\d]{16,}(?:[/?#]|$)/i,
];

function recognizedJobDetail(url) {
  return jobDetailPatterns.some(pattern => pattern.test(url.href));
}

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
  return url && !nonPostingUrl.test(url.href) && !thirdPartyUrl.test(url.href) ? url : null;
}

module.exports = { canonicalUrl, approvedSource, postingUrl, nonPostingUrl, thirdPartyUrl, recognizedJobDetail };
