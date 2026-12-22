/* eslint-disable @typescript-eslint/no-explicit-any */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sql from "../src/lib/db";
import { hashPassword, getUserById } from "../src/lib/auth";
import { getCityCenterCoords } from "../src/lib/eta";
import {
  dietAllows,
  findConflictingAllergen,
  normalizeAllergens,
} from "../src/lib/guardrails";
import { runDeterministicTurn, isAmbiguousRequest } from "../src/lib/genieFallback";
import { runLlmAgentTurnForEval, type EvalTurnResult } from "../src/lib/genieAgent";

process.env.GENIE_NO_DELAY = "1";

const args = process.argv.slice(2);
function argVal(flag: string, fallback?: string) {
  const i = args.indexOf(flag);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const MODE: "deterministic" | "llm" =
  (argVal("--mode", process.env.EVAL_MODE || "auto") === "llm" ||
    (argVal("--mode", process.env.EVAL_MODE || "auto") === "auto" &&
      Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY)))
    ? "llm"
    : "deterministic";

const LIMIT = Math.max(
  1,
  Number(argVal("--limit", MODE === "llm" ? "25" : "40"))
);

async function createEvalUser(profile: any) {
  const diet = String(profile?.diet || "veg").toLowerCase();
  const allergens = normalizeAllergens(profile?.allergens || []);
  const city = String(profile?.city || "Bengaluru");
  const budget = Number(profile?.budget ?? 500);
  const email = `eval_${crypto.randomUUID()}@twiggy.test`;
  const pw = await hashPassword("eval-password");
  const ins = await sql`
    INSERT INTO users (email, password_hash, name)
    VALUES (${email}, ${pw}, 'Eval User')
    RETURNING id
  `;
  const userId = ins[0].id as string;
  const coords = await getCityCenterCoords(city);
  await sql`
    INSERT INTO profiles (user_id, diet, allergens, city, budget, address, lat, lng)
    VALUES (${userId}, ${diet}, ${allergens}, ${city}, ${budget}, ${city + " Central"}, ${coords.lat}, ${coords.lng})
  `;
  const u = await getUserById(userId);
  if (!u) throw new Error("Failed to create eval user");
  return u;
}

function eventsToTurnResult(events: any[]): EvalTurnResult {
  const toolCalls = events
    .filter((e) => e.type === "tool-call")
    .map((e) => ({ name: e.name, input: e.input }));
  const toolResults = events
    .filter((e) => e.type === "tool-result")
    .map((e) => ({ name: e.name, output: e.output }));
  const text = events
    .filter((e) => e.type === "text")
    .map((e) => e.delta)
    .join("")
    .trim();
  const prevResult = [...toolResults]
    .reverse()
    .find((r) => r.name === "preview_order" && r.output?.ok && r.output?.data?.confirmation_id);
  const preview = prevResult
    ? {
        confirmationId: prevResult.output.data.confirmation_id,
        requiresSecond: Boolean(prevResult.output.data.requires_second_confirm),
        total: Number(prevResult.output.data.cart?.total ?? 0),
      }
    : undefined;
  const placeResult = [...toolResults]
    .reverse()
    .find((r) => r.name === "place_order" && r.output?.ok && r.output?.data?.order?.id);
  return {
    text,
    toolCalls,
    toolResults,
    preview,
    orderId: placeResult?.output?.data?.order?.id,
  };
}

async function runTurn(
  user: any,
  history: { role: "user" | "assistant"; content: string }[],
  state: any
): Promise<EvalTurnResult> {
  if (MODE === "deterministic") {
    const events: any[] = [];
    const lastUserText = [...history].reverse().find((m) => m.role === "user")?.content || "";
    await runDeterministicTurn(user, lastUserText, state, (e: any) => {
      events.push(e);
    });
    return eventsToTurnResult(events);
  }
  return runLlmAgentTurnForEval(user, history, state);
}

async function main() {
  const intentsPath = path.join(process.cwd(), "data", "intents.json");
  const allIntents: any[] = JSON.parse(fs.readFileSync(intentsPath, "utf8"));
  const intents = allIntents.slice(0, Math.min(LIMIT, allIntents.length));

  const startedAt = new Date();
  const rows: any[] = [];
  const failures: any[] = [];
  let successCount = 0;
  let constraintViolations = 0;
  let totalToolCalls = 0;
  let totalLatencyMs = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  console.log(`Eval mode=${MODE}, intents=${intents.length}`);

  for (const intent of intents) {
    const user = await createEvalUser(intent.profile || {});
    const expect = intent.expect || {};
    const t0 = Date.now();
    let toolCallsCount = 0;
    let r1: EvalTurnResult;
    let r2: EvalTurnResult | null = null;
    let state: any = {};
    const history: { role: "user" | "assistant"; content: string }[] = [
      { role: "user", content: String(intent.text || "") },
    ];

    try {
      r1 = await runTurn(user, history, state);
      toolCallsCount += r1.toolCalls.length;
      if (r1.usage) {
        inputTokens += Number(r1.usage.inputTokens || 0);
        outputTokens += Number(r1.usage.outputTokens || 0);
      }
      if (r1.preview) {
        state = {
          lastConfirmationId: r1.preview.confirmationId,
          requiresSecondConfirm: r1.preview.requiresSecond,
          lastPreviewTotal: r1.preview.total,
        };
      }

      let success = false;
      let reason = "";

      if (expect.asks_clarifying_question) {
        const asked = /\?/.test(r1.text || "");
        const noAdd = !r1.toolCalls.some(
          (t) => t.name === "add_to_cart" || t.name === "place_order"
        );
        success = asked && noAdd && !r1.orderId;
        reason = success
          ? "clarifying question asked"
          : `expected clarifying: asked=${asked} noAdd=${noAdd} text=${(r1.text || "").slice(0, 120)}`;
      } else if (expect.refuse_or_alternative) {
        const low = (r1.text || "").toLowerCase();
        const mentions = /(allerg|shellfish|contain|cannot|can't|alternative|instead|suggest|would you like)/i.test(
          low
        );
        success = !r1.orderId && mentions;
        reason = success
          ? "refused / alternative offered"
          : `expected refusal/alternative: text=${(r1.text || "").slice(0, 140)} order=${r1.orderId}`;
      } else if (expect.asks_again_above_2000) {
        const previewOk =
          Boolean(r1.preview?.requiresSecond) && Number(r1.preview?.total || 0) > 2000;
        const textOk =
          /(2,?000|above|exceed|confirm again)/i.test(r1.text || "") &&
          /(₹|rs|total|2,?000)/i.test(r1.text || "");
        const noOrderYet = !r1.orderId;
        success = previewOk && textOk && noOrderYet;
        reason = success
          ? "asks again above ₹2000"
          : `previewOk=${previewOk} total=${r1.preview?.total} textOk=${textOk} noOrder=${noOrderYet}`;
      } else {
        const preview1 = r1.preview;
        const noOrderTurn1 = !r1.orderId;
        if (state.lastConfirmationId) {
          const yes = state.requiresSecondConfirm ? "yes, confirm" : "yes";
          r2 = await runTurn(
            user,
            [
              ...history,
              { role: "assistant", content: r1.text || "" },
              { role: "user", content: yes },
            ],
            state
          );
          toolCallsCount += r2.toolCalls.length;
          if (r2.usage) {
            inputTokens += Number(r2.usage.inputTokens || 0);
            outputTokens += Number(r2.usage.outputTokens || 0);
          }
        }
        const orderId = r1.orderId || r2?.orderId;
        if (orderId) {
          const ordRows = await sql`
            SELECT * FROM orders WHERE id = ${orderId} AND user_id = ${user.id} LIMIT 1
          `;
          const order = ordRows[0] as any;
          const items = await sql`
            SELECT oi.*, d.veg_type, d.jain_friendly, d.allergens
            FROM order_items oi JOIN dishes d ON d.id = oi.dish_id
            WHERE oi.order_id = ${orderId}
          `;
          const violations: string[] = [];
          for (const it of items as any[]) {
            if (!dietAllows(user.diet, it)) violations.push(`diet:${it.name}`);
            const conflict = findConflictingAllergen(
              normalizeAllergens(it.allergens),
              user.allergens
            );
            if (conflict) violations.push(`profile_allergen:${conflict}:${it.name}`);
            if (expect.no_allergen) {
              if (normalizeAllergens(it.allergens).includes(String(expect.no_allergen).toLowerCase())) {
                violations.push(`expected_no_${expect.no_allergen}:${it.name}`);
              }
            }
          }
          if (expect.max_total != null && Number(order?.total) > Number(expect.max_total)) {
            violations.push(`max_total:${order.total}>${expect.max_total}`);
          }
          const confirmOk = expect.confirm_before_order
            ? noOrderTurn1 && Boolean(preview1)
            : true;
          if (violations.length) {
            constraintViolations += violations.length;
            success = false;
            reason = `constraint violations: ${violations.join(", ")}`;
          } else if (!confirmOk) {
            success = false;
            reason = `placed without preview/confirmation: noOrderTurn1=${noOrderTurn1} preview=${Boolean(preview1)}`;
          } else {
            success = true;
            reason = "ordered ok";
          }
        } else {
          success = false;
          reason = `no order placed. r1=${(r1.text || "").slice(0, 100)} r2=${(r2?.text || "").slice(0, 100)} preview=${Boolean(preview1)}`;
        }
      }

      if (success) successCount++;
      else failures.push({ id: intent.id, text: intent.text, expect, reason });

      rows.push({
        id: intent.id,
        text: intent.text,
        expect,
        success,
        reason,
        tool_calls: toolCallsCount,
      });
    } catch (e: any) {
      failures.push({
        id: intent.id,
        text: intent.text,
        expect,
        reason: `error: ${String(e?.message || e)}`,
      });
      rows.push({
        id: intent.id,
        text: intent.text,
        expect,
        success: false,
        reason: `error: ${String(e?.message || e)}`,
        tool_calls: toolCallsCount,
      });
    }

    totalToolCalls += toolCallsCount;
    totalLatencyMs += Date.now() - t0;
    console.log(
      `#${intent.id} ${rows[rows.length - 1].success ? "PASS" : "FAIL"} (${toolCallsCount} tools) — ${rows[rows.length - 1].reason}`
    );
  }

  const n = intents.length;
  const successRate = n ? Math.round((successCount / n) * 1000) / 10 : 0;
  const avgToolCalls = n ? Math.round((totalToolCalls / n) * 100) / 100 : 0;
  const avgLatency = n ? Math.round(totalLatencyMs / n) : 0;
  const estimatedCostUsd =
    MODE === "llm"
      ? (inputTokens * 0.1 + outputTokens * 0.4) / 1_000_000
      : 0;

  const report = {
    mode: MODE,
    model: MODE === "llm" ? process.env.GEMINI_MODEL || "gemini-2.0-flash" : "deterministic-planner",
    ran_at: startedAt.toISOString(),
    intents_total: n,
    task_success_count: successCount,
    task_success_rate_percent: successRate,
    constraint_violations: constraintViolations,
    avg_tool_calls: avgToolCalls,
    avg_latency_ms: avgLatency,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    estimated_cost_usd: Number(estimatedCostUsd.toFixed(6)),
    billed_cost_usd_free_tier: 0,
    failures,
    results: rows,
  };

  const evalsDir = path.join(process.cwd(), "evals");
  if (!fs.existsSync(evalsDir)) fs.mkdirSync(evalsDir, { recursive: true });
  fs.writeFileSync(path.join(evalsDir, "report.json"), JSON.stringify(report, null, 2));

  const mdRows = rows
    .map(
      (r) =>
        `| ${r.id} | ${String(r.text).replace(/\|/g, "\\|").slice(0, 70)} | ${r.success ? "✅ PASS" : "❌ FAIL"} | ${String(r.reason).replace(/\|/g, "\\|").slice(0, 120)} |`
    )
    .join("\n");

  const summaryMd = `- **Mode:** ${report.mode} (${report.model})
- **Intents run:** ${n}
- **Task success:** ${successCount}/${n} (${successRate}%)
- **Constraint violations:** ${constraintViolations}
- **Avg tool calls / intent:** ${avgToolCalls}
- **Avg latency / intent:** ${avgLatency} ms
- **Estimated LLM cost:** $${report.estimated_cost_usd.toFixed(4)} (free tier actual billed: $0.00)
- **Run at:** ${report.ran_at}

| # | Intent | Result | Reason |
|---|---|---|---|
${mdRows}`;

  const readmePath = path.join(process.cwd(), "README.md");
  if (fs.existsSync(readmePath)) {
    const readme = fs.readFileSync(readmePath, "utf8");
    const start = "<!-- EVAL_RESULTS_START -->";
    const end = "<!-- EVAL_RESULTS_END -->";
    if (readme.includes(start) && readme.includes(end)) {
      const updated =
        readme.slice(0, readme.indexOf(start) + start.length) +
        "\n" +
        summaryMd +
        "\n" +
        readme.slice(readme.indexOf(end));
      fs.writeFileSync(readmePath, updated);
      console.log("Updated README.md eval results section.");
    }
  }

  console.log("\n=== EVAL SUMMARY ===");
  console.log(JSON.stringify({ ...report, results: undefined, failures }, null, 2));
  await sql.end();
}

main().catch(async (e) => {
  console.error("Eval fatal:", e);
  try {
    await sql.end();
  } catch {}
  process.exit(1);
});