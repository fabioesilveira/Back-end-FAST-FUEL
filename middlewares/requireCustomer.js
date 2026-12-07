const requireCustomer = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            message: "Unauthorized",
        });
    }

    if (req.user.type === "admin") {
        return res.status(403).json({
            message: "Customer account only",
        });
    }

    return next();
};

module.exports = requireCustomer;