import { pino } from "pino";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { AgentService } from "../../src/services/agent-service.js";

// Pour les tests qui ne s'intéressent pas à l'agent mais doivent construire l'application.
export function unusedAgentService(): AgentService {
  const silent = pino({ level: "silent" });
  return new AgentService(new FakeLlmProvider(), new ToolRegistry([], { logger: silent }), { logger: silent });
}