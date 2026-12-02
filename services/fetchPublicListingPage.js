const dns = require("node:dns").promises;
const https = require("node:https");
const { BlockList } = require("node:net");
const { Readable } = require("node:stream");
const { canonicalUrl } = require("../config/listing-sources");

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
]) nonPublic.addSubnet(network, prefix, "ipv4");

async function fetchPublicListingPage(value, { signal } = {}) {
  const url = canonicalUrl(String(value));
  if (!url) throw new Error("Invalid public listing URL");
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      agent: false,
      family: 4,
      signal,
      headers: { Accept: "text/html" },
      lookup(host, options, callback) {
        dns.lookup(host, { all: true, family: 4 }).then(addresses => {
          if (!addresses.length || addresses.some(({ address }) => nonPublic.check(address, "ipv4"))) {
            callback(new Error("Listing host does not resolve exclusively to public IPv4 addresses"));
          } else if (options.all) {
            callback(null, addresses);
          } else {
            callback(null, addresses[0].address, 4);
          }
        }, callback);
      },
    }, response => {
      const status = response.statusCode;
      const contentType = response.headers["content-type"] || "";
      const ok = status >= 200 && status < 300;
      if (!ok || !contentType.includes("text/html")) response.destroy();
      resolve({ status, ok, headers: new Headers({ "content-type": contentType }),
        body: ok && contentType.includes("text/html") ? Readable.toWeb(response) : null });
    });
    request.on("error", reject);
  });
}

module.exports = { fetchPublicListingPage };
