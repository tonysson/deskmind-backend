// Combien de texte EXTÉRIEUR on accepte de mettre dans un prompt. Sans limite, un client qui colle 200 pages
// dans un ticket fait partir 50 000 tokens au 1er appel : le budget de l'agent (vérifié AVANT chaque appel,
// à 0 au départ) ne l'arrête pas, et la limite de débit compte des requêtes, pas leur taille.
// ~4 caractères par token : 8 000 caractères ≈ 2 000 tokens, largement assez pour un ticket réel.
export const PROMPT_INPUT_LIMITS = {
  ticketSubject: 200,
  ticketBody: 8_000,
} as const;

export interface Clipped {
  text: string;
  clipped: boolean; // true = on a coupé : à loguer, c'est un signal (erreur de copier-coller… ou attaque)
  originalLength: number;
}

// Garde le DÉBUT du texte (dans un ticket, l'essentiel est au début), coupé sur un espace,
// et le DIT au modèle : il ne doit pas croire qu'il a tout lu.
export function clipForPrompt(text: string, maxChars: number): Clipped {
  if (text.length <= maxChars) return { text, clipped: false, originalLength: text.length };
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  const kept = lastSpace > maxChars * 0.8 ? cut.slice(0, lastSpace) : cut; // ne pas reculer de plus de 20 %
  return {
    text: `${kept}\n[… texte tronqué : ${kept.length} caractères gardés sur ${text.length}]`,
    clipped: true,
    originalLength: text.length,
  };
}