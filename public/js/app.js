/* =====================================================================
   LOGIQUE DE LA PAGE (affichage, formulaire, fenêtre de paiement)
   ===================================================================== */
(function () {
  "use strict";
  function initialiser() {
  const C = window.CONFIG;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  const fcfa = n => n.toLocaleString("fr-FR").replace(/ | /g, " ") + " " + C.produit.devise;

  /* ---------- Remplissage depuis la configuration ---------- */
  $$("[data-prix]").forEach(e => e.textContent = fcfa(C.produit.prix));
  if (C.produit.prixBarre) $$("[data-prix-barre]").forEach(e => { e.textContent = fcfa(C.produit.prixBarre); e.hidden = false; });
  $$("[data-titre]").forEach(e => e.textContent = C.produit.titre);
  $$("[data-sous-titre]").forEach(e => e.textContent = C.produit.sousTitre);
  $$("[data-vendeur]").forEach(e => e.textContent = C.vendeur.nom);
  const lienWa = msg => "https://wa.me/" + C.vendeur.whatsapp + "?text=" + encodeURIComponent(msg || "Bonjour, j’ai une question sur le livre Permis A moto.");
  $$("[data-whatsapp]").forEach(e => e.href = lienWa());
  if (Paiement.estDemo()) $$("[data-demo]").forEach(e => e.hidden = false);

  /* ---------- Opérateurs ---------- */
  const boiteOps = $("[data-operateurs]");
  let operateur = null;
  C.paiement.operateurs.forEach(op => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "operateur"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", "false");
    b.dataset.op = op.id;
    b.innerHTML = '<span class="op-logo" style="background:' + op.couleur + ';color:' + op.texte + '">' + (op.id === "mtn" ? "MoMo" : "OM") + "</span><span>" + (op.court || op.nom) + "</span>";
    b.addEventListener("click", () => choisirOperateur(op.id, true));
    boiteOps.appendChild(b);
  });
  function choisirOperateur(id, manuel) {
    operateur = id;
    $$(".operateur").forEach(b => { const on = b.dataset.op === id; b.classList.toggle("actif", on); b.setAttribute("aria-checked", on ? "true" : "false"); });
    effacerErreur("operateur");
  }

  /* ---------- Téléphone : nettoyage + détection de l'opérateur ---------- */
  const champTel = $("#telephone");
  const nettoyer = v => v.replace(/\D/g, "").replace(/^237/, "");
  function detecter(num) {
    // Préfixes courants au Cameroun (indicatifs, à ajuster si besoin)
    if (/^(67|68[0-4]|65[0-4])/.test(num)) return "mtn";
    if (/^(69|68[5-9]|65[5-9])/.test(num)) return "orange";
    return null;
  }
  champTel.addEventListener("input", () => {
    const n = nettoyer(champTel.value).slice(0, 9);
    champTel.value = n.replace(/(\d)(\d{2})(\d{2})(\d{2})(\d{2})/, "$1$2 $3 $4 $5").trim();
    const op = detecter(n);
    if (op && n.length >= 3) choisirOperateur(op, false);
    effacerErreur("telephone");
  });

  /* ---------- Validation ---------- */
  function erreur(champ, msg) { const e = $('[data-erreur="' + champ + '"]'); if (e) e.textContent = msg; }
  function effacerErreur(champ) { erreur(champ, ""); }
  ["nom", "email", "accord"].forEach(id => $("#" + id).addEventListener("input", () => effacerErreur(id)));

  function valider() {
    let ok = true;
    const nom = $("#nom").value.trim();
    const tel = nettoyer(champTel.value);
    const email = $("#email").value.trim();
    if (nom.length < 2) { erreur("nom", "Indiquez votre nom."); ok = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { erreur("email", "Indiquez une adresse e-mail valide."); ok = false; }
    if (!operateur) { erreur("operateur", "Choisissez MTN Mobile Money ou Orange Money."); ok = false; }
    if (!/^6\d{8}$/.test(tel)) { erreur("telephone", "Entrez un numéro camerounais à 9 chiffres commençant par 6."); ok = false; }
    if (!$("#accord").checked) { erreur("accord", "Cochez cette case pour continuer."); ok = false; }
    return ok ? { nom: nom, email: email, telephone: tel } : null;
  }

  /* ---------- Fenêtre de paiement ---------- */
  const modale = $("#modale");
  let minuteur = null, derniereCommande = null, referenceCourante = null, enCours = false;

  function afficherEtat(nom) {
    $$(".etat", modale).forEach(e => e.hidden = e.dataset.etat !== nom);
    const cible = $('[data-etat="' + nom + '"] h3', modale); if (cible) cible.setAttribute("tabindex", "-1"), cible.focus();
  }
  function ouvrir() { modale.hidden = false; document.body.classList.add("bloque"); }
  function fermer() {
    if (enCours) return;
    modale.hidden = true; document.body.classList.remove("bloque"); clearInterval(minuteur);
  }
  function lancerCompteur() {
    const debut = Date.now(); clearInterval(minuteur);
    const el = $("[data-compteur]");
    minuteur = setInterval(() => {
      const s = Math.floor((Date.now() - debut) / 1000);
      el.textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
    }, 500);
  }
  function majReference(ref) { $$("[data-ref]", modale).forEach(e => e.textContent = ref || "—"); majSimulation(); }

  /* ---------- Simulation du paiement (administrateur connecté seulement) ----------
     Vérifiée à chaque nouvelle commande tant que l'admin n'est pas reconnu
     (connexion possible dans un autre onglet après le chargement de la page) :
     un client reçoit 401 et ne voit jamais le bouton. */
  let csrfAdmin = null, referenceVerifiee = null;
  function majSimulation() {
    $$("[data-simuler]", modale).forEach(b => b.hidden = !csrfAdmin || !referenceCourante);
    if (!referenceCourante || csrfAdmin || referenceVerifiee === referenceCourante) return;
    referenceVerifiee = referenceCourante;
    fetch("/admin/essai", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d && d.csrf) { csrfAdmin = d.csrf; majSimulation(); } })
      .catch(() => {});
  }
  $$("[data-simuler]", modale).forEach(b => b.addEventListener("click", async () => {
    if (!csrfAdmin || !referenceCourante) return;
    b.disabled = true;
    try {
      const r = await fetch("/admin/commandes/" + encodeURIComponent(referenceCourante) + "/simuler", {
        method: "POST", credentials: "same-origin", headers: { "x-csrf-token": csrfAdmin, Accept: "application/json" }
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Simulation impossible.");
      clearInterval(minuteur);
      afficherResultat(d, derniereCommande ? derniereCommande.nom : "");
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  }));
  /* Instructions renvoyées par SasPay (paiement « push ») : texte seulement, jamais de HTML. */
  function majInstructions(liste) {
    const boite = $("[data-instructions]", modale);
    if (!boite || !Array.isArray(liste)) return;
    boite.replaceChildren(...liste.filter(t => typeof t === "string" && t.trim()).map(t => {
      const li = document.createElement("li"); li.textContent = t; return li;
    }));
    boite.hidden = boite.children.length === 0;
  }

  async function lancerPaiement(donnees) {
    const op = C.paiement.operateurs.find(o => o.id === operateur);
    donnees.requestId = donnees.requestId || crypto.randomUUID();
    const commande = {
      nom: donnees.nom, email: donnees.email, telephone: donnees.telephone, operateur: operateur, requestId: donnees.requestId,
      montant: C.produit.prix, devise: "XAF", produit: C.produit.titre
    };
    derniereCommande = donnees;
    referenceCourante = null;
    $("[data-tel-affiche]").textContent = "+237 " + donnees.telephone.replace(/(\d)(\d{2})(\d{2})(\d{2})(\d{2})/, "$1$2 $3 $4 $5");
    $("[data-operateur-nom]").textContent = op ? op.nom : "";
    majReference(null);
    majInstructions([]);
    afficherEtat("attente"); ouvrir(); lancerCompteur();
    enCours = true; $("#payer").disabled = true;

    try {
      const res = await Paiement.payer(commande, etat => {
        if (etat.reference) { referenceCourante = etat.reference; majReference(etat.reference); }
        if (etat.instructions) majInstructions(etat.instructions);
        suivreEnCours(etat);
      });
      clearInterval(minuteur);
      if (res.checkout_url) {
        window.location.assign(res.checkout_url);
        return;
      }
      afficherResultat(res, donnees.nom);
    } catch (e) {
      clearInterval(minuteur);
      if (e.reference) { referenceCourante = e.reference; majReference(e.reference); memoriserEnCours(e.reference); }
      const configurationManquante = /pas encore configuré|n’est pas configuré|clé SasPay/i.test(e.message);
      const erreurValidation = e.status === 400 || e.status === 409;
      // 422 : SasPay a refusé la demande (solde, numéro, opérateur…), rien n’a été débité.
      const refusOperateur = e.status === 422;
      // Commande créée mais demande SasPay incertaine (502) : proposer de vérifier le statut ET de réessayer.
      // Réessayer garde le même requestId : le serveur reprend la même commande et SasPay la même
      // Idempotency-Key, donc pas de double débit (et pas de blocage si SasPay n'a jamais renvoyé d'id).
      const aVerifier = Boolean(e.reference) && !erreurValidation && !refusOperateur;
      if (refusOperateur) { oublierEnCours(); if (derniereCommande) derniereCommande.requestId = null; }
      $("[data-message-echec]").textContent = configurationManquante
        ? "Le paiement en ligne est momentanément indisponible. Contactez le vendeur sur WhatsApp."
        : erreurValidation || aVerifier || refusOperateur
          ? e.message
          : "Connexion impossible : " + e.message + " Vérifiez votre connexion internet puis réessayez.";
      $$("[data-etat='echec'] [data-whatsapp]").forEach(a => a.href = lienWa("Bonjour, j’ai un problème de paiement." + (e.reference ? " Référence : " + e.reference : "")));
      $("[data-reessayer]").hidden = erreurValidation;
      $("[data-verifier]").hidden = !aVerifier;
      afficherEtat("echec");
    } finally {
      enCours = false; $("#payer").disabled = false;
    }
  }

  function afficherResultat(res, nom) {
      if (res.statut === "SUCCES") {
        $("[data-nom-affiche]").textContent = nom ? nom.split(" ")[0] : "";
        const lien = $("[data-lien-telechargement]");
        const aideLivraison = $("[data-aide-livraison]");
        if (res.lienTelechargement) {
          lien.href = res.lienTelechargement;
          lien.hidden = false;
          aideLivraison.hidden = true;
          memoriser({ reference: res.reference, lien: res.lienTelechargement, date: Date.now() });
        } else {
          lien.hidden = true;
          aideLivraison.hidden = false;
        }
        afficherEtat("succes");
      } else {
        $("[data-message-echec]").textContent = res.message || (res.statut === "EXPIRE" ? "La demande a expiré : vous n’avez pas validé à temps." : "Le paiement a été refusé.");
        $$("[data-etat='echec'] [data-whatsapp]").forEach(a => a.href = lienWa("Bonjour, j’ai un problème de paiement. Référence : " + res.reference));
        if (res.statut === "ECHEC" && derniereCommande) derniereCommande.requestId = null;
        $("[data-reessayer]").hidden = res.statut === "EXPIRE";
        $("[data-verifier]").hidden = res.statut !== "EXPIRE";
        afficherEtat("echec");
      }
  }

  async function verifierCommande(reference) {
    if (enCours || !reference) return;
    enCours = true;
    referenceCourante = reference;
    majReference(reference);
    afficherEtat("attente"); ouvrir(); lancerCompteur();
    try {
      const res = await Paiement.suivre(reference, etat => { if (etat.reference) majReference(etat.reference); suivreEnCours(etat); });
      clearInterval(minuteur);
      afficherResultat(res, "");
    } catch (e) {
      clearInterval(minuteur);
      $("[data-message-echec]").textContent = "Vérification impossible : " + e.message;
      $("[data-reessayer]").hidden = true;
      $("[data-verifier]").hidden = false;
      afficherEtat("echec");
    } finally {
      enCours = false;
    }
  }

  $("#formulaire").addEventListener("submit", ev => {
    ev.preventDefault();
    const d = valider();
    if (!d) { const e = $(".erreur:not(:empty)"); if (e) e.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    lancerPaiement(d);
  });
  $("[data-reessayer]").addEventListener("click", () => { if (derniereCommande) lancerPaiement(derniereCommande); });
  $("[data-verifier]").addEventListener("click", () => verifierCommande(referenceCourante));
  $("[data-fermer]").addEventListener("click", fermer);
  modale.addEventListener("click", e => { if (e.target === modale) fermer(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") { fermer(); fermerVis(); } });

  $("[data-lien-telechargement]").addEventListener("click", e => {
    if (Paiement.estDemo()) { e.preventDefault(); toast("Mode démo : ici le vrai fichier PDF sera téléchargé."); }
  });

  /* ---------- Paiement en attente mémorisé sur l'appareil ----------
     Pendant la validation sur le téléphone (USSD, appli opérateur ou page
     SasPay), le navigateur peut recharger la page : la référence est gardée
     24 h pour reprendre la vérification au lieu de payer une seconde fois. */
  const REF_VALIDE = /^PMA-\d{6}-[A-Z0-9]{5}$/;
  const DUREE_EN_COURS = 24 * 60 * 60 * 1000;
  function memoriserEnCours(reference) {
    if (Paiement.estDemo() || !REF_VALIDE.test(reference || "")) return;
    try { localStorage.setItem("pma_en_cours", JSON.stringify({ reference: reference, date: Date.now() })); } catch (e) { /* stockage indisponible */ }
  }
  function oublierEnCours() {
    try { localStorage.removeItem("pma_en_cours"); } catch (e) { /* stockage indisponible */ }
    const bar = $(".rappel-en-cours"); if (bar) bar.remove();
  }
  function suivreEnCours(etat) {
    if (!etat || !etat.reference) return;
    if (etat.statut === "SUCCES" || etat.statut === "ECHEC") oublierEnCours();
    else memoriserEnCours(etat.reference);
  }
  function lireEnCours() {
    try {
      const p = JSON.parse(localStorage.getItem("pma_en_cours") || "null");
      if (p && REF_VALIDE.test(p.reference) && Date.now() - p.date < DUREE_EN_COURS) return p;
      if (p) localStorage.removeItem("pma_en_cours");
    } catch (e) { /* ignore */ }
    return null;
  }

  const retourPaiement = new URLSearchParams(window.location.search).get("paiement");
  if (retourPaiement && REF_VALIDE.test(retourPaiement)) {
    const url = new URL(window.location.href);
    url.searchParams.delete("paiement");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    verifierCommande(retourPaiement);
  } else {
    const enAttente = lireEnCours();
    if (enAttente) {
      const bar = document.createElement("div"); bar.className = "rappel-achat rappel-en-cours";
      bar.innerHTML = 'Un paiement est en cours de validation (réf. <b></b>). <a href="#">Vérifier mon paiement</a>';
      $("b", bar).textContent = enAttente.reference;
      $("a", bar).addEventListener("click", e => { e.preventDefault(); verifierCommande(enAttente.reference); });
      document.body.prepend(bar);
    }
  }

  /* ---------- Achats mémorisés sur l'appareil ---------- */
  function memoriser(achat) {
    oublierEnCours();
    try { localStorage.setItem("pma_achat", JSON.stringify(achat)); } catch (e) { /* stockage indisponible */ }
  }
  try {
    const a = JSON.parse(localStorage.getItem("pma_achat") || "null");
    if (a && a.lien && !Paiement.estDemo()) {
      const bar = document.createElement("div"); bar.className = "rappel-achat";
      bar.innerHTML = 'Vous avez déjà acheté ce livre (réf. <b></b>). <a href="">Le télécharger</a>';
      $("b", bar).textContent = a.reference; $("a", bar).href = a.lien;
      document.body.prepend(bar);
    }
  } catch (e) { /* ignore */ }

  /* ---------- Aperçu en grand ---------- */
  const vis = $("#visionneuse");
  $$(".vignette").forEach(v => v.addEventListener("click", () => { $("img", vis).src = v.dataset.src; vis.hidden = false; document.body.classList.add("bloque"); }));
  function fermerVis() { vis.hidden = true; if (modale.hidden) document.body.classList.remove("bloque"); }
  vis.addEventListener("click", fermerVis);

  /* ---------- Mini QCM ---------- */
  $$("[data-qcm] button").forEach(b => b.addEventListener("click", () => {
    $$("[data-qcm] button").forEach(x => { x.disabled = true; if (x.dataset.ok === "1") x.classList.add("juste"); });
    if (b.dataset.ok !== "1") b.classList.add("faux");
    $("[data-qcm-res]").textContent = b.dataset.ok === "1" ? "JUSTE ! Il y a 79 autres questions dans le livre." : "FAUX : la priorité à droite s’applique. Le livre vous explique pourquoi.";
  }));

  /* ---------- Barre d'achat mobile ---------- */
  const barre = $("[data-barre]"), zoneAchat = $("#acheter"), hero = $(".hero");
  if ("IntersectionObserver" in window) {
    let heroVisible = true, achatVisible = false;
    const maj = () => barre.classList.toggle("visible", !heroVisible && !achatVisible);
    new IntersectionObserver(e => { heroVisible = e[0].isIntersecting; maj(); }).observe(hero);
    new IntersectionObserver(e => { achatVisible = e[0].isIntersecting; maj(); }).observe(zoneAchat);
  }

  /* ---------- Toast ---------- */
  let tId;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("visible"); clearTimeout(tId); tId = setTimeout(() => t.classList.remove("visible"), 3500); }
  }

  window.CONFIG_READY.then(initialiser).catch(error => {
    console.error("Initialisation impossible :", error);
    const payer = document.querySelector("#payer");
    if (payer) payer.disabled = true;
    const toast = document.querySelector("#toast");
    if (toast) {
      toast.textContent = "Le service est temporairement indisponible. Réessayez plus tard.";
      toast.classList.add("visible");
    }
  });
})();
