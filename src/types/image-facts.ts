// 9.2b : ce que l'IA a lu dans une capture d'écran. null = pas visible dans l'image, et surtout pas deviné.
export interface ImageFacts {
  description: string; // une phrase, en français
  screen: string | null; // la page ou l'écran montré
  errorMessage: string | null; // recopié mot pour mot, dans sa langue
  errorCode: string | null;
  references: string[]; // numéros de facture, de client, de commande…
}