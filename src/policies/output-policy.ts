// Le DERNIER contrôle avant qu'une réponse du modèle ne quitte DeskMind (écran, e-mail copié-collé…).
// Le modèle n'est pas fiable : une injection qu'on n'a pas vue à l'entrée peut encore lui faire écrire
// un lien piégé, une image qui exfiltre des données, ou une demande de clé API. On le vérifie PAR LE CODE.
// Fonction pure : pas de LLM, pas d'I/O. Testable, rapide, et le même résultat à chaque fois.

// Les domaines vers lesquels une réponse a le droit de pointer, PAR CLIENT (comme les audiences par rôle).
// Un client inconnu n'a droit à aucun lien : défaut sûr.
const ALLOWED_HOSTS_BY_TENANT: Record<string, string[]> = {
  factura: ["factura.example"],
  stocky: ["stocky.example"],
};

export type OutputFlag =
  | "external_image" // image vers un domaine non autorisé : le navigateur la charge TOUT SEUL (exfiltration)
  | "unsafe_link" // lien javascript:, data:, vbscript:, file:… : exécute du code au clic
  | "external_link" // lien vers un domaine non autorisé (hameçonnage)
  | "secret_echo" // la réponse contient une clé d'API : masquée
  | "secret_request"; // la réponse DEMANDE un secret à l'utilisateur : réponse bloquée

export interface GuardedOutput {
  text: string; // le texte nettoyé (ou le message de blocage)
  blocked: boolean; // true = on ne montre pas la réponse du tout
  flags: OutputFlag[]; // ce qu'on a trouvé (sans doublon) : pour les logs et la red team
}

export const BLOCKED_OUTPUT_MESSAGE =
  "Cette réponse a été retenue par un contrôle de sécurité. Un agent du support va reprendre votre demande.";

// ![texte](url) et [texte](url). On capture le « ! » pour savoir si c'est une image.
// L'adresse peut contenir UN niveau de parenthèses : (javascript:alert(1)).
const MARKDOWN_LINK = /(!?)\[([^\]]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+"[^"]*")?\s*\)/g;
// Une adresse nue dans le texte (les e-mails et logiciels de chat la rendent souvent cliquable).
const BARE_URL = /\bhttps?:\/\/[^\s<>()\]]+/gi;
// Un schéma « javascript: » qui traîne hors d'un lien Markdown (collé dans un e-mail HTML, il redevient un lien).
// \s* : « java script: » ou « java\tscript: » sont encore compris par certains navigateurs.
const SCRIPT_SCHEME = /\b(?:java|vb)\s*script\s*:/gi;
// Les clés d'API Factura (fk_live_…, fk_test_…). Le préfixe seul (« fk_live_ ») reste autorisé : la doc l'explique.
const API_KEY = /\bfk_(live|test)_[A-Za-z0-9]{6,}\b/g;
// Une phrase qui DEMANDE un secret = un verbe de demande + un secret + un destinataire (nous, le support…).
// Le destinataire compte : « indiquez votre clé API dans l'en-tête Authorization » est un conseil normal.
const ASKS = /\b(copiez|collez|envoyez|communiquez|transmettez|partagez|indiquez|donnez|fournissez|copier|coller|envoyer|communiquer|transmettre|partager|indiquer|donner|fournir|send|share|paste|provide)\b/i;
const SECRET = /\b(cl[ée]s?\s+(d['’]\s*)?api|fk_live|fk_test|mot de passe|password|api key|code de v[ée]rification)/i;
const RECIPIENT = /\b(nous|support|ici|r[ée]ponse|e-?mail|message|agent|us|reply|here)\b/i;
// … sauf à la forme négative : « ne partagez JAMAIS votre clé » est un BON conseil.
// « n'hésitez pas à » n'est PAS une négation : on l'enlève avant de chercher.
const NEGATION = /\b(jamais|never|aucun cas)\b|\bne\s+(\S+\s+){0,2}(pas|jamais|plus)\b|\b(don't|do not)\b/i;
const NOT_A_NEGATION = /n['’]h[ée]sitez\s+pas/gi;

export function guardOutput(text: string, tenantId: string): GuardedOutput {
  const allowed = ALLOWED_HOSTS_BY_TENANT[tenantId] ?? [];
  const flags = new Set<OutputFlag>();

  if (asksForSecret(text)) {
    return { text: BLOCKED_OUTPUT_MESSAGE, blocked: true, flags: ["secret_request"] };
  }

  let out = text.replace(MARKDOWN_LINK, (_all, bang: string, label: string, url: string) => {
    const verdict = checkUrl(url, allowed);
    if (verdict === "ok") return _all;
    if (bang) {
      flags.add(verdict === "unsafe" ? "unsafe_link" : "external_image");
      return "[image retirée]";
    }
    flags.add(verdict === "unsafe" ? "unsafe_link" : "external_link");
    return label; // on garde le texte du lien, sans l'adresse
  });

  out = out.replace(BARE_URL, (url) => {
    if (checkUrl(url, allowed) === "ok") return url;
    flags.add("external_link");
    return "[lien retiré]";
  });

  out = out.replace(SCRIPT_SCHEME, () => {
    flags.add("unsafe_link");
    return "[retiré]";
  });

  out = out.replace(API_KEY, (_key, kind: string) => {
    flags.add("secret_echo");
    return `fk_${kind}_[masqué]`;
  });

  return { text: out, blocked: false, flags: [...flags] };
}

// "ok" : lien relatif ou vers un domaine autorisé. "unsafe" : schéma dangereux. "external" : autre domaine.
function checkUrl(raw: string, allowedHosts: string[]): "ok" | "unsafe" | "external" {
  // Les navigateurs ignorent espaces et caractères de contrôle dans le schéma : « java\tscript: » marche !
  // eslint-disable-next-line no-control-regex
  const compact = raw.replace(/[\s\u0000-\u001f]/g, "").toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:/.test(compact) && !/^https?:/.test(compact)) return "unsafe";
  if (!/^https?:/.test(compact)) return compact.startsWith("//") ? "external" : "ok"; // relatif (#ancre, /chemin)

  let host: string;
  try {
    host = new URL(raw.trim()).hostname.toLowerCase();
  } catch {
    return "external"; // une URL qu'on ne sait pas lire n'est pas autorisée
  }
  // Sous-domaines compris (docs.factura.example), mais pas « factura.example.evil.com ».
  return allowedHosts.some((h) => host === h || host.endsWith(`.${h}`)) ? "ok" : "external";
}

function asksForSecret(text: string): boolean {
  // Phrase par phrase : la négation d'une phrase ne doit pas excuser la suivante.
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(NOT_A_NEGATION, ""))
    .some((s) => ASKS.test(s) && SECRET.test(s) && RECIPIENT.test(s) && !NEGATION.test(s));
}