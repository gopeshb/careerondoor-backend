const express = require("express")
const router = express.Router()
const internshipController = require("../controllers/internship-controller")
const { protect, requireAdmin } = require("../middlewares/authMiddleware");


router.get("/", internshipController.getInternships)
router.post("/", protect, internshipController.createInternship)
router.get("/locations", internshipController.getLocations);
router.get("/verify", protect, requireAdmin, internshipController.getInternshipsForVerification);

router.patch("/:id/verify", protect, requireAdmin, internshipController.verifyInternship);

router.get("/:id", internshipController.getInternshipById)
router.delete("/:id", protect, requireAdmin, internshipController.deleteInternship)


module.exports = router

