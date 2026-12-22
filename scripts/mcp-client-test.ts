/* eslint-disable @typescript-eslint/no-explicit-any */
import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.env.APP_URL || "http://localhost:3000";

async function main() {
  const tokenRes = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    }),
  });
  const { token } = (await tokenRes.json()) as any;
  if (!token) throw new Error("Failed to create token");

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-mcp-test-client", version: "1.0.0" });
  await client.connect(transport);

  const tools = await client.listTools();
  console.log("TOOLS:", tools.tools.map((t: any) => t.name).join(", "));

  const search: any = await client.callTool({
    name: "search_restaurants",
    arguments: { city: "Bengaluru", max_eta_minutes: 60, max_price: 300 },
  });
  console.log("SEARCH IS_ERROR:", Boolean(search.isError), "LEN:", search.content?.[0]?.text?.length || 0);

  const bad: any = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0010", quantity: 1 },
  });
  console.log("GUARDRAIL D0010 IS_ERROR:", Boolean(bad.isError), bad.content?.[0]?.text?.slice(0, 160));

  const add: any = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 1 },
  });
  console.log("ADD D0001 IS_ERROR:", Boolean(add.isError));

  const prev: any = await client.callTool({ name: "preview_order", arguments: {} });
  const prevJson = JSON.parse(prev.content[0].text);
  const cid = prevJson.data?.confirmation_id;
  console.log("PREVIEW CID:", cid ? "YES" : "NO", "requiresSecond:", prevJson.data?.requires_second_confirm);

  const place: any = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id: cid },
  });
  const placeJson = JSON.parse(place.content[0].text);
  const oid = placeJson.data?.order?.id;
  console.log("PLACE ORDER ID:", oid ? "YES" : "NO", "IS_ERROR:", Boolean(place.isError));

  const track: any = await client.callTool({
    name: "track_order",
    arguments: { order_id: oid },
  });
  const trackJson = JSON.parse(track.content[0].text);
  console.log("TRACK STATUS:", trackJson.data?.order?.status);

  await client.close();
}

main().catch((e) => {
  console.error("MCP client test failed:", e);
  process.exit(1);
});