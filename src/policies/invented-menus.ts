// 9.4a : les chemins de menu (« Paramètres > À propos ») qu'aucune source ne contient.
// 9.4a-2 : du code, donc gratuit et toujours pareil. Il sert à l'agent ET aux évals.
const normalize = (text: string) => text.toLowerCase().replace(/^\s*>\s?/gm, "").replace(/[*_`«»"]/g, "").replace(/\s*[>→›]\s*/g, " > ").replace(/\s+/g, " ");

export function inventedMenus(answer: string, sources: string[]): string[] {
  const draftAt = answer.search(/brouillon pour le client/i);
  const draft = draftAt === -1 ? answer : answer.slice(draftAt); // le client ne lit que le brouillon
  const known = normalize(sources.join("\n"));
  const invented = new Set<string>();
  // Ce qui suit chaque « > » : un mot suffit pour reconnaître un menu, deux s'il commence par un petit mot (« À propos »).
  // Un chiffre n'est pas un menu : « un logo > 2 Mo ».
  for (const [, next] of normalize(draft).matchAll(/ > (?!\d)([^>.,;:!?()\n]+)/g)) {
    const words = next!.trim().split(" ");
    const name = words.slice(0, words[0]!.length <= 3 ? 2 : 1).join(" ");
    if (name && !known.includes(` > ${name}`)) invented.add(name);
  }
  return [...invented];
}
