import { randomUUID } from "node:crypto";
import { pino } from "pino";
import sharp from "sharp";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider, type FakeTurn } from "../src/llm/fake-llm-provider.js";
import type { NewAttachment, TicketAttachment, TicketAttachmentRepository } from "../src/repositories/ticket-attachment-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { ImageReader } from "../src/services/image-reader.js";
import { TicketAttachmentService } from "../src/services/ticket-attachment-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { Ticket } from "../src/types/ticket.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const ticket: Ticket = {
  id: "t1", tenantId: "factura", subject: "s", body: "b", status: "open", priority: null, createdAt: "2026-12-28T00:00:00Z",
};
const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#0a7" } });

function setup(turns: FakeTurn[] = []) {
  const llm = new FakeLlmProvider(turns);
  const rows: (NewAttachment & TicketAttachment)[] = [];
  const attachments: TicketAttachmentRepository = {
    list: async (tenantId, ticketId) => rows.filter((r) => r.tenantId === tenantId && r.ticketId === ticketId),
    content: async (tenantId, ticketId, id) =>
      rows.find((r) => r.tenantId === tenantId && r.ticketId === ticketId && r.id === id)?.content ?? null,
    add: async (attachment) => {
      const row = { ...attachment, id: randomUUID(), createdAt: new Date(), facts: null };
      rows.push(row);
      return row;
    },
    saveFacts: async (_tenantId, _ticketId, id, facts) => {
      rows.find((r) => r.id === id)!.facts = facts;
    },
  };
  const ticketService = new TicketService(new InMemoryTicketRepository([ticket, { ...ticket, id: "clos", status: "closed", resolution: "r" }]));
  const service = new TicketAttachmentService(ticketService, attachments, new ImageReader(llm));
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    ticketAttachmentService: service,
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: pino({ level: "silent" }),
  });
  const bearer = async (tenantId: string) => `Bearer ${await signDevToken(SECRET, { userId: "alice", tenantId, role: "agent" })}`;
  const upload = async (bytes: Buffer, { id = "t1", tenantId = "factura", name = "capture.png" } = {}) =>
    request(app).post(`/tickets/${id}/attachments`).set("Authorization", await bearer(tenantId)).attach("file", bytes, name);
  const get = async (path: string, tenantId = "factura") => request(app).get(path).set("Authorization", await bearer(tenantId));
  const read = async (id: string, tenantId = "factura") =>
    request(app).post(`/tickets/t1/attachments/${id}/facts`).set("Authorization", await bearer(tenantId));
  return { upload, get, read, rows, llm, service };
}

describe("/tickets/:id/attachments (9.2a)", () => {
  it("reçoit un PNG, le rend en WebP réduit, et seulement à son client", async () => {
    const { upload, get } = setup();
    const added = await upload(await solid(3_000, 1_500).png().toBuffer());
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ width: 2_000, height: 1_000 });

    const path = `/tickets/t1/attachments/${added.body.id}`;
    const image = await get(path);
    expect(image.headers["content-type"]).toBe("image/webp");
    expect((await sharp(image.body as Buffer).metadata()).format).toBe("webp");
    expect((await get(path, "stocky")).status).toBe(404);
    expect((await get("/tickets/t1/attachments", "stocky")).status).toBe(404);
  });

  it("retire les données cachées d'une photo", async () => {
    const { upload, rows } = setup();
    const photo = await solid(50, 50).jpeg().withExif({ IFD0: { Copyright: "SECRET-CACHE" } }).toBuffer();
    expect(photo.includes("SECRET-CACHE")).toBe(true);
    await upload(photo, { name: "photo.jpg" });
    expect(rows[0]!.content.includes("SECRET-CACHE")).toBe(false);
    expect((await sharp(rows[0]!.content).metadata()).exif).toBeUndefined();
  });

  it("refuse un faux PNG, un SVG, une image abîmée, un ticket clos, une 6e image, un autre client", async () => {
    const { upload, rows } = setup();
    const png = await solid(400, 400).png().toBuffer();
    expect((await upload(Buffer.from("<script>alert(1)</script>"))).status).toBe(400);
    expect((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { name: "x.svg" })).status).toBe(400);
    expect((await upload(png.subarray(0, 60))).status).toBe(400);
    expect((await upload(png, { id: "clos" })).status).toBe(409);
    expect((await upload(png, { tenantId: "stocky" })).status).toBe(404);
    expect(rows).toHaveLength(0);

    for (let i = 0; i < 5; i++) expect((await upload(png)).status).toBe(201);
    expect((await upload(png)).status).toBe(409);
  });
});

describe("POST /tickets/:id/attachments/:attachmentId/facts (9.2b)", () => {
  const facts = {
    description: "Un écran d'envoi de facture en erreur.",
    screen: "Envoi de la facture",
    errorMessage: "L'adresse e-mail du client est invalide.",
    errorCode: "FAC-412",
    references: ["F-2026-0112"],
  };
  const png = () => solid(400, 300).png().toBuffer();

  it("envoie l'image au modèle, sans outil ni texte du ticket, et ne la lit qu'une fois", async () => {
    const { upload, get, read, llm } = setup([JSON.stringify(facts)]);
    const { body: image } = await upload(await png());
    expect(image.facts).toBeNull();

    expect((await read(image.id)).body).toEqual(facts);
    expect((await read(image.id)).body).toEqual(facts);
    expect((await get("/tickets/t1/attachments")).body[0].facts).toEqual(facts);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.tools).toBeUndefined();
    expect(llm.calls[0]!.messages[0]!.content).toMatchObject([{ type: "image", mediaType: "image/webp" }, { type: "text" }]);
  });

  it("masque une carte lue dans l'image, et vide un champ blanc", async () => {
    const { upload, read } = setup([JSON.stringify({ ...facts, errorMessage: "Carte 4970 1234 5678 9012 refusée", errorCode: " " })]);
    const { body: image } = await upload(await png());
    expect((await read(image.id)).body).toMatchObject({ errorMessage: "Carte [carte •••• 9012] refusée", errorCode: null });
  });

  it("garde l'image si l'IA répond hors format, et permet de réessayer ; refuse un autre client", async () => {
    const { upload, read, rows } = setup(["pas du JSON", JSON.stringify(facts)]);
    const { body: image } = await upload(await png());
    expect((await read(image.id, "stocky")).status).toBe(404);
    expect((await read(image.id)).status).toBe(503);
    expect(rows[0]!.facts).toBeNull();
    expect((await read(image.id)).status).toBe(200);
  });

  it("9.2c : allFacts lit les images en retard, et une lecture en échec ne bloque pas les autres", async () => {
    const { upload, read, service, llm } = setup([JSON.stringify(facts), "pas du JSON"]);
    const { body: first } = await upload(await png());
    await read(first.id);
    await upload(await png());

    expect(await service.allFacts({ tenantId: "factura", userId: "alice", role: "agent" }, "t1")).toEqual([facts, null]);
    expect(llm.calls).toHaveLength(2); // la première n'est pas relue
  });
});