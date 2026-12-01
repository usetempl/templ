import { afterEach, expect, vi } from "vitest";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import {
  appDraftBudget,
  appDraftConfiguration,
} from "../src/app-telegram-budget";
import {
  runnerDeps,
  type ManagedKnowledgeEnv,
} from "../src/managed-agent/knowledge-hooks";
import { probeAiConnection } from "../src/managed-agent/provider-probe";
import type { RoomClient } from "../src/managed-agent/room-client";
import { templSpendRequest, workspaceSpend } from "../src/managed-agent/store";
import { trialPractice } from "../src/managed-agent/trial-practice";
import { addSource } from "../src/support-knowledge-kb";
import {
  KnowledgeError,
  ensureSchema,
  writeMeta,
} from "../src/support-knowledge-schema";
import { Memory } from "./case-memory";
import { knowledgeTestDb } from "./knowledge-sqlite";

vi.mock("@templ/chat/support-models", async (original) => ({
  ...await original<typeof import("@templ/chat/support-models")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000001",
}));

const T = Date.UTC(2026, 10, 27, 12);
const ORDINARY_ROOM = "room:01990000-0000-7000-8000-00000000000a";
const DESK_ROOM = "room:" + CRYPTO_SUPPORT_WORKSPACE;
const QUESTION = "Where can I export my case?";
const ANSWER = "You can export the case from the inbox.";
const UNFINISHED = "AI could not finish this practice question.";
const UNCHECKED = "AI could not check this practice answer.";
const MODELS = ["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6.2-sol"];
/** What each line asks the provider for. */
const ORDINARY = {
  gateway: "openai/gpt-6.1-terra",
  model: "gpt-6.1-terra",
  effort: "low",
  maxOutput: 8000,
};
const DESK = {
  gateway: "openai/gpt-6.2-sol",
  model: "gpt-6.2-sol",
  effort: "xhigh",
  maxOutput: 4096,
};
const usage = {
  input_tokens: 100,
  output_tokens: 10,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 0 },
};
type Asked = typeof ORDINARY;
type Body = {
  model: string;
  reasoning: { effort: string };
  max_output_tokens: number;
  text: { format: { type: string } };
  input: { content: { text: string }[] }[];
};
const matched = (reply: string, model: string) =>
  reply === model || reply === "openai/" + model;

/** Records each request and answers as the next queued model. */
function provider(asked: Asked[], replies: string[]) {
  return {
    async run(gateway: string, body: Body) {
      asked.push({
        gateway,
        model: body.model,
        effort: body.reasoning.effort,
        maxOutput: body.max_output_tokens,
      });
      let text = "OK";
      if (body.text.format.type === "json_schema") {
        const input = JSON.parse(body.input[0].content[0].text);
        text = JSON.stringify({
          action: "reply",
          confidence: "high",
          handoffReason: null,
          facts: [],
          claims: [],
          comparisons: [],
          summary: "",
          sources: (input.passages as { sourceId: string }[]).map(
            (passage) => passage.sourceId,
          ),
          text: input.answer === undefined ? ANSWER : "Supported.",
        });
      }
      return {
        model: replies.shift(),
        status: "completed",
        service_tier: "default",
        usage,
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      };
    },
  };
}

const namespace = (
  fetcher: (id: string, request: Request) => Promise<Response>,
) =>
  ({
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        fetcher(id, input instanceof Request ? input : new Request(input, init)),
    }),
  }) as unknown as DurableObjectNamespace;
const features = (values: Record<string, boolean>) =>
  namespace(async () => Response.json({ features: values }));

afterEach(() => {
  vi.useRealTimers();
});

simulate(
  "paid and trial AI use their chosen models and an unconfigured bridge spends nothing",
  async (draw) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    const asked: Asked[] = [];
    const replies: string[] = [];
    const ai = provider(asked, replies);
    /** The requested model, its Cloudflare ID or another line's model. */
    const reply = (model: string) =>
      draw.pick([model, "openai/" + model, ...MODELS.filter((other) => other !== model)]);
    const company = new Memory();
    const meter = namespace(async (id, request) => {
      expect(id).toBe("managed-spend:v1");
      try {
        return Response.json(
          await templSpendRequest(
            company as unknown as DurableObjectStorage,
            await request.json(),
            Date.now(),
          ),
        );
      } catch {
        return new Response("Refused", { status: 400 });
      }
    });
    const databases: ReturnType<typeof knowledgeTestDb>[] = [];
    const workspace = async (room: string) => {
      const db = knowledgeTestDb();
      databases.push(db);
      ensureSchema(db, T);
      writeMeta(db, "room", room);
      const deps = await runnerDeps(db, {
        AI: ai,
        MANAGED_AGENT_GATEWAY_ID: "templ-support",
        CRYPTO_SOLANA_RPC_KEY: "synthetic-solana-archive-test-key",
        ROOMS: features({}),
      } as unknown as ManagedKnowledgeEnv);
      expect(typeof deps?.chainRead).toBe(room === DESK_ROOM ? "function" : "undefined");
      return { db, prepaidModel: deps!.prepaidModel! };
    };
    /** The customer's prepaid ledger, reached only by paid AI. */
    const billing = (posts: Record<string, unknown>[]): RoomClient => ({
      async get() {
        return { status: 404, body: {} };
      },
      async post(path, body) {
        const reserve = path.endsWith("/reserve");
        posts.push({
          path,
          model: body.model,
          ...(reserve
            ? { maxOutputTokens: body.maxOutputTokens }
            : { outcome: body.outcome }),
        });
        return {
          status: 200,
          body: reserve
            ? { mode: "prepaid", admitted: true }
            : { mode: "prepaid", chargedUsdNanos: "1000" },
        };
      },
    });
    const ask = {
      system: "Use only the supplied support facts.",
      user: JSON.stringify({
        question: QUESTION,
        passages: [{ sourceId: "faq-exports", text: ANSWER }],
      }),
    };
    try {
      for (const line of draw.shuffle([
        "trial",
        "paid",
        "unsponsored desk",
        "operator-selected desk",
        "expired desk turn",
        "ordinary neighbor with a desk timestamp",
        "desk",
        "connection check",
        "unconfigured bridge",
      ] as const)) {
        asked.length = 0;
        replies.length = 0;
        if (line === "trial") {
          const db = knowledgeTestDb();
          databases.push(db);
          ensureSchema(db, T);
          addSource(db, { kind: "faq", title: "Exports", text: ANSWER }, T);
          const [answer, check] = [reply(ORDINARY.model), reply(ORDINARY.model)];
          replies.push(answer, check);
          const funded: string[] = [];
          const result = await trialPractice(
            db,
            {
              MANAGED_AGENT_ENABLED: "true",
              SUPPORT_TRIAL_AI_PRACTICE_ENABLED: "true",
              MANAGED_AGENT_GATEWAY_ID: "templ-support",
              MANAGED_AGENT_SPEND_CAP_USD_CENTS: "50000",
              AI: ai,
            } as unknown as ManagedKnowledgeEnv,
            {
              async reserve() {
                funded.push("reserve");
                return true;
              },
              async settle() {
                funded.push("settle");
              },
              async release() {
                funded.push("release");
              },
            },
            { requestId: crypto.randomUUID(), question: QUESTION },
          ).then(
            (value) => (value as { answer?: string | null }).answer,
            (error: unknown) =>
              error instanceof KnowledgeError ? error.message : String(error),
          );
          const calls = matched(answer, ORDINARY.model) ? 2 : 1;
          expect(result, line).toBe(
            !matched(answer, ORDINARY.model)
              ? UNFINISHED
              : !matched(check, ORDINARY.model)
                ? UNCHECKED
                : ANSWER,
          );
          // Templ funds each practice call. No customer ledger exists here.
          expect(asked, line).toEqual(Array(calls).fill(ORDINARY));
          expect(funded, line).toEqual(
            Array(calls).fill(["reserve", "settle"]).flat(),
          );
        } else if (line === "unconfigured bridge") {
          const charge = vi.fn(async () => Response.json({}));
          const env = {
            SUPPORT_AI_DRAFTS_ENABLED: "true",
            MANAGED_AGENT_GATEWAY_ID: "templ-support",
            MANAGED_AGENT_SPEND_CAP_USD_CENTS: "50000",
            ROOMS: features({ aiDrafts: true, appTelegramDrafts: true }),
            SUPPORT_KNOWLEDGE: namespace(charge),
            COST_METRICS: namespace(charge),
          } as unknown as Parameters<typeof appDraftBudget>[0];
          const workspace = ORDINARY_ROOM.slice("room:".length);
          expect(await appDraftConfiguration(env, workspace)).toBeNull();
          expect(await appDraftBudget(env, {
            op: "start", workspace, attemptId: crypto.randomUUID(),
            startedAt: new Date(T).toISOString(), requestBytes: 128,
            requestSha256: "d".repeat(64),
          })).toMatchObject({ admitted: false, recorded: false });
          expect(asked, line).toEqual([]);
          expect(charge).not.toHaveBeenCalled();
        } else if (line === "connection check") {
          const model = reply(ORDINARY.model);
          replies.push(model);
          const probe = await probeAiConnection({
            AI: ai as unknown as Pick<Ai, "run">,
            SUPPORT_KNOWLEDGE: meter,
            MANAGED_AGENT_GATEWAY_ID: "templ-support",
            MANAGED_AGENT_SPEND_CAP_USD_CENTS: "50000",
          });
          // The operator's check sends the ordinary request, so its verdict is the paid line's.
          expect(asked, line).toEqual([{ ...ORDINARY, maxOutput: 512 }]);
          expect(probe, model).toMatchObject(
            matched(model, ORDINARY.model)
              ? { connected: true, model: "gpt-6.1-terra" }
              : { connected: false, reason: "model-mismatch", model: "unknown" },
          );
        } else {
          const ordinary = line === "paid" || line === "ordinary neighbor with a desk timestamp";
          const room = ordinary ? ORDINARY_ROOM : DESK_ROOM;
          // Only the desk workspace's own sponsored line takes the desk policy.
          const candidate = line === "operator-selected desk" || line === "expired desk turn";
          const sponsored = line === "desk" || candidate || (ordinary && draw.chance(0.5));
          const policy = line === "desk" ? DESK : candidate ? { ...ORDINARY, maxOutput: DESK.maxOutput } : ORDINARY;
          const { db, prepaidModel } = await workspace(room);
          const posts: Record<string, unknown>[] = [];
          const model = reply(policy.model);
          replies.push(model);
          const admittedAt = candidate || line === "ordinary neighbor with a desk timestamp" ? T - (line === "expired desk turn" ? 90_000 : 1) : undefined;
          const result = await prepaidModel(billing(posts), sponsored, "gpt-6.1-terra", admittedAt)(ask);
          if (line === "expired desk turn") {
            expect(result).toMatchObject({ kind: "failed", providerAttempted: false });
            expect(asked).toEqual([]);
            expect(workspaceSpend(db, T).record.calls).toBe(0);
            continue;
          }
          const ok = matched(model, policy.model);
          const label = `${line} answered as ${model}`;
          expect(asked, label).toEqual([policy]);
          expect(result, label).toMatchObject(
            ok
              ? { kind: "answer", model: policy.model, standardModel: policy.model }
              : { kind: "failed", standardModel: policy.model, standardUsage: null },
          );
          if (line === "desk" || candidate) {
            // Templ sponsors the desk from the desk's own meter. No customer is billed.
            expect(posts, label).toEqual([]);
            expect(workspaceSpend(db, T).record, label).toEqual({
              spentCents: expect.any(Number),
              calls: 1,
              reservations: {},
            });
          } else
            expect(posts, label).toEqual([
              {
                path: "/private/prepaid-ai/reserve",
                model: "gpt-6.1-terra",
                maxOutputTokens: 8000,
              },
              {
                path: "/private/prepaid-ai/settle",
                model: ok ? "gpt-6.1-terra" : model,
                outcome: ok ? "completed" : "failed",
              },
            ]);
        }
      }
    } finally {
      for (const db of databases) db.raw.close();
    }
  },
  { timeout: 30_000 },
);
