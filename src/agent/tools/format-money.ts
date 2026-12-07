// Les montants sont stockés en centimes (exacts), mais le MODÈLE ne doit pas les convertir lui-même :
// il a écrit « 102,53 € » pour 102528 centimes (1 025,28 €). On lui donne le texte prêt à recopier.
const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

export function formatCents(cents: number): string {
  // Intl utilise des espaces insécables : on les remplace par des espaces simples, plus lisibles dans un JSON.
  return EUR.format(cents / 100).replace(/[\u202f\u00a0]/g, " ");
}