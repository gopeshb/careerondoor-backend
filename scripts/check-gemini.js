require("dotenv").config({ quiet: true });
const { extractListing } = require("../services/geminiListing");

const fixture = [
  "Example Software has an open Associate Software Engineer position in Bengaluru, India.",
  "This full-time role welcomes applicants with zero to two years of experience.",
  "Required skills: JavaScript, HTTP APIs and SQL. Apply on the Example Software careers page.",
].join(" ");

async function main() {
  const result = await extractListing(fixture, { instruction: "Accept active early-career software jobs." });
  if (result.status !== "eligible" || result.type !== "job" || !result.requiredSkills.length || result.deadline !== null) {
    throw new Error("Gemini did not extract the expected fields from the synthetic posting");
  }
  console.log("Gemini connectivity and structured extraction passed");
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
