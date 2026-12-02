const express = require("express");
const { getUsers, createUser,updateProfile } = require("../controllers/userController");
const { protect, requireAdmin } = require("../middlewares/authMiddleware");
const router = express.Router();

router.get("/", protect, requireAdmin, getUsers);
router.post("/", protect, requireAdmin, createUser);
router.put("/",protect,updateProfile)

module.exports = router;
