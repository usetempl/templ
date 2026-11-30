import { CRYPTO_SUPPORT_MODEL, CRYPTO_SUPPORT_WORKSPACE, DEFAULT_SUPPORT_MODEL } from "@templ/chat/support-models";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { expect, vi } from "vitest";
import type { Env } from "../src/common";
import { managedRoomRoute } from "../src/managed-agent/room";
import type { ConversationContext } from "../src/team-conversations";
import { activeWorkspaceFlags, expireWorkspaceFlags, featureOn, operatorFlagsRoute, roomWorkspaceFlagsRequest, setWorkspaceFlag } from "../src/workspace-flags";
import { Memory, txn } from "./case-memory";

vi.mock("@templ/chat/support-models", async (original) => ({
  ...await original<typeof import("@templ/chat/support-models")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000001",
}));

const operator = "0x1111111111111111111111111111111111111111";
const neighbor = "01990000-0000-7000-8000-000000000002";
const visitor = "0x2222222222222222222222222222222222222222";
const modelFlag = "cryptoTerraReplies";

simulate("only a signed-in operator can switch the funded Crypto Help desk; expiration and revocation restore the default", async random => {
  const now = Date.UTC(2026, 10, 30) + random.int(1, 999_999);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const until = now + random.int(1, 120) * 60_000;
    const env = {
      APP_ORIGIN: "https://usetempl.com",
      CONTACT_ADMIN_PRINCIPALS: operator,
      MANAGED_AGENT_ENABLED: "true",
      RELEASED_FEATURES: JSON.stringify([modelFlag]),
    };
    const input = {
      key: modelFlag, on: true, operator, authMethod: "wallet", authenticatedAt: now,
      until: new Date(until).toISOString(), reason: "Synthetic Crypto Help qualification",
    };
    const desk = new Memory();
    const other = new Memory();
    const room = (id: string) => ({ room: { id, creator: operator, manager: operator } });
    await desk.put("native-room", room(CRYPTO_SUPPORT_WORKSPACE));
    await other.put("native-room", room(neighbor));
    const enabled = () => featureOn(env, txn(desk), modelFlag);
    const displayedModel = async () => {
      const response = await managedRoomRoute(txn(desk), {
        room: "room:" + CRYPTO_SUPPORT_WORKSPACE, pathname: "/conversations/managed", method: "GET",
        query: new URLSearchParams(), body: {}, viewer: { principalId: operator, isManager: true }, now: Date.now(),
        mediaEnv: { ...env, SUPPORT_KNOWLEDGE: {
          idFromName: (id: string) => id, get: () => ({ fetch: () => Response.json({ spend: {}, golden: {} }) }),
        } },
      } as unknown as ConversationContext, { team: true, authorize: async () => { throw Error("Unexpected thread read"); } });
      return (await response!.json<{ model: string }>()).model;
    };
    const change = (extra: Record<string, unknown> = {}) => setWorkspaceFlag(txn(desk), env, { ...input, ...extra }, now);
    expect(await enabled()).toBe(false);
    await expect(change()).rejects.toMatchObject({ status: 409 });
    await desk.put("product-sponsored-support-v1", true);
    await expect(change()).rejects.toMatchObject({ status: 409 });
    await change({ key: "cryptoSupportResearch", until: new Date(until + 60_000).toISOString() });
    expect(await displayedModel()).toBe(CRYPTO_SUPPORT_MODEL);
    await expect(change({ operator: visitor })).rejects.toMatchObject({ status: 403 });
    await expect(change({ operator: visitor, scopeGrantId: "unissued" })).rejects.toMatchObject({ status: 404 });
    await expect(change({ authMethod: "email" })).rejects.toMatchObject({ status: 403 });
    await expect(change({ authenticatedAt: now + 1 })).rejects.toMatchObject({ status: 403 });
    await expect(setWorkspaceFlag(txn(other), env, input, now)).rejects.toMatchObject({ status: 403 });
    const api = {
      ...env,
      ROOMS: {
        idFromName: (name: string) => name,
        get: (id: string) => ({
          fetch: async (request: Request) => {
            expect(id).toBe("native-room:" + CRYPTO_SUPPORT_WORKSPACE);
            return roomWorkspaceFlagsRequest(txn(desk), env, await request.json(), now);
          },
        }),
      },
    } as unknown as Env;
    const viaForm = (principalId: typeof operator | typeof visitor) => operatorFlagsRoute(
      new Request("https://usetempl.com/operator/flags", {
        method: "POST", body: JSON.stringify({
          workspace: CRYPTO_SUPPORT_WORKSPACE, key: modelFlag, on: true, until: input.until, reason: input.reason,
        }),
      }), api, { session: async () => ({ principalId, servicePrincipals: [principalId], authenticatedAt: now, authMethod: "wallet" as const }) },
    );
    await expect(viaForm(visitor)).rejects.toMatchObject({ status: 404 });
    expect((await viaForm(operator))?.status).toBe(200);
    const active = (await activeWorkspaceFlags(txn(desk), now, env)).find(flag => flag.key === modelFlag);
    expect(active).toMatchObject({ key: modelFlag, on: true, reason: input.reason, operator, until: input.until });
    expect(await enabled()).toBe(true);
    expect(await displayedModel()).toBe(DEFAULT_SUPPORT_MODEL);
    expect(await featureOn(env, txn(other), modelFlag)).toBe(false);
    expect(await featureOn({ ...env, MANAGED_AGENT_ENABLED: "false" }, txn(desk), modelFlag)).toBe(false);
    await expect(change({ on: false, expectedFlag: { ...active, until: "stale" } })).rejects.toMatchObject({ status: 409 });
    await change({ on: false, expectedFlag: active });
    expect(await enabled()).toBe(false);
    expect(await displayedModel()).toBe(CRYPTO_SUPPORT_MODEL);
    await change();
    clock.mockReturnValue(until);
    expect(await enabled()).toBe(false);
    expect(await displayedModel()).toBe(CRYPTO_SUPPORT_MODEL);
    await expireWorkspaceFlags(txn(desk), until);
    const audit = [...(await desk.list({ prefix: "room-audit-access-v1:" })).values()];
    expect(audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ actor: operator, target: modelFlag, after: expect.objectContaining({ on: true, reason: input.reason }) }),
      expect.objectContaining({ actor: operator, target: modelFlag, after: expect.objectContaining({ on: false, reason: input.reason }) }),
      expect.objectContaining({ target: modelFlag, after: expect.objectContaining({ on: false, reason: "expired" }) }),
    ]));
  } finally { clock.mockRestore(); }
}, { runs: 4 });
