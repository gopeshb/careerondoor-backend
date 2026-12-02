const { createHash } = require("node:crypto");
const Job = require("../models/Job");
const Internship = require("../models/Internship");
const Company = require("../models/Company");
const { canonicalUrl, approvedSource } = require("../config/listing-sources");

const fiveDays = 5 * 24 * 60 * 60 * 1000;
const listingModels = new Map([["job", Job], ["internship", Internship]]);

const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
function skills(values) {
  return Array.isArray(values) ? [...new Set(values.map(value => text(value, 80)).filter(Boolean))].slice(0, 50) : [];
}

function parseDeadline(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(value + "T00:00:00.000Z");
  if (isNaN(day) || day.toISOString().slice(0, 10) !== value) return null;
  return new Date(value + "T23:59:59.999+05:30");
}

async function saveListingBatch({ listings, dryRun, sources = [], now = new Date() }) {
  const result = { dryRun, inserted: 0, updated: 0, rejected: [] };
  const employers = new Map();

  for (const [index, item] of listings.entries()) {
    const reject = reason => result.rejected.push({ index, reason });
    const model = listingModels.get(item?.type);
    const role = text(item?.title, 180);
    const company = text(item?.company, 180);
    const sourceUrl = canonicalUrl(item?.sourceUrl);
    const applyUrl = canonicalUrl(item?.applyUrl);
    const source = sourceUrl && approvedSource(sourceUrl, sources);
    const sourceKey = sourceUrl && "web:" + createHash("sha256").update(sourceUrl.href).digest("hex");
    const description = text(item?.description, 250);
    if (!model || !role || !company || !sourceKey || !description ||
        !applyUrl || applyUrl.hostname !== sourceUrl.hostname ||
        (sources.length && (!source || source.company !== company || approvedSource(applyUrl, sources) !== source))) {
      reject("Invalid listing fields");
      continue;
    }

    const deadline = parseDeadline(item.deadline);
    if (item.deadline != null && !deadline) {
      reject("Invalid employer deadline");
      continue;
    }
    if (deadline && deadline <= now) {
      reject("Employer deadline has passed");
      continue;
    }

    const employerKey = sources.length ? company : company.toLowerCase();
    if (!employers.has(employerKey)) {
      let employer;
      if (sources.length) {
        employer = await Company.findOne({ name: company, verified: true }).select("_id").lean();
      } else if (!dryRun) {
        const findOrCreate = () => Company.findOneAndUpdate({ name: company }, {
          $setOnInsert: { name: company, verified: false },
        }, { upsert: true, new: true, collation: { locale: "en", strength: 2 } }).select("_id").lean();
        try {
          employer = await findOrCreate();
        } catch (error) {
          if (error.code !== 11000) throw error;
          employer = await findOrCreate();
        }
      }
      employers.set(employerKey, employer);
    }
    const employer = employers.get(employerKey);
    if (!employer && sources.length) {
      reject("Company is not registered and verified");
      continue;
    }

    const fields = {
      role, description, companyId: employer?._id, country: "India",
      cities: skills(item.cities), remote: item.remote === true,
      sourceUrl: sourceUrl.href, applylink: applyUrl.href,
      skills_required: skills(item.requiredSkills), preferredSkills: skills(item.preferredSkills),
      ...(deadline ? { applicationDeadline: deadline } : {}), verified: true, lastVerifiedAt: now,
    };
    if (model === Job) fields.min_experience = Number.isInteger(item.minExperience) && item.minExperience >= 0 ? item.minExperience : null;
    if (model === Internship) fields.duration = Number.isInteger(item.duration) && item.duration > 0 ? item.duration : null;

    const filter = { sourceKey };
    if (dryRun) {
      if (await model.exists(filter)) result.updated++;
      else result.inserted++;
      continue;
    }

    const operation = () => model.updateOne(filter, {
      $set: fields,
      $setOnInsert: { sourceKey, firstSeenAt: now, expiresAt: new Date(now.getTime() + fiveDays), ...(!deadline ? { applicationDeadline: null } : {}) },
    }, { upsert: true, runValidators: true, setDefaultsOnInsert: false });
    let write;
    try {
      write = await operation();
    } catch (error) {
      if (error.code !== 11000) throw error;
      write = await operation();
    }
    if (write.upsertedCount) result.inserted++;
    else result.updated++;
  }
  return result;
}

module.exports = { saveListingBatch };
