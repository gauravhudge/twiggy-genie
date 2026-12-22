/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type ToolEvent = {
  id: string;
  name: string;
  input: any;
  status: "running" | "done" | "error";
  output?: any;
  error?: string;
};

type PreviewInfo = {
  confirmationId: string;
  requiresSecondConfirm: boolean;
  total: number;
  address?: string;
  budgetExceeded?: boolean;
  effectiveBudget?: number;
};

type Msg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolEvents?: ToolEvent[];
  preview?: PreviewInfo;
  order?: any;
  streaming?: boolean;
};

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const DIETS = ["veg", "jain", "eggetarian", "nonveg"];

const DEMOS = [
  {
    label: "Veg + peanut allergy (Bengaluru)",
    profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 },
  },
  {
    label: "Jain (Mumbai)",
    profile: { diet: "jain", allergens: [], city: "Mumbai", budget: 600 },
  },
  {
    label: "Nonveg + shellfish allergy (Chennai)",
    profile: { diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 700 },
  },
];

const QUICK_CHIPS = [
  "Something spicy under ₹300 that arrives in 30 minutes, no peanuts",
  "Get me a light Jain lunch",
  "Order my usual",
  "Make it two",
  "Kuch spicy under ₹300 (Hinglish)",
];

function shortJson(v: any) {
  try {
    const s = JSON.stringify(v);
    return s.length > 140 ? s.slice(0, 137) + "..." : s;
  } catch {
    return String(v);
  }
}

function mealByHour() {
  const h = new Date().getHours();
  if (h < 11) return "breakfast";
  if (h < 16) return "lunch";
  if (h < 20) return "evening snacks";
  return "dinner";
}

export default function Page() {
  const [token, setToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signupDiet, setSignupDiet] = useState("veg");
  const [signupCity, setSignupCity] = useState("Bengaluru");
  const [signupAllergens, setSignupAllergens] = useState("");
  const [signupBudget, setSignupBudget] = useState("500");
  const [signupAddress, setSignupAddress] = useState("");

  const [user, setUser] = useState<any>(null);
  const [usual, setUsual] = useState<any>(null);
  const [cart, setCart] = useState<any>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState<PreviewInfo | null>(null);
  const pendingRef = useRef<PreviewInfo | null>(null);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<any>(null);
  const [editProfile, setEditProfile] = useState(false);
  const [pDiet, setPDiet] = useState("veg");
  const [pCity, setPCity] = useState("Bengaluru");
  const [pAllergens, setPAllergens] = useState("");
  const [pBudget, setPBudget] = useState("500");
  const [pAddress, setPAddress] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const pendingSet = (p: PreviewInfo | null) => {
    pendingRef.current = p;
    setPending(p);
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  useEffect(() => {
    const t = typeof window !== "undefined" ? localStorage.getItem("twiggy_token") : null;
    if (t) {
      setToken(t);
      loadAll(t);
    }
  }, []);

  async function api(path: string, opts: RequestInit = {}, tok = token) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
        ...(opts.headers || {}),
      },
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }

  async function loadAll(tok: string) {
    try {
      const [me, prof, c] = await Promise.all([
        api("/api/auth/me", {}, tok),
        api("/api/profile", {}, tok),
        api("/api/cart", {}, tok),
      ]);
      setUser(me.user);
      setUsual(prof.usual || null);
      setCart(c);
      const u = me.user;
      setPDiet(u.diet);
      setPCity(u.city);
      setPAllergens((u.allergens || []).join(","));
      setPBudget(String(u.budget));
      setPAddress(u.address || "");
      setMessages((prev) => {
        if (prev.length > 0) return prev;
        const meal = mealByHour();
        const usualText = prof.usual
          ? ` Your usual is ${prof.usual.usual_dish_name} from ${prof.usual.usual_restaurant_name}.`
          : "";
        return [
          {
            id: "welcome",
            role: "assistant",
            content: `Hi ${u.name}! It's ${meal} time in ${u.city}. Profile: ${u.diet} • allergens: ${
              (u.allergens || []).join(", ") || "none"
            } • budget ₹${u.budget}.${usualText} What would you like to order?`,
          },
        ];
      });
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to load profile");
    }
  }

  async function refreshCart() {
    try {
      const c = await api("/api/cart");
      setCart(c);
    } catch {}
  }

  function logout() {
    localStorage.removeItem("twiggy_token");
    setToken(null);
    setUser(null);
    setCart(null);
    setMessages([]);
    setUsual(null);
    pendingSet(null);
    setActiveOrder(null);
    setActiveOrderId(null);
  }

  async function demoLogin(profile: any) {
    setErrorMsg("");
    try {
      const res = await fetch("/api/eval/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Demo login failed");
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
      await loadAll(data.token);
    } catch (e: any) {
      setErrorMsg(e?.message || "Demo login failed");
    }
  }

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");
    try {
      let data: any;
      if (authMode === "login") {
        data = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        }, null as any);
      } else {
        data = await api("/api/auth/signup", {
          method: "POST",
          body: JSON.stringify({
            email,
            password,
            diet: signupDiet,
            city: signupCity,
            allergens: signupAllergens.split(",").map((s) => s.trim()).filter(Boolean),
            budget: Number(signupBudget || 500),
            address: signupAddress || `${signupCity} Central`,
          }),
        }, null as any);
      }
      if (!data?.token) throw new Error("No token returned");
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
      await loadAll(data.token);
    } catch (e: any) {
      setErrorMsg(e?.message || "Auth failed");
    }
  }

  async function saveProfile() {
    try {
      const res = await api("/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          diet: pDiet,
          city: pCity,
          allergens: pAllergens.split(",").map((s) => s.trim()).filter(Boolean),
          budget: Number(pBudget || 500),
          address: pAddress,
        }),
      });
      setUser(res.user);
      setUsual(res.usual || null);
      setEditProfile(false);
      await refreshCart();
    } catch (e: any) {
      setErrorMsg(e?.message || "Profile update failed");
    }
  }

  async function subscribeOrderStream(orderId: string, msgId: string) {
    setActiveOrderId(orderId);
    try {
      const res = await fetch(`/api/orders/${orderId}/stream`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data:")) continue;
            try {
              const evt = JSON.parse(line.slice(5).trim());
              if (evt?.order) {
                const ord = evt.order;
                setActiveOrder(ord);
                setMessages((prev) =>
                  prev.map((m) => (m.id === msgId ? { ...m, order: ord } : m))
                );
              }
            } catch {}
          }
        }
      }
    } catch {}
  }

  async function sendMessage(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || loading || !token) return;
    setInput("");
    setErrorMsg("");
    const userMsg: Msg = { id: `u_${Date.now()}`, role: "user", content: text };
    const assistantId = `a_${Date.now() + 1}`;
    const assistantMsg: Msg = {
      id: assistantId,
      role: "assistant",
      content: "",
      toolEvents: [],
      streaming: true,
    };
    const history = [...messages, userMsg].map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setLoading(true);
    let spoken = "";

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          messages: history,
          state: {
            lastConfirmationId: pendingRef.current?.confirmationId,
            requiresSecondConfirm: pendingRef.current?.requiresSecondConfirm,
            lastPreviewTotal: pendingRef.current?.total,
          },
        }),
      });
      if (!res.body) throw new Error("No response stream");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      const handleEvt = (evt: any) => {
        if (evt.type === "text") {
          const delta = evt.delta || "";
          spoken += delta;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m))
          );
        } else if (evt.type === "tool-call") {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const te: ToolEvent = {
                id: evt.toolCallId || `${Date.now()}_${evt.name}`,
                name: evt.name,
                input: evt.input,
                status: "running",
              };
              return { ...m, toolEvents: [...(m.toolEvents || []), te] };
            })
          );
        } else if (evt.type === "tool-result" || evt.type === "tool-error") {
          const isErr =
            evt.type === "tool-error" ||
            evt.isError ||
            (evt.output && evt.output.ok === false);
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const list = (m.toolEvents || []).map((t) =>
                t.id === evt.toolCallId
                  ? {
                      ...t,
                      status: isErr ? ("error" as const) : ("done" as const),
                      output: evt.output,
                      error:
                        evt.error ||
                        (evt.output && evt.output.ok === false ? evt.output.error : undefined),
                    }
                  : t
              );
              let next: Msg = { ...m, toolEvents: list };
              const out = evt.output;
              if (evt.name === "preview_order" && out?.ok && out?.data?.confirmation_id) {
                const p: PreviewInfo = {
                  confirmationId: out.data.confirmation_id,
                  requiresSecondConfirm: Boolean(out.data.requires_second_confirm),
                  total: Number(out.data.cart?.total || 0),
                  address: out.data.address,
                  budgetExceeded: Boolean(out.data.budget_exceeded),
                  effectiveBudget: Number(out.data.effective_budget || 0),
                };
                pendingSet(p);
                next = { ...next, preview: p };
                if (out.data.cart) setCart(out.data.cart);
              }
              if (
                (evt.name === "add_to_cart" || evt.name === "view_cart") &&
                out?.ok &&
                out?.data &&
                Array.isArray(out.data.items)
              ) {
                setCart(out.data);
                if (evt.name === "add_to_cart") pendingSet(null);
              }
              if (evt.name === "place_order" && out?.ok && out?.data?.order) {
                pendingSet(null);
                const ord = out.data.order;
                setActiveOrder(ord);
                setActiveOrderId(ord.id);
                next = { ...next, order: ord };
                setCart(null);
                subscribeOrderStream(ord.id, assistantId);
              }
              return next;
            })
          );
          if (evt.name === "place_order" || evt.name === "add_to_cart" || evt.name === "view_cart") {
            refreshCart();
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data:")) continue;
            try {
              handleEvt(JSON.parse(line.slice(5).trim()));
            } catch {}
          }
        }
      }

      if (voiceOn && spoken.trim()) {
        try {
          const clean = spoken.replace(/[•⚠️]/g, " ").trim();
          const u = new SpeechSynthesisUtterance(clean);
          u.lang = "en-IN";
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(u);
        } catch {}
      }
    } catch (e: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, content: m.content + `\nError: ${String(e?.message || e)}` }
            : m
        )
      );
    } finally {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m))
      );
      setLoading(false);
      refreshCart();
    }
  }

  function startVoice() {
    if (listening) return;
    const SR =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      alert("Voice input not supported in this browser. Try Chrome/Edge.");
      return;
    }
    const rec = new SR();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onstart = () => setListening(true);
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.onresult = (ev: any) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || "";
      setListening(false);
      if (transcript) sendMessage(transcript);
    };
    rec.start();
  }

  const meal = useMemo(() => mealByHour(), []);

  if (!token || !user) {
    return (
      <main className="min-h-screen bg-slate-50 p-4 md:p-8">
        <div className="mx-auto max-w-2xl">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-xl font-bold text-white">
                T
              </div>
              <div>
                <h1 className="text-xl font-bold">Twiggy Genie</h1>
                <p className="text-sm text-slate-500">
                  AI food ordering with MCP tools, guardrails & confirmation flow
                </p>
              </div>
            </div>
            {errorMsg && (
              <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                {errorMsg}
              </div>
            )}
            <div className="mb-4 grid gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Try instantly (creates fresh eval token)
              </p>
              {DEMOS.map((d) => (
                <button
                  key={d.label}
                  onClick={() => demoLogin(d.profile)}
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-left text-sm font-medium text-emerald-800 hover:bg-emerald-100"
                >
                  {d.label}
                </button>
              ))}
            </div>
            <div className="mb-3 flex gap-2">
              <button
                onClick={() => setAuthMode("login")}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                  authMode === "login" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
                }`}
              >
                Log in
              </button>
              <button
                onClick={() => setAuthMode("signup")}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                  authMode === "signup" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
                }`}
              >
                Sign up
              </button>
            </div>
            <form onSubmit={submitAuth} className="grid gap-3">
              <input
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                placeholder="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <input
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                placeholder="Password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              {authMode === "signup" && (
                <div className="grid grid-cols-2 gap-3">
                  <select
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    value={signupDiet}
                    onChange={(e) => setSignupDiet(e.target.value)}
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    value={signupCity}
                    onChange={(e) => setSignupCity(e.target.value)}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <input
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    placeholder="Allergens (comma separated)"
                    value={signupAllergens}
                    onChange={(e) => setSignupAllergens(e.target.value)}
                  />
                  <input
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    placeholder="Budget ₹"
                    type="number"
                    value={signupBudget}
                    onChange={(e) => setSignupBudget(e.target.value)}
                  />
                  <input
                    className="col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    placeholder="Address"
                    value={signupAddress}
                    onChange={(e) => setSignupAddress(e.target.value)}
                  />
                </div>
              )}
              <button className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                {authMode === "login" ? "Log in" : "Create account"}
              </button>
            </form>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 p-3 md:p-6">
      <div className="mx-auto max-w-6xl">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-xl font-bold text-white">
              T
            </div>
            <div>
              <h1 className="text-lg font-bold">Twiggy Genie</h1>
              <p className="text-xs text-slate-500">
                {user.city} • {user.diet} • allergens: {(user.allergens || []).join(", ") || "none"} • budget ₹{user.budget}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={voiceOn}
                onChange={(e) => setVoiceOn(e.target.checked)}
              />
              🔊 Voice replies
            </label>
            <button
              onClick={() => setEditProfile((v) => !v)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
            >
              Edit profile
            </button>
            <button
              onClick={logout}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
            >
              Logout
            </button>
          </div>
        </header>

        {editProfile && (
          <div className="mb-4 grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-6">
            <select
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              value={pDiet}
              onChange={(e) => setPDiet(e.target.value)}
            >
              {DIETS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <select
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              value={pCity}
              onChange={(e) => setPCity(e.target.value)}
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              placeholder="Allergens"
              value={pAllergens}
              onChange={(e) => setPAllergens(e.target.value)}
            />
            <input
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
              type="number"
              placeholder="Budget"
              value={pBudget}
              onChange={(e) => setPBudget(e.target.value)}
            />
            <input
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm md:col-span-2"
              placeholder="Address"
              value={pAddress}
              onChange={(e) => setPAddress(e.target.value)}
            />
            <div className="md:col-span-6">
              <button
                onClick={saveProfile}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Save profile
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{errorMsg}</div>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          <section className="flex min-h-[70vh] flex-col rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm ${
                      m.role === "user"
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-900"
                    }`}
                  >
                    {m.role === "assistant" && (m.toolEvents?.length || 0) > 0 && (
                      <div className="mb-2 space-y-1">
                        {m.toolEvents!.map((t) => (
                          <div
                            key={t.id}
                            className={`rounded-lg border px-2 py-1 text-[11px] ${
                              t.status === "error"
                                ? "border-red-200 bg-red-50 text-red-700"
                                : t.status === "running"
                                ? "border-amber-200 bg-amber-50 text-amber-800"
                                : "border-slate-200 bg-white text-slate-600"
                            }`}
                          >
                            <div className="font-semibold">
                              🔧 {t.name}{" "}
                              <span className="font-normal opacity-75">
                                {shortJson(t.input)}
                              </span>
                            </div>
                            {t.error && <div className="mt-0.5">{t.error}</div>}
                            {!t.error && t.output?.ok === false && (
                              <div className="mt-0.5">{t.output.error}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="whitespace-pre-wrap">{m.content}</div>
                    {m.preview && (
                      <div className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                        <div className="font-semibold">
                          Preview ready — Total ₹{m.preview.total}
                        </div>
                        {m.preview.requiresSecondConfirm ? (
                          <div className="mt-1">Above ₹2,000: confirm again required.</div>
                        ) : (
                          <div className="mt-1">Reply yes to confirm.</div>
                        )}
                        <button
                          onClick={() =>
                            sendMessage(
                              m.preview!.requiresSecondConfirm ? "yes, confirm" : "yes"
                            )
                          }
                          className="mt-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          {m.preview.requiresSecondConfirm
                            ? "Yes, confirm above ₹2000"
                            : "Yes, place order"}
                        </button>
                      </div>
                    )}
                    {m.order && (
                      <div className="mt-2 rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
                        <div className="font-semibold">
                          Order {String(m.order.id).slice(0, 8)}… • {m.order.status}
                        </div>
                        <div className="mt-1">
                          Total ₹{m.order.total} • ETA ~{m.order.eta_minutes} min
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <div className="border-t border-slate-200 p-3">
              <div className="mb-2 flex flex-wrap gap-1.5">
                {QUICK_CHIPS.map((c) => (
                  <button
                    key={c}
                    disabled={loading}
                    onClick={() => sendMessage(c)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    {c}
                  </button>
                ))}
                {usual && (
                  <button
                    disabled={loading}
                    onClick={() => sendMessage("Order my usual")}
                    className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] text-emerald-800 hover:bg-emerald-100"
                  >
                    Usual: {usual.usual_dish_name} ({usual.usual_restaurant_name})
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={startVoice}
                  disabled={loading}
                  title="Voice input"
                  className={`rounded-lg border px-3 py-2 text-sm ${
                    listening
                      ? "border-red-300 bg-red-50 text-red-700"
                      : "border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  {listening ? "🎙️..." : "🎤"}
                </button>
                <input
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder={`Ask Genie… (it's ${meal} time)`}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  disabled={loading}
                />
                <button
                  onClick={() => sendMessage()}
                  disabled={loading || !input.trim()}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {loading ? "..." : "Send"}
                </button>
              </div>
            </div>
          </section>

          <aside className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-bold">Live Cart</h2>
                <button
                  onClick={refreshCart}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
                >
                  Refresh
                </button>
              </div>
              {!cart || !cart.items?.length ? (
                <p className="text-xs text-slate-500">
                  Cart is empty. Tell Genie what you crave.
                </p>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{cart.restaurant?.name}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        cart.restaurant?.is_open
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-red-50 text-red-700"
                      }`}
                    >
                      {cart.restaurant?.is_open ? "OPEN" : "CLOSED"}
                    </span>
                  </div>
                  {cart.items.map((it: any) => (
                    <div
                      key={it.dish_id}
                      className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5"
                    >
                      <div>
                        <div className="font-medium">
                          {it.quantity} × {it.name}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          spice {it.spice_level} • {it.veg_type}
                          {it.allergens?.length
                            ? ` • allergens: ${it.allergens.join(", ")}`
                            : ""}
                        </div>
                      </div>
                      <div className="font-semibold">₹{it.line_total}</div>
                    </div>
                  ))}
                  <div className="border-t border-slate-200 pt-2">
                    <div className="flex justify-between">
                      <span>Total</span>
                      <span className="font-bold">₹{cart.total}</span>
                    </div>
                    <div className="flex justify-between text-slate-500">
                      <span>ETA</span>
                      <span>~{cart.eta_minutes} min</span>
                    </div>
                    <div className="mt-1 text-[11px]">
                      {cart.within_budget ? (
                        <span className="text-emerald-700">Within budget</span>
                      ) : (
                        <span className="text-red-700">Over budget</span>
                      )}
                      {cart.over_2000 && (
                        <span className="ml-2 text-amber-700">
                          Above ₹2,000 — second confirmation required
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {pending && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <div className="font-semibold">Pending confirmation — ₹{pending.total}</div>
                  {pending.requiresSecondConfirm ? (
                    <div>Above ₹2,000: click confirm to send "yes, confirm".</div>
                  ) : (
                    <div>Click confirm to send "yes".</div>
                  )}
                  <button
                    onClick={() =>
                      sendMessage(pending.requiresSecondConfirm ? "yes, confirm" : "yes")
                    }
                    className="mt-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    Confirm order
                  </button>
                </div>
              )}
            </div>

            {activeOrderId && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-2 text-sm font-bold">Live Order Tracking</h2>
                <div className="text-xs text-slate-700">
                  <div className="font-semibold">
                    Order {String(activeOrderId).slice(0, 8)}…
                  </div>
                  <div className="mt-1">
                    Status:{" "}
                    <span className="font-semibold">{activeOrder?.status || "PLACED"}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].map(
                      (st) => {
                        const flow = [
                          "PLACED",
                          "ACCEPTED",
                          "PREPARING",
                          "OUT_FOR_DELIVERY",
                          "DELIVERED",
                        ];
                        const idx = flow.indexOf(activeOrder?.status || "PLACED");
                        const cur = flow.indexOf(st);
                        return (
                          <span
                            key={st}
                            className={`rounded-full px-2 py-0.5 text-[10px] ${
                              cur <= idx
                                ? "bg-emerald-600 text-white"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {st}
                          </span>
                        );
                      }
                    )}
                  </div>
                  {activeOrder?.total && (
                    <div className="mt-2 text-slate-600">
                      Total ₹{activeOrder.total} • ETA ~{activeOrder.eta_minutes} min
                    </div>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}