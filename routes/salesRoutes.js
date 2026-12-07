const express = require("express");

const {
  getAllSalesController,
  getSaleByIdController,
  quoteSalesController,
  createSaleController,
  trackSaleController,
  updateSaleStatusController,
  confirmSaleReceivedController,
  getMyOrdersController,
  claimSaleController,
} = require("../controllers/salesController");

const authMiddleware = require("../middlewares/authMiddleware");
const requireAdmin = require("../middlewares/requireAdmin");
const requireCustomer = require("../middlewares/requireCustomer");
const optionalAuth = require("../middlewares/optionalAuth");

const router = express.Router();

// Public
router.post("/quote", quoteSalesController);
router.post("/track", trackSaleController);
router.post(
  "/",
  optionalAuth,
  createSaleController
);

// Logged user
router.get("/my-orders", authMiddleware, requireCustomer, getMyOrdersController);
router.patch("/:orderCode/claim", authMiddleware, requireCustomer, claimSaleController);

// Customer
router.patch(
    "/:id/confirm-received",
    optionalAuth,
    confirmSaleReceivedController
);

// Admin only
router.get("/", authMiddleware, requireAdmin, getAllSalesController);
router.get("/:id", authMiddleware, requireAdmin, getSaleByIdController);
router.patch("/:id/status", authMiddleware, requireAdmin, updateSaleStatusController);

module.exports = router;