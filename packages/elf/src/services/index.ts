import type { Service } from "@non/shared";
import { contractExplainerService } from "./contract-explainer.js";
import { counterpartyCheckService } from "./counterparty-check.js";
import { newsToSignalService } from "./news-to-signal.js";
import { tokenBriefService } from "./token-brief.js";
import type { ServiceDef } from "./types.js";

export const SERVICE_DEFS: Record<Service, ServiceDef<unknown>> = {
  "token-brief": tokenBriefService as ServiceDef<unknown>,
  "counterparty-check": counterpartyCheckService as ServiceDef<unknown>,
  "news-to-signal": newsToSignalService as ServiceDef<unknown>,
  "contract-explainer": contractExplainerService as ServiceDef<unknown>,
};
