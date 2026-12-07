import { Router } from "express";

export function createConfigRouter(config) {
  const router = Router();

  router.get("/", (_request, response) => {
    response.set("Cache-Control", "no-store").json({
      prix: config.price,
      mode: config.paymentMode,
      whatsapp: config.sellerWhatsApp
    });
  });

  return router;
}
