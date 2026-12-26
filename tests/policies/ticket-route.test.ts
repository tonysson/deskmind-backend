import { describe, expect, it } from "vitest";
import { chooseTicketRoute } from "../../src/policies/ticket-route.js";

describe("chooseTicketRoute", () => {
  it("un double prélèvement seul part dans le workflow", () => {
    expect(chooseTicketRoute({ category: "double_charge", remaining: [] })).toBe("double_charge_workflow");
  });

  it("s'il reste une demande, tout le ticket va à l'agent", () => {
    expect(chooseTicketRoute({ category: "double_charge", remaining: ["PDF en panne"] })).toBe("agent");
  });

  it("une autre catégorie va à l'agent", () => {
    expect(chooseTicketRoute({ category: "other", remaining: [] })).toBe("agent");
  });
});