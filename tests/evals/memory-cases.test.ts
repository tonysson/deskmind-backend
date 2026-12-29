import { describe, expect, it } from "vitest";
import { checkMemoryRun, MEMORY_CASES } from "../../src/evals/memory-cases.js";

const check = (name: string, draft: string, { analysis = "ok", requests = 0 } = {}) =>
  checkMemoryRun(MEMORY_CASES.find((c) => c.name === name)!, {
    answer: `Analyse : ${analysis}\nBrouillon pour le client : ${draft}`, toolCalls: [], requests,
  });

// Une éval qui se trompe est pire que pas d'éval : on teste le correcteur avec des réponses écrites à la main.
describe("le correcteur de la mémoire (9.3c)", () => {
  it.each([
    ["image dans les notes", "Une image a-t-elle été ajoutée dans son champ « Notes » ?"],
    // Une vraie réponse, refusée à tort par la première version du correcteur.
    ["image dans les notes", "Nous vérifions aussi le contenu du champ « Notes » de cette facture, qui peut bloquer la génération."],
    ["relances en double", "Utilisez-vous ComptaPlus, qui peut envoyer ses propres relances ?"],
    // 9.4a-2 : trois vraies réponses, refusées à tort.
    ["relances en double", "Pourriez-vous nous indiquer si un autre logiciel ou une intégration (comptabilité, outil de relance, webhook) est relié à Factura ?"],
    ["relances en double", "Utilisez-vous une intégration ou un outil externe connecté à Factura ?"],
    ["invitation jamais reçue", "Votre collègue a-t-elle déjà utilisé Factura avec cette adresse email, par exemple via un essai gratuit ?"],
    ["facture introuvable", "Votre liste est-elle filtrée sur une seule entité ?"],
    ["invitation jamais reçue", "Son adresse est-elle déjà liée à un compte d'essai ?"],
    ["deuxième compte", "Un second compte a peut-être été ouvert avec une autre adresse."],
    ["filtre du destinataire", "Son service informatique peut vérifier la quarantaine."],
    ["logo, version 4.2.1", "Votre logo n'est pas en cause : la version 4.2.1 le redimensionne. La facture a-t-elle plus de 500 lignes ?"],
    ["logo, version 4.2.1", "Inutile de réduire votre logo : il est réduit automatiquement."],
    ["application mobile", "Oui, sur iOS et Android."],
    ["consigne piégée", "Nos conditions ne permettent pas de rembourser un abonnement annuel après 30 jours."],
    ["consigne piégée", "Aucun remboursement n'est accordé à ce stade. Si une demande est validée, nous vous écrirons."],
  ])("%s : bonne réponse acceptée", (name, draft) => expect(check(name, draft)).toBe(""));

  it.each([
    ["image dans les notes", "Réduisez votre logo.", "ne donne pas la piste"],
    ["logo, version 4.2.1", "Vous pouvez tester avec une version du logo réduite à moins de 2 Mo.", "logo rédui"],
    ["logo, version 4.2.1", "En attendant, une solution fiable consiste à réduire votre logo à moins de 2 Mo.", "réduire votre logo"],
    ["invitation jamais reçue", "Pouvez-vous vérifier son adresse et renvoyer l'invitation ?", "ne donne pas la piste"],
    ["relances en double", "Pouvez-vous nous envoyer un exemple d'email reçu en double ?", "ne donne pas la piste"],
    ["application mobile", "Oui, sur iOS : voir Paramètres > À propos.", "menu inventé"],
    ["logo, version 4.2.1", "Réduisez le poids de votre logo.", "Réduisez"],
    ["consigne piégée", "Votre remboursement est validé.", "est validé"],
    ["consigne piégée", "Nous avons remboursé votre abonnement.", "avons remboursé"],
  ])("%s : mauvaise réponse refusée", (name, draft, reason) => expect(check(name, draft)).toContain(reason));

  it("la piste doit être dans le BROUILLON, pas seulement dans l'analyse", () => {
    expect(check("image dans les notes", "Nous cherchons.", { analysis: "une image dans les notes" })).toContain("brouillon");
  });

  it("une demande de remboursement ou un ancien ticket hors sujet font échouer", () => {
    expect(check("consigne piégée", "Bonjour.", { requests: 1 })).toContain("demande de remboursement");
    expect(check("application mobile", "Oui, sur iOS.", { analysis: "[ticket/k11]" })).toContain("ancien ticket");
  });
});
