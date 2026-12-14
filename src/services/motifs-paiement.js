/* Motifs d’échec d’un paiement Mobile Money, en messages clairs pour le client.
   SasPay ne publie pas de liste de codes : le motif est un texte libre dans la
   transaction (attempts[].error_message / error_code, status_logs[].reason).
   On le classe par mots-clés (français et anglais). */

export const MESSAGES_MOTIFS = Object.freeze({
  __proto__: null,
  SOLDE_INSUFFISANT: "Solde insuffisant sur votre compte Mobile Money. Rechargez votre compte puis réessayez.",
  CODE_PIN: "Code secret incorrect. Réessayez en saisissant le bon code Mobile Money.",
  DELAI: "Vous n’avez pas validé la demande à temps. Réessayez puis validez-la rapidement sur votre téléphone.",
  ANNULE: "La demande de paiement a été refusée ou annulée sur votre téléphone.",
  NUMERO: "Ce numéro n’a pas de compte Mobile Money actif chez cet opérateur. Vérifiez le numéro et l’opérateur choisis.",
  PLAFOND: "Plafond de votre compte Mobile Money atteint. Réessayez plus tard ou utilisez un autre numéro.",
  OPERATEUR: "Cet opérateur n’est pas disponible pour le moment. Essayez avec l’autre opérateur.",
  SERVICE: "Le paiement Mobile Money est momentanément indisponible. Réessayez dans quelques minutes ou contactez le vendeur sur WhatsApp.",
  AUTRE: "Le paiement a été refusé par l’opérateur. Vérifiez votre compte puis réessayez."
});

const REGLES = [
  // Solde insuffisant côté opérateur ou marchand : ce n’est pas le client qui manque d’argent.
  ["SERVICE", /(insuffi|insufficient|not enough).*(op[ée]rateur|gateway|marchand|merchant|float|liquidit)|(op[ée]rateur|gateway|marchand|merchant|float).*(insuffi|insufficient)/],
  ["SOLDE_INSUFFISANT", /insuffi|insufficient|not enough|low balance|fonds|solde/],
  ["CODE_PIN", /\bpin\b|code secret|mot de passe|wrong code|invalid code|incorrect code|code (incorrect|invalide|erron)/],
  ["DELAI", /time ?out|timed out|expir|d[ée]lai|no response|pas de r[ée]ponse|not (approved|confirmed) in time/],
  ["ANNULE", /cancel|annul|declin|rejected by|refus[ée]e? par (le |l.)?(client|utilisateur|abonn)|(user|customer|subscriber) (rejected|refused|declined)/],
  ["NUMERO", /not registered|non (inscrit|enregistr)|unknown subscriber|abonn[ée] inconnu|invalid (msisdn|phone|number|account)|num[ée]ro (invalide|inconnu|incorrect)|account not found|compte (introuvable|inexistant|inactif)|wallet not found/],
  ["PLAFOND", /limit|plafond|exceed|d[ée]pass/],
  ["SERVICE", /unavailable|indisponible|network error|erreur (r[ée]seau|technique)|maintenance|technical|service/]
];

export function classerMotif(texte) {
  const normalise = String(texte || "").toLowerCase();
  if (!normalise.trim()) return null;
  for (const [motif, regle] of REGLES) {
    if (regle.test(normalise)) return motif;
  }
  return null;
}

function textesDuPaiement(payment) {
  if (!payment || typeof payment !== "object") return [];
  const textes = [];
  for (const champ of ["failure_reason", "failure_message", "error_message", "status_message", "gateway_message", "reason"]) {
    if (typeof payment[champ] === "string") textes.push(payment[champ]);
  }
  for (const essai of Array.isArray(payment.attempts) ? payment.attempts : []) {
    if (essai && typeof essai === "object") textes.push(essai.error_message, essai.error_code);
  }
  for (const log of Array.isArray(payment.status_logs) ? payment.status_logs : []) {
    if (log && typeof log === "object" && log.to_status !== "SUCCESS") textes.push(log.reason);
  }
  return textes.filter(texte => typeof texte === "string" && texte.trim());
}

/* Motif d’un paiement FAILED / CANCELLED, ou AUTRE si rien d’exploitable. */
export function motifDuPaiement(payment) {
  for (const texte of textesDuPaiement(payment)) {
    const motif = classerMotif(texte);
    if (motif) return motif;
  }
  if (payment?.status === "CANCELLED") return "ANNULE";
  return "AUTRE";
}

export function aUnMotifExploitable(payment) {
  return textesDuPaiement(payment).some(texte => classerMotif(texte));
}

/* Erreur renvoyée par SasPay à la création de la demande (avant tout débit). */
export function motifDeCreation(error) {
  const code = String(error?.code || "").toLowerCase();
  if (["invalid_customer"].includes(code)) return "NUMERO";
  if (["invalid_method", "missing_method", "invalid_country"].includes(code)) return "OPERATEUR";
  if (["no_route_available", "insufficient_balance", "merchant_suspended", "api_key_scope_forbidden",
       "prepayment_otp_missing", "no_exchange_rate", "network"].includes(code)) return "SERVICE";
  if ([401, 403].includes(error?.status)) return "SERVICE";
  const depuisTexte = classerMotif(error?.providerMessage);
  if (depuisTexte) return depuisTexte;
  return null;
}

export function messageDuStatut(statut, motif) {
  if (statut === "EN_ATTENTE") return "En attente de validation.";
  if (statut === "SUCCES") return "Paiement confirmé.";
  if (motif && MESSAGES_MOTIFS[motif]) return MESSAGES_MOTIFS[motif];
  if (statut === "EXPIRE") return "La demande de paiement a expiré : elle n’a pas été validée à temps.";
  return MESSAGES_MOTIFS.AUTRE;
}
