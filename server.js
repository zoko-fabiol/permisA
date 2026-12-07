import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./src/config.js";
import { createCommandRepository, createPool } from "./src/db.js";
import { createCommandesService } from "./src/services/commandes.js";
import { createLivraisonService } from "./src/services/livraison.js";
import { MySQLSessionStore } from "./src/services/mysql-session-store.js";
import { createSasPayClient } from "./src/services/saspay.js";
import { createApp } from "./src/app.js";

export { createApp };

export const app = createApp();

async function start() {
  const config = loadConfig();
  const pool = createPool(config);
  try {
    const connection = await pool.getConnection();
    connection.release();
  } catch (error) {
    await pool.end();
    throw new Error(`Connexion MySQL impossible : ${error.message}`);
  }

  const repository = createCommandRepository(pool);
  const saspay = config.paymentMode === "saspay" ? createSasPayClient(config) : null;
  const commandes = createCommandesService(repository, config, undefined, saspay);
  const sessionStore = new MySQLSessionStore(pool);
  await sessionStore.clearExpired();
  const sessionCleanup = setInterval(() => {
    sessionStore.clearExpired().catch(error => {
      console.error("Nettoyage des sessions expirées impossible :", error);
    });
  }, 60 * 60 * 1000);
  sessionCleanup.unref();
  const sourcePdf = await readFile(config.pdfPath);
  const livraison = await createLivraisonService(sourcePdf);
  const server = createApp({ config, commandes, livraison, repository, sessionStore, saspay }).listen(config.port, () => {
    console.log(`Site disponible sur le port ${config.port}.`);
  });

  const shutdown = () => {
    clearInterval(sessionCleanup);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch(error => {
    console.error("Démarrage impossible :", error.message);
    process.exitCode = 1;
  });
}
