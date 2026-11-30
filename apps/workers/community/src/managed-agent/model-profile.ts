import { CRYPTO_SUPPORT_MODEL, CRYPTO_SUPPORT_WORKSPACE, DEFAULT_SUPPORT_MODEL, LEGACY_SUPPORT_MODEL, type SupportModel } from "@templ/chat/support-models";
import { MANAGED_AGENT_LIMITS } from "@templ/chat/managed-agent";

export type CryptoModel = typeof CRYPTO_SUPPORT_MODEL | typeof DEFAULT_SUPPORT_MODEL;
export type SupportProfile =
  | { desk: "crypto"; model: typeof CRYPTO_SUPPORT_MODEL; terraAdmittedAt?: never }
  | { desk: "crypto"; model: typeof DEFAULT_SUPPORT_MODEL; terraAdmittedAt: number }
  | { desk: "workspace"; model: typeof DEFAULT_SUPPORT_MODEL | typeof LEGACY_SUPPORT_MODEL };

export function currentCryptoTurn(admittedAt: unknown, now: number): admittedAt is number {
  return typeof admittedAt === "number" && Number.isSafeInteger(admittedAt) && admittedAt > 0 &&
    admittedAt <= now && now - admittedAt < MANAGED_AGENT_LIMITS.handoffDeadlineMs;
}

export function supportProfile(
  room: string,
  state: { sponsoredResearch?: boolean; prepaidModel?: SupportModel; cryptoTerraAdmittedAt?: number },
  now = Date.now(),
): SupportProfile {
  if (room === "room:" + CRYPTO_SUPPORT_WORKSPACE && state.sponsoredResearch === true) {
    if (currentCryptoTurn(state.cryptoTerraAdmittedAt, now))
      return { desk: "crypto", model: DEFAULT_SUPPORT_MODEL, terraAdmittedAt: state.cryptoTerraAdmittedAt };
    return { desk: "crypto", model: CRYPTO_SUPPORT_MODEL };
  }
  return { desk: "workspace", model: state.prepaidModel === DEFAULT_SUPPORT_MODEL ? DEFAULT_SUPPORT_MODEL : LEGACY_SUPPORT_MODEL };
}

export function supportOutputTokens(desk: SupportProfile["desk"]) {
  return desk === "crypto" ? 4096 : MANAGED_AGENT_LIMITS.maxOutputTokens;
}
