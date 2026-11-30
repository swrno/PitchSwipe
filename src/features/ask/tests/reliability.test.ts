// Number-guard salvage, the tool router, @mention access, follow-up chips and what the model is shown of a tool result.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

delete process.env.MONGODB_URI;

const { createMemoryStore } = await import("@/features/decks/server/store-memory");
const { setStoreForTests } = await import("@/features/decks/server/store");
const svc = await import("@/features/decks/server/service");
const { buildFactTable } = await import("@/shared/lib/ai");
const { guardText, sentences } = await import("../server/salvage");
const { pickTools, ALWAYS_TOOLS, resumedTools } = await import("../server/router");
const { resolveMentions, mentionChoices } = await import("../server/account");
const { forModel, buildChatTools, newRun } = await import("../server/registry");
const { followUps } = await import("../ui/follow-ups");
const { cleanForStorage } = await import("../server/history");

const table = buildFactTable([
  { key: "p.total", label: "Products", value: 10, display: "10" },
  { key: "p.live", label: "Live", value: 3, display: "3" },
]);

describe("number guard salvage", () => {
  it("passes good wording untouched", async () => {
    const r = await guardText("You have {p.total} products.", table);
    assert.deepEqual(r, { text: "You have 10 products.", how: "ok" });
  });

  it("repairs once with the fast model, and re-checks the repair", async () => {
    const seen: string[] = [];
    const r = await guardText("You have 10 products.", table, {
      repair: async (i) => {
        seen.push(...i.problems);
        return "You have {p.total} products.";
      },
      allowedFacts: [{ key: "p.total", shows: "10" }],
    });
    assert.equal(r?.how, "repaired");
    assert.equal(r?.text, "You have 10 products.");
    assert.deepEqual(seen, ["literal_number:10"]);
  });

  it("a repair that still types a figure is not trusted: the passing sentences are kept", async () => {
    const r = await guardText("You have {p.total} products. About 42 are live. Nice work.", table, { repair: async () => "Still 42 live." });
    assert.equal(r?.how, "salvaged");
    assert.equal(r?.text, "You have 10 products. Nice work.");
    assert.ok(!r?.text.includes("42"));
  });

  it("drops only the failing sentences, and is null only when nothing passes", async () => {
    const some = await guardText("Totally 99 now. {p.live} are live.", table);
    assert.equal(some?.text, "3 are live.");
    assert.equal(await guardText("It is 99 now. Also 7 more.", table), null);
    assert.equal(await guardText("Uses {nope.key} here.", table, { repair: async () => { throw new Error("down"); } }), null);
  });

  it("logs the stage and tokens only, never the message", async () => {
    const lines: string[] = [];
    await guardText("Secret plan says 77 units.", table, { log: (l) => lines.push(l) });
    assert.match(lines[0], /draft failed \[literal_number:77\]/);
    assert.ok(!lines.join(" ").includes("Secret"));
  });

  it("splits sentences without breaking placeholders", () => {
    assert.deepEqual(sentences("You have {a.b} items. Nice!"), ["You have {a.b} items.", "Nice!"]);
  });
});

describe("tool router", () => {
  const names = (q: string, extra: Partial<Parameters<typeof pickTools>[0]> = {}) => pickTools({ question: q, pathname: "/overview", ...extra });

  it("always keeps the context tools and show", () => {
    for (const t of ALWAYS_TOOLS) assert.ok(names("hello").includes(t));
  });

  it("is far smaller than the full registry for typical questions", () => {
    // The full registry: both agent switches on.
    const on = { writeActions: true, shipProposals: true, reason: "flagsmith" as const };
    const all = Object.keys(buildChatTools(newRun({ currentDeckId: "", productName: "", decks: {}, comments: async () => [], experiment: async () => null }, null, on))).length;
    for (const q of ["How many products do I have?", "How many tests do I have left?", "Which product has the most swipes?", "invite x@example.com to Mess Menu Daily as a co-founder"]) {
      assert.ok(names(q).length <= 12 && names(q).length < all / 2, `${q}: ${names(q).length} of ${all}`);
    }
  });

  it("picks by intent", () => {
    assert.ok(names("how many products do I have").includes("list_products"));
    assert.ok(names("how many tests do I have left").includes("get_plan_usage"));
    const invite = names("invite a@b.co as a co-founder");
    assert.ok(invite.includes("invite_cofounder") && invite.includes("list_products"), "an action can find its target");
    assert.ok(!names("how many products").includes("publish_test"), "no action tools for a read question");
    assert.ok(names("switch to the midnight theme").includes("set_theme"));
  });

  it("uses the page, mentions and tools already used", () => {
    assert.ok(names("anything", { pathname: "/decks/abc123/waitlist" }).includes("get_results"));
    assert.ok(names("anything", { mentions: [{ kind: "test" }] }).includes("get_segments"));
    assert.ok(names("hello", { used: ["get_wallet"] }).includes("get_wallet"));
    assert.deepEqual(resumedTools([{ parts: [{ type: "tool-publish_test" }, { type: "tool-list_products" }, { type: "text" }] }]), ["publish_test"]);
  });
});

describe("@mention access", () => {
  setStoreForTests(createMemoryStore());
  it("keeps only the user's own products and tests, never trusting a typed id", async () => {
    const p = await svc.createProduct("owner-m", { name: "Mess Menu Daily", industry: "Food", targetUsers: [] });
    if (!p.ok) throw new Error("product");
    const theirs = await svc.createProduct("other-m", { name: "Secret Co", industry: "Food", targetUsers: [] });
    if (!theirs.ok) throw new Error("product");
    const ok = await resolveMentions("owner-m", [{ kind: "product", id: p.value.id }]);
    assert.deepEqual(ok.map((m) => m.label), ["Mess Menu Daily"]);
    assert.deepEqual(await resolveMentions("owner-m", [{ kind: "product", id: theirs.value.id }, { kind: "test", id: "nope" }, { kind: "hack", id: p.value.id }, "x", null]), []);
    assert.deepEqual(await resolveMentions("owner-m", "not an array"), []);
    const choices = await mentionChoices("owner-m");
    assert.ok(choices.every((c) => c.label !== "Secret Co"));
  });
});

describe("what the model sees", () => {
  it("drops the UI card and the invite link from a tool result", () => {
    const out = forModel({ id: "x", card: { kind: "productList" }, result: { a: 1 }, done: { title: "t", copyText: "https://x/invite/SECRET" } }).value as unknown as Record<string, unknown>;
    assert.ok(!("card" in out));
    assert.ok(!JSON.stringify(out).includes("SECRET"));
    assert.equal((out.done as { linkReady: boolean }).linkReady, true);
  });

  it("an invite link is never saved with the chat", () => {
    const saved = cleanForStorage([{ id: "a", role: "assistant", parts: [{ type: "tool-invite_cofounder", toolCallId: "t", state: "output-available", output: { ok: true, done: { title: "Invite link ready", copyText: "https://x/invite/SECRET" } } }] }]);
    assert.ok(!JSON.stringify(saved).includes("SECRET"));
  });
});

describe("follow-up chips", () => {
  it("come from the tools used, with app links built by code", () => {
    const chips = followUps([{ type: "tool-list_products", state: "output-available", output: { card: { kind: "productList", items: [{ name: "Study Group Live", href: "/products/abc" }] } } }]);
    assert.ok(chips.length >= 2 && chips.length <= 3);
    assert.ok(chips.some((c) => c.label === "Open Study Group Live" && c.href === "/products/abc"));
    assert.deepEqual(followUps([{ type: "text" }]), []);
  });
});
