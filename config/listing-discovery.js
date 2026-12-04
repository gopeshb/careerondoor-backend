const internshipTarget = 0;
const openSearchTerms = 'careers "apply" -site:linkedin.com -site:indeed.com -site:glassdoor.com -site:instahyre.com -site:remoterocketship.com -site:naukri.com';

function createDiscoveryStrategy({ type, target, focuses, query, instruction, reserveCredits = 0 }) {
  return {
    target,
    instruction,
    searchQueries(sites) {
      return focuses.map((focus, index) => {
        const start = sites.length ? (index * 5) % sites.length : 0;
        const group = sites.concat(sites).slice(start, start + Math.min(5, sites.length));
        const scope = group.length > 1 ? "(" + group.join(" OR ") + ")" : group[0];
        return [scope, query, focus, !scope && openSearchTerms].filter(Boolean).join(" ");
      });
    },
    fallbackQuery: query + " India",
    canScrape(remainingCredits) {
      return remainingCredits === undefined || remainingCredits > reserveCredits;
    },
    accepts(extraction) {
      return extraction.type === type;
    },
  };
}

const discovery = {
  job: createDiscoveryStrategy({
    type: "job",
    target: 25,
    reserveCredits: internshipTarget,
    focuses: ["India Noida Delhi Gurugram", "India remote", "India Bengaluru Hyderabad Pune"],
    query: "junior software engineer jobs entry level",
    instruction: "Accept full-time early-career software jobs. Reject internships and roles requiring more than two years.",
  }),
  internship: createDiscoveryStrategy({
    type: "internship",
    target: internshipTarget,
    focuses: ["India Noida Delhi Gurugram remote", "India Bengaluru Hyderabad Pune"],
    query: "software engineering internships intern",
    instruction: "Accept only explicitly advertised software internships. Reject full-time jobs.",
  }),
};

module.exports = discovery;
