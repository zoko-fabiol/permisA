/* =====================================================================
   CONFIGURATION DE LA PAGE DE VENTE
   ---------------------------------------------------------------------
   C'est le seul fichier à modifier pour adapter la page.
   ⚠ Ne mettez JAMAIS de clé secrète ici : ce fichier est lisible par
   tous les visiteurs. Les clés SasPay restent sur votre serveur.
   ===================================================================== */
window.CONFIG = {

  /* --- Produit -------------------------------------------------------- */
  produit: {
    titre: "Permis A moto au Cameroun",
    sousTitre: "Guide complet illustré et 80 QCM corrigés",
    prix: 1000,              // prix en FCFA, remplacé par PRIX_FCFA du serveur
    prixBarre: null,         // ex. 3000 pour afficher un ancien prix barré, sinon null
    devise: "FCFA",
    pages: 70
  },

  /* --- Vendeur -------------------------------------------------------- */
  vendeur: {
    nom: "Clauseph-Sorel Wandji",
    whatsapp: "237694116078"
  },

  /* --- Paiement ------------------------------------------------------- */
  paiement: {
    /* "demo"   : paiement FACTICE. Aucun argent ne circule.
                  Astuce de test : un numéro qui finit par 0 simule un refus,
                  un numéro qui finit par 9 simule une expiration.
       "saspay" : vrai paiement via votre serveur (voir la section saspay). */
    mode: "demo",

    demo: {
      delaiConfirmation: 6,              // secondes avant la réponse simulée
      lienTelechargement: "#telechargement-demo"
    },

    saspay: {
      /* Adresses de VOTRE serveur (pas celles de SasPay).
         Votre serveur appelle l'API SasPay avec la clé secrète,
         puis répond à la page au format décrit dans js/paiement.js. */
      urlInitier: "/api/paiement/initier",   // POST
      urlStatut:  "/api/paiement/statut",    // GET ?reference=...
      intervalleVerification: 4,             // secondes entre deux vérifications
      delaiMaximum: 180                      // secondes avant d'abandonner l'attente
    },

    operateurs: [
      { id: "mtn",    nom: "MTN Mobile Money", court: "MTN MoMo", couleur: "#FFCC00", texte: "#1a1a1a" },
      { id: "orange", nom: "Orange Money",     court: "Orange Money",     couleur: "#FF7900", texte: "#ffffff" }
    ]
  }
};

window.CONFIG_READY = fetch("/api/config", { headers: { "Accept": "application/json" } })
  .then(response => {
    if (!response.ok) throw new Error("Configuration de paiement indisponible.");
    return response.json();
  })
  .then(serverConfig => {
    if (!Number.isSafeInteger(serverConfig.prix) || !["demo", "saspay"].includes(serverConfig.mode)) {
      throw new Error("Configuration de paiement invalide.");
    }
    window.CONFIG.produit.prix = serverConfig.prix;
    window.CONFIG.paiement.mode = serverConfig.mode;
    window.CONFIG.paiement.methode = serverConfig.methode === "checkout" ? "checkout" : "softpay";
    if (typeof serverConfig.whatsapp === "string") window.CONFIG.vendeur.whatsapp = serverConfig.whatsapp;
    window.CONFIG.paiement.simulation = serverConfig.simulation === true;
  });
