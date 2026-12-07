import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const WINDOW_MS = 10 * 60 * 1000;

function tooManyRequests(message) {
  return (_request, response) => {
    response.status(429).json({ message });
  };
}

export const limiteParIp = rateLimit({
  windowMs: WINDOW_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooManyRequests("Trop de tentatives depuis cette connexion. Réessayez dans 10 minutes.")
});

export const limiteParTelephone = rateLimit({
  windowMs: WINDOW_MS,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: request => request.body?.telephone || ipKeyGenerator(request.ip),
  handler: tooManyRequests("Trop de tentatives pour ce numéro. Réessayez dans 10 minutes.")
});
