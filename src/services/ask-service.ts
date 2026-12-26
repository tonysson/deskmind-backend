import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamProvider } from "../llm/llm-provider.js";
import { type OutputFlag, guardOutput } from "../policies/output-policy.js";
import { type SensitiveKind, redactSensitive } from "../policies/sensitive-data.js";
import { ASK_SYSTEM, NO_ANSWER, buildAskMessage } from "../prompts/ask.js";
import type { Retriever, SearchFilter } from "../retrieval/retriever.js";
import type { KnowledgeChunk } from "../types/knowledge.js";

export interface Citation {
  chunkId: string;
  documentId: string;
  title: string;
  section: string;
}

export interface AskTimings {
  retrievalMs: number; // embedding de la question + SQL
  llmMs: number; // de l'envoi du prompt à la fin de la réponse
  firstTokenMs?: number; // streaming : du début de la requête au PREMIER mot affiché (ce que l'utilisateur ressent)
}

export interface AskResult {
  answered: boolean; // false = « je ne sais pas »
  answer: string; // le texte à afficher (avec les [id] cités)
  citations: Citation[]; // seulement les sources RÉELLEMENT citées ET fournies au modèle
  context: string[]; // les ids des chunks ENVOYÉS au modèle, cités ou non (red team : le document piégé y était-il ?)
  outputFlags: OutputFlag[]; // ce que le contrôle de sortie a retiré ou bloqué (vide = rien à signaler)
  redactions: SensitiveKind[]; // ce qu'on a masqué dans la QUESTION avant tout envoi (OpenAI, Anthropic)
  model: string | null; // null quand on n'a pas appelé le LLM
  timings: AskTimings;
  cached?: boolean; // 5.8b : true = resservie depuis le cache, sans recherche ni LLM
}

// Les événements que NOTRE API envoie au front pendant une question en streaming.
export type AskStreamEvent =
  | { type: "status"; status: "searching" | "thinking" | "writing" }
  | { type: "text_delta"; text: string }
  | ({ type: "done" } & AskResult); // le done FAIT FOI : texte final, citations vérifiées, sortie contrôlée

export const NO_ANSWER_MESSAGE =
  "Je ne trouve pas la réponse dans la documentation. Je transmets votre question à un agent du support.";

const CITATION = /\[([^\]\s]+#\d+)\]/g; // [factura/plans-et-tarifs#2]

// Le RAG classique : chercher, puis faire répondre le LLM avec les sources trouvées, puis vérifier.
export class AskService {
  constructor(
    private readonly retriever: Retriever,
    private readonly llm: LlmProvider,
    private readonly streamer: LlmStreamProvider,
    private readonly k = 5,
  ) {}

  // Version « réponse complète » (script, éval).
  async ask(rawQuestion: string, filter: SearchFilter): Promise<AskResult> {
    // 1re ligne : la question masquée est la SEULE qui voyage ensuite (embeddings, LLM, résultat).
    const { text: question, kinds: redactions } = redactSensitive(rawQuestion);
    const { chunks, retrievalMs } = await this.retrieve(question, filter);
    if (chunks.length === 0) return noAnswer(null, { retrievalMs, llmMs: 0 }, [], redactions);

    const llmStarted = performance.now();
    const response = await this.llm.complete(askRequest(question, chunks));
    const llmMs = performance.now() - llmStarted;

    return finish(response, chunks, { retrievalMs, llmMs }, filter.tenantId, redactions);
  }

  // Version streaming (route POST /ask). Mêmes étapes, mais le texte part à l'écran au fil de l'eau.
  async *stream(rawQuestion: string, filter: SearchFilter, signal?: AbortSignal): AsyncIterable<AskStreamEvent> {
    const started = performance.now();
    const { text: question, kinds: redactions } = redactSensitive(rawQuestion);

    yield { type: "status", status: "searching" };
    const { chunks, retrievalMs } = await this.retrieve(question, filter);
    if (chunks.length === 0) {
      yield { type: "done", ...noAnswer(null, { retrievalMs, llmMs: 0 }, [], redactions) };
      return;
    }
    // L'utilisateur est parti pendant la recherche : on n'ouvre pas un appel LLM que personne ne lira.
    if (signal?.aborted) throw new LlmError("aborted", "Appel annulé");

    yield { type: "status", status: "thinking" };
    const llmStarted = performance.now();
    let text = "";
    let shown = false; // a-t-on commencé à afficher le texte ?
    let firstTokenMs: number | undefined;

    for await (const event of this.streamer.stream(askRequest(question, chunks), signal)) {
      if (event.type === "text_delta") {
        text += event.text;
        if (shown) {
          yield { type: "text_delta", text: event.text };
          continue;
        }
        // Tant que le début du texte PEUT encore être le marqueur, on retient : il ne doit jamais s'afficher.
        if (couldBeMarker(text) || isNoAnswer(text)) continue;
        shown = true;
        firstTokenMs = performance.now() - started;
        yield { type: "status", status: "writing" };
        yield { type: "text_delta", text }; // tout ce qu'on avait retenu, d'un coup
      } else {
        const timings = { retrievalMs, llmMs: performance.now() - llmStarted, firstTokenMs };
        yield { type: "done", ...finish(event.response, chunks, timings, filter.tenantId, redactions) };
      }
    }
  }

  private async retrieve(question: string, filter: SearchFilter) {
    // Le filtre (tenant, audiences) vient de l'appelant (le JWT), jamais de la question.
    const started = performance.now();
    const results = await this.retriever.search(question, filter, this.k);
    return { chunks: results.map((r) => r.chunk), retrievalMs: performance.now() - started };
  }
}

function askRequest(question: string, chunks: KnowledgeChunk[]): LlmRequest {
  return {
    operation: "kb.ask",
    system: ASK_SYSTEM,
    messages: [{ role: "user", content: buildAskMessage(question, chunks) }],
    maxTokens: 1500, // 800 coupait les questions multi_doc avec calcul (QA-093) : mesuré en 2.8c
    effort: "low"
  };
}

// Les vérifications communes aux deux versions, faites sur la réponse COMPLÈTE.
function finish(
  response: LlmResponse,
  chunks: KnowledgeChunk[],
  timings: AskTimings,
  tenantId: string,
  redactions: SensitiveKind[],
): AskResult {
  const raw = response.text.trim();
  if (response.stopReason !== "end_turn" || raw === "") {
    throw new LlmError("invalid_output", `Réponse inutilisable (stopReason=${response.stopReason})`);
  }
  const context = chunks.map((c) => c.id);
  if (isNoAnswer(raw)) return noAnswer(response.model, timings, context, redactions);

  // On ne fait pas confiance au TEXTE non plus : liens, images, secrets sont contrôlés par le code.
  const guarded = guardOutput(raw, tenantId);
  if (guarded.blocked) {
    return {
      answered: false, answer: guarded.text, citations: [], context,
      outputFlags: guarded.flags, redactions, model: response.model, timings,
    };
  }

  // On ne fait pas confiance aux citations : on ne garde que les ids qu'on a VRAIMENT fournis.
  const text = guarded.text;
  return {
    answered: true, answer: text, citations: extractCitations(text, chunks), context,
    outputFlags: guarded.flags, redactions, model: response.model, timings,
  };
}

function noAnswer(model: string | null, timings: AskTimings, context: string[], redactions: SensitiveKind[]): AskResult {
  return { answered: false, answer: NO_ANSWER_MESSAGE, citations: [], context, outputFlags: [], redactions, model, timings };
}

function isNoAnswer(text: string): boolean {
  return text.includes(NO_ANSWER);
}

// "", "PAS", "PAS_DE_" : on ne peut pas encore savoir. "Pour…", "En cas…" : ce n'est pas le marqueur.
function couldBeMarker(text: string): boolean {
  const start = text.trimStart();
  return start.length < NO_ANSWER.length && NO_ANSWER.startsWith(start);
}

export function extractCitations(text: string, provided: KnowledgeChunk[]): Citation[] {
  const byId = new Map(provided.map((c) => [c.id, c]));
  const cited = new Set([...text.matchAll(CITATION)].map((m) => m[1] ?? ""));
  return [...cited]
    .map((id) => byId.get(id))
    .filter((c): c is KnowledgeChunk => c !== undefined) // une citation inventée est ignorée
    .map((c) => ({ chunkId: c.id, documentId: c.documentId, title: c.title, section: c.section }));
}