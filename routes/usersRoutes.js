const express = require("express");
const authMiddleware = require("../middlewares/authMiddleware");
const requireAdmin = require("../middlewares/requireAdmin");
const requireCustomer = require("../middlewares/requireCustomer");
const {
    postUserController,
    verifyUserEmailController,
    resendEmailVerificationController,
    forgotPasswordController,
    resetPasswordController,
    postUserLoginController,
    getAdminUsersController,
    getNormalUsersController,
    getUserByIdController,
    removeOwnUserController,
    adminUpdateUserPasswordController,
    checkUserEmailController,
} = require("../controllers/userController");

const router = express.Router();

// Admin list
router.get("/admin", authMiddleware, requireAdmin, getAdminUsersController);

// Normal users list
router.get("/", authMiddleware, requireAdmin, getNormalUsersController);

// Register
router.post("/register", postUserController);

// Login
router.post("/login", postUserLoginController);

// Delete own account (logged user)
router.delete(
    "/removeUser",
    authMiddleware,
    requireCustomer,
    removeOwnUserController
);

// Verify email
router.get("/verify-email", verifyUserEmailController);

// Resend verification email
router.post(
    "/resend-verification",
    resendEmailVerificationController
);

// Forgot password
router.post(
    "/forgot-password",
    forgotPasswordController
);

// Reset password
router.post(
    "/reset-password",
    resetPasswordController
);

// Check if email belongs to an existing account
router.post("/check-email", checkUserEmailController);

// Get user by id
router.get("/:id", authMiddleware, getUserByIdController);

// Update Password (adminOnly)
router.put("/:id/password", authMiddleware, requireAdmin, adminUpdateUserPasswordController);

module.exports = router;