import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AuthUser } from "./auth";
import {
  addDishToCart,
  cancelUserOrder,
  confirmAndPlaceOrder,
  createOrderPreview,
  getUserMenu,
  searchUserRestaurants,
  trackUserOrder,
  viewUserCart,
} from "./orderService";

function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ ok: true, data }) }],
    structuredContent: { ok: true, data } as Record<string, unknown>,
  };
}

function fail(message: string) {
  return {
    isError: true,
    content: [
      { type: "text" as const, text: JSON.stringify({ ok: false, error: message }) },
    ],
    structuredContent: { ok: false, error: message } as Record<string, unknown>,
  };
}

const outputSchema = {
  ok: z.boolean(),
  data: z.any().optional(),
  error: z.string().optional(),
};

export function createMcpServerForUser(user: AuthUser) {
  const server = new McpServer({
    name: "twiggy-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search Twiggy restaurants with filters (city, cuisine, price, rating, ETA, spice). Respects user diet/allergens and sanitizes untrusted descriptions.",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        max_price: z.number().optional(),
        min_rating: z.number().optional(),
        max_eta_minutes: z.number().optional(),
        min_spice: z.number().optional(),
        max_spice: z.number().optional(),
        spicy: z.boolean().optional(),
        q: z.string().optional(),
        include_closed: z.boolean().optional(),
        allowed_only: z.boolean().optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await searchUserRestaurants(user, args));
      } catch (e: any) {
        return fail(e?.message || "search_restaurants failed");
      }
    }
  );

  server.registerTool(
    "get_menu",
    {
      description:
        "Get restaurant menu with per-dish diet/allergen guardrail flags and optional price/spice filters.",
      inputSchema: {
        restaurant_id: z.string(),
        max_price: z.number().optional(),
        min_spice: z.number().optional(),
        max_spice: z.number().optional(),
        spicy: z.boolean().optional(),
        q: z.string().optional(),
        allowed_only: z.boolean().optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await getUserMenu(user, args.restaurant_id, args));
      } catch (e: any) {
        return fail(e?.message || "get_menu failed");
      }
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add a dish to the user's cart. Blocks closed restaurants, diet violations, and user allergens in code.",
      inputSchema: {
        dish_id: z.string(),
        quantity: z.number().int().min(1).optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await addDishToCart(user, args.dish_id, args.quantity ?? 1));
      } catch (e: any) {
        return fail(e?.message || "add_to_cart failed");
      }
    }
  );

  server.registerTool(
    "view_cart",
    {
      description: "View current cart with totals, ETA, budget flags, and over-2000 flag.",
      inputSchema: {},
      outputSchema,
    },
    async () => {
      try {
        return ok(await viewUserCart(user));
      } catch (e: any) {
        return fail(e?.message || "view_cart failed");
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Create a single-use 10-minute confirmation id after guardrail + budget validation. If total > 2000, sets requires_second_confirm=true.",
      inputSchema: {
        max_budget: z.number().optional(),
        address: z.string().optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await createOrderPreview(user, args));
      } catch (e: any) {
        return fail(e?.message || "preview_order failed");
      }
    }
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place order using a valid, unexpired, single-use confirmation_id. Total > 2000 requires second_confirmation=true.",
      inputSchema: {
        confirmation_id: z.string(),
        second_confirmation: z.boolean().optional(),
        address: z.string().optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await confirmAndPlaceOrder(user, args));
      } catch (e: any) {
        return fail(e?.message || "place_order failed");
      }
    }
  );

  server.registerTool(
    "track_order",
    {
      description:
        "Track an order by id (or latest order) with deterministic simulator progression and events.",
      inputSchema: {
        order_id: z.string().optional(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await trackUserOrder(user, args.order_id));
      } catch (e: any) {
        return fail(e?.message || "track_order failed");
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an order while it is PLACED or ACCEPTED.",
      inputSchema: {
        order_id: z.string(),
      },
      outputSchema,
    },
    async (args) => {
      try {
        return ok(await cancelUserOrder(user, args.order_id));
      } catch (e: any) {
        return fail(e?.message || "cancel_order failed");
      }
    }
  );

  return server;
}