import { Router } from "express";

export function createConfigRouter(config) {
  const router = Router();

  router.get("/", (_request, response) => {
    response.set("Cache-Control", "no-store").json({
      prix: config.price,
      mode: config.paymentMode,
      methode: config.paymentMode === "saspay" ? config.saspay?.method || "softpay" : null,
      whatsapp: config.sellerWhatsApp,
      simulation: config.simulation === true
    });
  });

  return router;
}
