const {
    findAllSales,
    findSaleById,
    findProductsForTotalsByIds,
    findProductsForSnapshotByIds,
    findSaleByOrderCode,
    createSale,
    findSaleStatusById,
    findSaleForConfirmation,
    markSaleInProgress,
    markSaleSent,
    markSaleCompleted,
    trackSaleByCodeAndEmail,
    findMyOrders,
    findGuestSaleForClaim,
    claimSaleByOrderCode,
} = require("../models/salesModel");

const {
    parseSaleRow,
    normalizeItems,
    round2,
    genOrderCode,
    genPaymentRef,
} = require("../utils/sales");

const {
    getPaymentIntent,
} = require("./paymentService");

const { sendOrderConfirmationEmail } = require("./emailService");

const VALID_STATUS = new Set([
    "received",
    "in_progress",
    "sent",
    "completed",
]);

const VALID_PAYMENT_METHOD = new Set([
    "card",
    "apple_pay",
    "google_pay",
    "cash",
]);


const TAX_RATE = 0.09;
const DELIVERY_FEE = 9.99;
const FREE_DELIVERY_THRESHOLD = 30.0;



async function calcTotalsFromDb(itemsNorm) {
    if (!itemsNorm || itemsNorm.length === 0) {
        return {
            subtotal: 0,
            discount: 0,
            tax: 0,
            delivery_fee: 0,
            total: 0,
            sets: 0,
            burgerCount: 0,
            sideCount: 0,
            beverageCount: 0,
        };
    }

    const ids = [
        ...new Set(
            itemsNorm.map((x) => x.id)
        ),
    ];

    const rows =
        await findProductsForTotalsByIds(ids);

    const byId = new Map(
        rows.map((p) => [
            String(p.id),
            p,
        ])
    );

    const missing = ids.filter(
        (id) => !byId.has(String(id))
    );

    if (missing.length) {
        const err = new Error(
            `Missing products: ${missing.join(", ")}`
        );

        err.statusCode = 400;

        throw err;
    }

    let subtotal = 0;
    let burgerCount = 0;
    let sideCount = 0;
    let beverageCount = 0;

    for (const it of itemsNorm) {
        const p = byId.get(
            String(it.id)
        );

        const price =
            Number(p.price || 0);

        const qty = it.qty;

        subtotal += price * qty;

        const cat = String(
            p.category || ""
        ).toLowerCase();

        if (cat === "sandwiches") {
            burgerCount += qty;
        }

        else if (cat === "sides") {
            sideCount += qty;
        }

        else if (cat === "beverages") {
            beverageCount += qty;
        }
    }


    subtotal = round2(subtotal);

    const sets = Math.min(
        burgerCount,
        sideCount,
        beverageCount
    );

    const discount =
        round2(sets * 2);

    const taxableBase =
        Math.max(
            0,
            subtotal - discount
        );

    const tax =
        round2(
            taxableBase * TAX_RATE
        );

    const delivery_fee =
        taxableBase >= FREE_DELIVERY_THRESHOLD
            ? 0
            : DELIVERY_FEE;

    const total =
        round2(
            taxableBase +
            tax +
            delivery_fee
        );


    return {
        subtotal,
        discount,
        tax,
        delivery_fee:
            round2(delivery_fee),
        total,
        sets,
        burgerCount,
        sideCount,
        beverageCount,
    };
}

async function buildItemsSnapshot(itemsNorm) {
    if (
        !itemsNorm ||
        itemsNorm.length === 0
    ) {
        return [];
    }

    const ids = [
        ...new Set(
            itemsNorm.map((x) => x.id)
        ),
    ];

    const rows =
        await findProductsForSnapshotByIds(
            ids
        );

    const byId = new Map(
        rows.map((p) => [
            String(p.id),
            p,
        ])
    );

    return itemsNorm.map((it) => {
        const p = byId.get(
            String(it.id)
        );

        return {
            id: String(it.id),
            name: p?.name ?? "Item",
            price:
                Number(p?.price ?? 0),
            category:
                p?.category ?? null,
            image:
                p?.image ?? null,
            qty: it.qty,
        };
    });
}


async function quoteSalesService(items) {
    if (!items) {
        return {
            msg: "items is required",
            status: 400,
        };
    }

    const itemsNorm =
        normalizeItems(items);

    if (!itemsNorm) {
        return {
            msg: "items must be an array",
            status: 400,
        };
    }

    if (itemsNorm.length === 0) {
        return {
            msg: "items cannot be empty",
            status: 400,
        };
    }

    const breakdown =
        await calcTotalsFromDb(
            itemsNorm
        );

    return {
        ...breakdown,

        rules: {
            tax_rate:
                TAX_RATE,

            delivery_fee:
                DELIVERY_FEE,

            free_delivery_threshold:
                FREE_DELIVERY_THRESHOLD,
        },
    };
}



async function createSaleService(payload) {
    const {
        user_id = null,
        customer_name = null,
        customer_email = null,
        items,
        payment_method = "card",
        payment_ref = null,
        delivery_address = null,
    } = payload;


    /*
        Validate items
    */

    if (!items) {
        return {
            msg: "items is required",
            status: 400,
        };
    }

    const itemsNorm =
        normalizeItems(items);

    if (!itemsNorm) {
        return {
            msg: "items must be an array",
            status: 400,
        };
    }

    if (itemsNorm.length === 0) {
        return {
            msg: "items cannot be empty",
            status: 400,
        };
    }


    /*
        Calculate order using DB prices
    */

    const breakdown =
        await calcTotalsFromDb(
            itemsNorm
        );

    const itemsSnapshot =
        await buildItemsSnapshot(
            itemsNorm
        );


    /*
        Validate payment method
    */

    const payMethod =
        VALID_PAYMENT_METHOD.has(
            payment_method
        )
            ? payment_method
            : "card";


    /*
        Verify Stripe payment
    */

    let payment_status = "pending";
    let finalPaymentRef = null;


    if (payMethod === "cash") {
        payment_status = "pending";

        finalPaymentRef =
            genPaymentRef();
    }

    else {
        if (!payment_ref) {
            return {
                msg: "payment_ref is required for card payments",
                status: 400,
            };
        }

        let paymentIntent;

        try {
            paymentIntent =
                await getPaymentIntent(
                    payment_ref
                );
        }

        catch (error) {
            console.error(
                "Stripe PaymentIntent lookup failed:",
                error
            );

            return {
                msg: "Invalid Stripe payment reference",
                status: 400,
            };
        }


        /*
            Payment must have succeeded
        */

        if (
            paymentIntent.status !==
            "succeeded"
        ) {
            return {
                msg: "Payment has not been completed",
                status: 400,
            };
        }


        /*
            Compare Stripe amount
            against server-calculated total
        */

        const expectedAmount =
            Math.round(
                breakdown.total * 100
            );

        if (
            paymentIntent.amount !==
            expectedAmount
        ) {
            return {
                msg: "Payment amount does not match order total",
                status: 400,
            };
        }


        /*
            Optional extra currency check
        */

        if (
            paymentIntent.currency !==
            "usd"
        ) {
            return {
                msg: "Invalid payment currency",
                status: 400,
            };
        }


        payment_status =
            "approved";

        finalPaymentRef =
            paymentIntent.id;
    }


    /*
        Generate unique order code
    */

    let order_code = null;

    for (
        let i = 0;
        i < 8;
        i++
    ) {
        const code =
            genOrderCode();

        const existing =
            await findSaleByOrderCode(
                code
            );

        if (
            existing.length === 0
        ) {
            order_code = code;
            break;
        }
    }

    if (!order_code) {
        return {
            msg: "Failed to generate order code",
            status: 500,
        };
    }


    /*
        Save sale
    */

    const saleData = {
        order_code,

        user_id,

        customer_name,

        customer_email,

        delivery_address:
            delivery_address
                ? JSON.stringify(
                    delivery_address
                )
                : null,

        payment_method:
            payMethod,

        payment_status,

        payment_ref:
            finalPaymentRef,

        items:
            JSON.stringify(
                itemsNorm
            ),

        items_snapshot:
            JSON.stringify(
                itemsSnapshot
            ),

        subtotal:
            breakdown.subtotal,

        discount:
            breakdown.discount,

        tax:
            breakdown.tax,

        delivery_fee:
            breakdown.delivery_fee,

        total:
            breakdown.total,

        tax_rate:
            TAX_RATE,

        delivery_fee_base:
            DELIVERY_FEE,

        free_delivery_threshold:
            FREE_DELIVERY_THRESHOLD,
    };


    const result = await createSale(saleData);

    const createdSale = {
        id: result.insertId,
        order_code,
        status: "received",
        delivery_address: delivery_address ?? null,
        payment_method: payMethod,
        payment_status,
        payment_ref: finalPaymentRef,
        items: itemsNorm,
        items_snapshot: itemsSnapshot,
        ...breakdown,
        rules: {
            tax_rate: TAX_RATE,
            delivery_fee: DELIVERY_FEE,
            free_delivery_threshold: FREE_DELIVERY_THRESHOLD,
        },
    };

    if (customer_email) {
        try {
            await sendOrderConfirmationEmail({
                customerName: customer_name,
                customerEmail: customer_email,
                orderCode: order_code,
                deliveryAddress: delivery_address,
                items: itemsSnapshot,
                subtotal: breakdown.subtotal,
                discount: breakdown.discount,
                tax: breakdown.tax,
                deliveryFee: breakdown.delivery_fee,
                total: breakdown.total,
            });
        } catch (emailError) {
            console.error("Order confirmation email failed:", emailError);
        }
    }

    return createdSale;
}



async function trackSaleService(payload) {
    const order_code =
        String(
            payload?.order_code || ""
        ).trim();

    const email =
        String(
            payload?.email || ""
        )
            .trim()
            .toLowerCase();


    if (
        !order_code ||
        !email
    ) {
        return {
            msg: "order_code and email are required",
            status: 400,
        };
    }


    const rows =
        await trackSaleByCodeAndEmail(
            order_code,
            email
        );


    if (!rows.length) {
        return {
            msg: "Order not found",
            status: 404,
        };
    }


    return parseSaleRow(
        rows[0]
    );
}



async function getMyOrdersService(
    userId,
    query
) {
    const {
        status,
        order_code,
    } = query;


    let statusList = [];


    if (status) {
        const raw =
            String(status).trim();

        const parts =
            raw
                .split(",")
                .map(
                    (s) =>
                        s.trim()
                )
                .filter(Boolean);


        for (const s of parts) {
            if (
                !VALID_STATUS.has(s)
            ) {
                return {
                    msg:
                        `Invalid status: ${s}`,
                    status: 400,
                };
            }
        }


        statusList = parts;
    }


    const rows =
        await findMyOrders({
            userId,
            statusList,
            order_code,
        });


    return rows.map(
        parseSaleRow
    );
}



async function getAllSalesService(
    query
) {
    const {
        status,
        user_id,
        order_code,
        email,
    } = query;


    let statusList = [];


    if (status) {
        const raw =
            String(status).trim();

        const parts =
            raw
                .split(",")
                .map(
                    (s) =>
                        s.trim()
                )
                .filter(Boolean);


        for (const s of parts) {
            if (
                !VALID_STATUS.has(s)
            ) {
                return {
                    msg:
                        `Invalid status: ${s}`,
                    status: 400,
                };
            }
        }


        statusList = parts;
    }


    const rows =
        await findAllSales({
            statusList,
            user_id,
            order_code,
            email,
        });


    return rows.map(
        parseSaleRow
    );
}



async function getSaleByIdService(id) {
    const rows =
        await findSaleById(id);


    if (
        !rows ||
        rows.length === 0
    ) {
        return {
            msg: "Sale not found",
            status: 404,
        };
    }


    return parseSaleRow(
        rows[0]
    );
}



async function updateSaleStatusService(
    id,
    newStatus
) {
    if (!newStatus) {
        return {
            msg: "status is required",
            status: 400,
        };
    }


    if (
        !VALID_STATUS.has(
            newStatus
        )
    ) {
        return {
            msg: "Invalid status",
            status: 400,
        };
    }


    const rows =
        await findSaleStatusById(
            id
        );


    if (
        !rows ||
        rows.length === 0
    ) {
        return {
            msg: "Order not found",
            status: 404,
        };
    }


    const current =
        rows[0].status;


    const allowed =
        (
            current === "received" &&
            newStatus === "in_progress"
        ) ||
        (
            current === "in_progress" &&
            newStatus === "sent"
        );


    if (!allowed) {
        return {
            msg:
                `Invalid transition: ${current} -> ${newStatus}`,
            status: 400,
        };
    }


    if (
        newStatus ===
        "in_progress"
    ) {
        await markSaleInProgress(
            id
        );
    }


    if (
        newStatus ===
        "sent"
    ) {
        await markSaleSent(
            id
        );
    }


    return {
        ok: true,
    };
}



async function confirmSaleReceivedService(
    id,
    user,
    guestEmail
) {
    const rows =
        await findSaleForConfirmation(
            id
        );

    if (
        !rows ||
        rows.length === 0
    ) {
        return {
            msg: "Order not found",
            status: 404,
        };
    }

    const sale = rows[0];

    if (
        sale.status !==
        "sent"
    ) {
        return {
            msg: "Order is not marked as sent yet",
            status: 400,
        };
    }

    if (user?.type === "admin") {
        return {
            msg: "Customer account only",
            status: 403,
        };
    }

    if (user) {
        if (
            String(sale.user_id) !==
            String(user.id)
        ) {
            return {
                msg: "You cannot confirm this order",
                status: 403,
            };
        }
    } else {
        if (sale.user_id) {
            return {
                msg: "Sign in to confirm this order",
                status: 401,
            };
        }

        const orderEmail = String(
            sale.customer_email || ""
        )
            .trim()
            .toLowerCase();

        const providedEmail = String(
            guestEmail || ""
        )
            .trim()
            .toLowerCase();

        if (
            !providedEmail ||
            providedEmail !== orderEmail
        ) {
            return {
                msg: "Order email does not match",
                status: 403,
            };
        }
    }

    await markSaleCompleted(
        id
    );

    return {
        ok: true,
    };
}


async function claimSaleService(orderCode, user) {
    const code = String(orderCode || "").trim();

    const userId = user?.id;

    const userEmail = String(
        user?.email || ""
    )
        .trim()
        .toLowerCase();

    if (!code) {
        return {
            msg: "Order code is required",
            status: 400,
        };
    }

    if (!userId || !userEmail) {
        return {
            msg: "Unauthorized",
            status: 401,
        };
    }

    const rows =
        await findGuestSaleForClaim(code);

    if (!rows || rows.length === 0) {
        return {
            msg: "Order not found",
            status: 404,
        };
    }

    const sale = rows[0];

    if (sale.user_id) {
        if (
            String(sale.user_id) ===
            String(userId)
        ) {
            return {
                msg: "Order is already linked to your account",
                status: 409,
            };
        }

        return {
            msg: "Order is already linked to another account",
            status: 403,
        };
    }

    const orderEmail = String(
        sale.customer_email || ""
    )
        .trim()
        .toLowerCase();

    if (orderEmail !== userEmail) {
        return {
            msg: "Order email does not match your account email",
            status: 403,
        };
    }

    const result =
        await claimSaleByOrderCode(
            code,
            userId
        );

    if (!result.affectedRows) {
        return {
            msg: "Unable to add order to your account",
            status: 409,
        };
    }

    return {
        ok: true,
        msg: "Order added to your account successfully",
        order_code: code,
    };
}


module.exports = {
    quoteSalesService,
    createSaleService,
    trackSaleService,
    getMyOrdersService,
    getAllSalesService,
    getSaleByIdService,
    updateSaleStatusService,
    confirmSaleReceivedService,
    calcTotalsFromDb,
    claimSaleService,
};