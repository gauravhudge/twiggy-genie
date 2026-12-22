import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createMcpServerForUser } from "@/lib/mcpServer";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized: missing or invalid Bearer token" },
      { status: 401 }
    );
  }

  const server = createMcpServerForUser(user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(
    { error: "GET not supported in stateless MCP. Use POST /mcp with JSON-RPC." },
    { status: 405 }
  );
}

export async function DELETE(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(
    { error: "DELETE not supported in stateless MCP" },
    { status: 405 }
  );
}