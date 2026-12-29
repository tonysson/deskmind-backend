import { readFile } from "node:fs/promises";
import { z } from "zod";

// Le format du CRM de Factura (snake_case, champs qu'on n'utilise pas). Validé à la lecture :
// si le CRM change de format, on le voit ici, pas au milieu d'une réponse de l'agent.
const crmRecordSchema = z.object({
  id: z.string(),
  tenant: z.string(),
  company: z.string(),
  contact: z.object({ email: z.string() }), // 9.1b : lu pour RECONNAÎTRE un client, jamais renvoyé
  plan: z.string(), // chaque tenant a ses propres plans (Factura : starter…enterprise, Stocky : solo, team, scale)
  billing_cycle: z.enum(["monthly", "annual"]),
  seats: z.number().int(),
  signup_date: z.string(),
  renewal_date: z.string(),
  status: z.enum(["active", "past_due", "canceled"]),
  app_version: z.string(),
  pay_enabled: z.boolean(),
  notes: z.string().nullable(),
});

// Le type DeskMind : seulement ce dont le support a besoin. Pas de contact (e-mail, téléphone),
// pas de SIREN, pas de score de santé : ce qui n'est pas lu ne peut pas fuiter.
export interface CustomerAccount {
  id: string;
  company: string;
  plan: string;
  billingCycle: "monthly" | "annual";
  seats: number;
  status: "active" | "past_due" | "canceled";
  signupDate: string;
  renewalDate: string;
  appVersion: string;
  payEnabled: boolean;
  notes: string | null;
}

// Le contrat. Le tenant est OBLIGATOIRE : impossible de lire un client sans dire pour quel tenant.
export interface CrmClient {
  getAccount(tenantId: string, customerId: string): Promise<CustomerAccount | null>;
}

// 9.1b : « à qui appartient cette adresse ? » À part de CrmClient : les outils de l'agent ne reçoivent pas ce moyen de
// chercher un client par son adresse. L'agent travaille sur le client du ticket, et sur lui seul.
export interface CustomerDirectory {
  findCustomerIdByEmail(tenantId: string, email: string): Promise<string | null>;
}

function toAccount(r: z.infer<typeof crmRecordSchema>): CustomerAccount {
  return {
    id: r.id,
    company: r.company,
    plan: r.plan,
    billingCycle: r.billing_cycle,
    seats: r.seats,
    status: r.status,
    signupDate: r.signup_date,
    renewalDate: r.renewal_date,
    appVersion: r.app_version,
    payEnabled: r.pay_enabled,
    notes: r.notes,
  };
}

// Simule le CRM avec le fichier du kit. En production : un client HTTP vers l'API du CRM,
// avec le MÊME contrat. Le reste du code ne voit pas la différence.
export class JsonFileCrmClient implements CrmClient, CustomerDirectory {
  private readonly records: z.infer<typeof crmRecordSchema>[];

  constructor(records: z.infer<typeof crmRecordSchema>[]) {
    this.records = records;
  }

  static async load(path: string): Promise<JsonFileCrmClient> {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    return new JsonFileCrmClient(z.array(crmRecordSchema).parse(raw));
  }

  async getAccount(tenantId: string, customerId: string): Promise<CustomerAccount | null> {
    // Le filtre tenant est DANS la recherche : un client d'un autre tenant est « introuvable », pas « interdit »
    // (on ne confirme même pas qu'il existe).
    const record = this.records.find((r) => r.tenant === tenantId && r.id === customerId);
    return record ? toAccount(record) : null;
  }

  // Deux clients pour une même adresse : on ne devine pas, le ticket reste sans client.
  async findCustomerIdByEmail(tenantId: string, email: string): Promise<string | null> {
    const wanted = email.trim().toLowerCase();
    const matches = this.records.filter((r) => r.tenant === tenantId && r.contact.email.toLowerCase() === wanted);
    return matches.length === 1 ? matches[0]!.id : null;
  }
}