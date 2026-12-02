const isHttpsUrl = require("../config/https-url");
const Company = require("../models/Company");
const Review = require("../models/Review");


const literalRegex = (search) => Array.from(search, char =>
  ".*+?^$()[]{}|\\".includes(char) ? "\\" + char : char
).join("");

// Get a company by ID
exports.getAllCompanyNamesAndIds = async (req, res) => {
  try {
    const { search = "", page: rawPage = "1", limit: rawLimit = "100" } = req.query
    const page = Number(rawPage)
    const requestedLimit = Number(rawLimit)
    if (typeof search !== "string" || search.trim().length > 120 ||
        typeof rawPage !== "string" || typeof rawLimit !== "string" ||
        !Number.isSafeInteger(page) || page < 1 || page > 100000 ||
        !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      return res.status(400).json({ message: "Invalid company search or pagination" })
    }

    const limit = Math.min(requestedLimit, 100)
    const query = search.trim() ? { name: { $regex: literalRegex(search.trim()), $options: "i" } } : {}
    const [companies, total] = await Promise.all([
      Company.find(query, { _id: 1, name: 1 })
        .sort({ name: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Company.countDocuments(query),
    ])

    res.status(200).json({
      companies,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    })
  } catch (error) {
    console.error("Error fetching company names and IDs:", error)
    res.status(500).json({ message: "Server error", error: error.message })
  }
}



exports.getAllNotVerifiedCompanies = async (req, res) => {
  try {
    const companies = await Company.find(
      { verified: false }, // Only fetch unverified companies
      { reviews: 0 }       // Exclude the reviews array
    );

    res.status(200).json(companies);
  } catch (error) {
    console.error("Error fetching unverified companies:", error);
    res.status(500).json({ message: "Server error", error });
  }
};


// Get top 4 companies by average rating
exports.getTopCompaniesByRating = async (req, res) => {
  try {
    const companies = await Company.aggregate([
      { $match: { verified: true } }, // Only verified companies
      { $sort: { avgRating: -1, TotalReviews: -1 } }, // Sort by avgRating, then by TotalReviews
      { $limit: 4 }, // Limit to top 4 companies
      { 
        $project: { 
          _id: 1, 
          name: 1, 
          website: 1, 
          avgRating: 1, 
          TotalReviews: 1, 
          salary: 1, 
          workEnv: 1, 
          jobSec: 1 
        } 
      } // Project required fields
    ]);

    res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    res.json(companies);
  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
};



// Get top 4 companies by salary
exports.getTopCompaniesBySalary = async (req, res) => {
  try {
    const companies = await Company.aggregate([
      { $match: { verified: true } }, // Only include verified companies
      { $sort: { salary: -1,avgRating: -1,TotalReviews :-1 } },       // Sort by salary in descending order
      { $limit: 4 },                   // Limit to the top 4 companies
      { 
        $project: {                   // Project only required fields
          _id: 1,
          name: 1,
          website: 1,
          salary: 1,
          avgRating: 1,
          TotalReviews: 1,
          workEnv: 1,
          jobSec: 1
        } 
      }
    ]);

    res.status(200).json(companies);
  } catch (error) {
    console.error("Error fetching top companies by salary:", error);
    res.status(500).json({ message: "Server error", error });
  }
};


// Get top 4 companies by job security
exports.getTopCompaniesByJobSecurity = async (req, res) => {
  try {
    const companies = await Company.aggregate([
      { $match: { verified: true } }, // Only include verified companies
      { $sort: { jobSec: -1 ,avgRating: -1,TotalReviews :-1} },       // Sort by jobSec in descending order
      { $limit: 4 },                   // Limit to top 4 companies
      { 
        $project: {                   // Project only the required fields
          _id: 1,
          name: 1,
          website: 1,
          jobSec: 1,
          avgRating: 1,
          TotalReviews: 1,
          salary: 1,
          workEnv: 1
        }
      }
    ]);

    res.status(200).json(companies);
  } catch (error) {
    console.error("Error fetching top companies by job security:", error);
    res.status(500).json({ message: "Server error", error });
  }
};


// Get top 4 companies by work environment
exports.getTopCompaniesByWorkEnv = async (req, res) => {
  try {
    const companies = await Company.aggregate([
      { $match: { verified: true } }, // Only include verified companies
      { $sort: { workEnv: -1,avgRating: -1,TotalReviews :-1 } },       // Sort by workEnv in descending order
      { $limit: 4 },                   // Limit to top 4 companies
      { 
        $project: {                   // Project only required fields
          _id: 1,
          name: 1,
          website: 1,
          workEnv: 1,
          avgRating: 1,
          TotalReviews: 1,
          salary: 1,
          jobSec: 1
        }
      }
    ]);

    res.status(200).json(companies);
  } catch (error) {
    console.error("Error fetching top companies by work environment:", error);
    res.status(500).json({ message: "Server error", error });
  }
};


exports.searchCompanies = async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    if (!search || search.length > 120) {
      return res.status(400).json({ message: "Search query must contain 1 to 120 characters" });
    }

    const companies = await Company.find({
      name: { $regex: literalRegex(search), $options: "i" },
    }).limit(10);

    res.json(companies);
  } catch (error) {
    console.error("Error searching companies:", error);
    res.status(500).json({ message: "Server error" });
  }
};


// company delete kardo
exports.deleteCompany = async (req, res) => {
  try {
    const { id } = req.params;

    // Find the company and check if it exists
    const company = await Company.findById(id);
    if (!company) {
      return res.status(404).json({ message: "Company not found" });
    }

    // Delete all reviews referenced in the company's reviews array
    if (company.reviews.length > 0) {
      await Review.deleteMany({ _id: { $in: company.reviews } });
    }

    // Delete the company
    await Company.findByIdAndDelete(id);

    res.status(200).json({ message: "Company and associated reviews deleted successfully" });
  } catch (error) {
    console.error("Error deleting company:", error);
    res.status(500).json({ message: "Server error", error });
  }
};

// update verification of a company
exports.verifyCompany = async (req, res) => {
  try {
    const { id } = req.params;

    const updatedCompany = await Company.findByIdAndUpdate(
      id,
      { verified: true }, // Set verified to true
      { new: true } // Return updated document
    );

    if (!updatedCompany) {
      return res.status(404).json({ message: "Company not found" });
    }

    res.status(200).json({ message: "Company verified successfully", updatedCompany });
  } catch (error) {
    console.error("Error verifying company:", error);
    res.status(500).json({ message: "Server error", error });
  }
};

const extractCompanyNameFromUrl = (url) => {
  if (!url) return null;
  try {
    const parsedUrl = new URL(url.trim());
    const hostname = parsedUrl.hostname.replace(/^www\./, '').split('.')[0];
    return hostname.length > 0 ? hostname : null;
  } catch (error) {
    return url.trim(); // Fallback to raw URL if parsing fails
  }
};


exports.addCompany = async (req, res) => {
  try {
    const { companyName, companyWebsite } = req.body;

    // Input validation
    if (!companyName || !companyWebsite) {
      return res.status(400).json({ message: "Both companyName and companyWebsite are required" });
    }

    // Sanitize inputs
    const sanitizedName = companyName.trim();
    const sanitizedWebsite = companyWebsite.trim();
    if (sanitizedName.length === 0 || sanitizedWebsite.length === 0) {
      return res.status(400).json({ message: "Company name and website must not be empty after trimming" });
    }

    // Validate website as HTTPS
    if (!isHttpsUrl(sanitizedWebsite)) {
      return res.status(400).json({ message: "Website must be a valid HTTPS URL", example: "https://example.com" });
    }

    // Extract company name from website
    const urlDerivedName = extractCompanyNameFromUrl(sanitizedWebsite);

    // Check for existing company by name or URL-derived name
    const existingCompany = await Company.findOne({
      $or: [
        { name: { $regex: new RegExp(`^${sanitizedName}$`, 'i') } },
        urlDerivedName ? { name: { $regex: new RegExp(`^${urlDerivedName}$`, 'i') } } : null,
      ].filter(Boolean), // Filter out null conditions
    }).lean();

    if (existingCompany) {
      return res.status(409).json({ message: `Company already exists: ${existingCompany.name}` });
    }

    // Create new company
    const company = await Company.create({
      name: sanitizedName,
      website: sanitizedWebsite,
    });

    res.status(201).json({
      message: "Company created successfully",
      company: {
        id: company._id,
        name: company.name,
        website: company.website,
        createdAt: company.createdAt,
      },
    });
  } catch (error) {
    console.error("Error adding company:", error); // Basic logging for production
    res.status(500).json({ message: "Internal server error while creating company" });
  }
};