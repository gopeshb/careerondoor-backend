const { runListingsSync } = require("../services/runListingsSync");

if (require.main === module) {
  require("dotenv").config();
  runListingsSync({ dryRun: !process.argv.includes("--publish") })
    .then(result => {
      console.log(JSON.stringify(result, null, 2));
      if (result.failedBatches.length) process.exitCode = 1;
    })
    .catch(error => {
      console.error("Listing sync failed:", error.message);
      process.exitCode = 1;
    });
}

module.exports = { runListingsSync };
