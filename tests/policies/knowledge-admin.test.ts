import { describe, expect, it } from "vitest";
import type { AuthContext } from "../../src/auth/auth-context.js";
import { canManageKnowledge, canPublish } from "../../src/policies/knowledge-admin.js";

const admin = (userId: string): AuthContext => ({ userId, tenantId: "factura", role: "admin" });

describe("policies/knowledge-admin", () => {
  it("seul un admin gère la base de connaissances", () => {
    expect(canManageKnowledge(admin("admin-1"))).toBe(true);
    expect(canManageKnowledge({ userId: "lead-1", tenantId: "factura", role: "head_of_support" })).toBe(false);
  });

  it("4 yeux : un autre admin peut publier, celui qui a importé non", () => {
    expect(canPublish(admin("admin-2"), { uploadedBy: "admin-1" })).toEqual({ allowed: true });
    expect(canPublish(admin("admin-1"), { uploadedBy: "admin-1" })).toEqual({ allowed: false, reason: "self_publication" });
  });

  it("un non-admin ne publie pas, même s'il n'a pas importé le document", () => {
    expect(canPublish({ userId: "agent-1", tenantId: "factura", role: "agent" }, { uploadedBy: "admin-1" })).toEqual({
      allowed: false,
      reason: "not_admin",
    });
  });
});