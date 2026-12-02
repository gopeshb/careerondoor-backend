const express = require("express");
const router = express.Router();
const {
  getAllCompanyNamesAndIds,
  getAllNotVerifiedCompanies,
  getTopCompaniesByRating,
  getTopCompaniesBySalary,
  getTopCompaniesByJobSecurity,
  getTopCompaniesByWorkEnv,
  searchCompanies,
  deleteCompany, 
  verifyCompany,
  addCompany
} = require("../controllers/companyController");

const { protect, requireAdmin } = require("../middlewares/authMiddleware");
// Get a company by ID
router.get("/names-and-ids", getAllCompanyNamesAndIds);

router.get("/verify", protect, requireAdmin, getAllNotVerifiedCompanies);
// Get top 4 companies by average rating
router.get("/top/rating", getTopCompaniesByRating);

// Get top 4 companies by salary
router.get("/top/salary", getTopCompaniesBySalary);

// Get top 4 companies by job security
router.get("/top/job-security", getTopCompaniesByJobSecurity);

// Get top 4 companies by work environment
router.get("/top/work-environment", getTopCompaniesByWorkEnv);

// 🔍 Search for companies by name (New Route)
router.get("/", searchCompanies);

 // Delete a company by ID
router.delete("/:id", protect, requireAdmin, deleteCompany);
// update verify          
router.put("/verify/:id/", protect, requireAdmin, verifyCompany);

router.post("/",protect, addCompany);

module.exports = router;
