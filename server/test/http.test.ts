import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, addDevice, rpc } from "./helpers";

const GOOD = "amem_good-token-0123456789abcdefghijklmnop";

describe("auth on /mcp", () => {
  it("rejects requests without a token, with a wrong token, or a revoked one", async () => {
    await addDevice("revoked-pc", "amem_revoked-0123456789abcdefghijklmnop", { revoked: true });
    const none = await rpc(null, "tools/list");
    expect(none.status).toBe(401);
    expect(none.headers.get("WWW-Authenticate")).toContain("resource_metadata");
    expect((await rpc("amem_wrong-0123456789abcdefghijklmnopqrs", "tools/list")).status).toBe(401);
    expect((await rpc("amem_revoked-0123456789abcdefghijklmnop", "tools/list")).status).toBe(401);
    expect((await rpc("not-a-device-token", "tools/list")).status).toBe(401);
  });

  it("serves the memory tools to a valid device token and records the device as the actor", async () => {
    await addDevice("codex-pc", GOOD);
    const list = await rpc(GOOD, "tools/list");
    expect(list.status).toBe(200);
    const names = list.json.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual([
      "memory_browse",
      "memory_context",
      "memory_maintenance",
      "memory_projects",
      "memory_purge",
      "memory_read",
      "memory_save",
      "memory_search",
      "memory_set_status",
    ]);

    const saved = await rpc(GOOD, "tools/call", {
      name: "memory_save",
      arguments: { project: "_global", name: "Reply style", description: "Short answers", type: "user", body: "Keep answers short." },
    });
    expect(saved.json.result.content[0].text).toContain("Created _global/reply-style (new note).");
    const row = await env.DB.prepare("SELECT updated_by FROM notes WHERE id = 'reply-style'").first<{ updated_by: string }>();
    expect(row?.updated_by).toBe("codex-pc");

    const refused = await rpc(GOOD, "tools/call", {
      name: "memory_save",
      arguments: { project: "_global", name: "Key", description: "x", type: "reference", body: "sk-ant-abcdefghijklmnopqrstuvwxyz" },
    });
    expect(refused.json.result.isError).toBe(true);
  });

  it("says plainly what a save did: created (with similar notes by title), updated (which fields), or no change", async () => {
    await addDevice("codex-pc", GOOD);
    const save = async (args: Record<string, unknown>) =>
      (await rpc(GOOD, "tools/call", { name: "memory_save", arguments: { project: "_global", type: "feedback", ...args } })).json.result.content[0].text as string;
    const base = { name: "Subscribe asks", description: "Integrated asks", body: "Never generic." };
    expect(await save(base)).toBe("Created _global/subscribe-asks (new note).");
    expect(await save({ ...base, name: "Subscribe asks for shorts", description: "Shorts only" })).toBe(
      "Created _global/subscribe-asks-for-shorts (new note).\n" +
        "Similar notes; if one already says this, update that one instead and delete this one:\n" +
        "- _global/subscribe-asks: Subscribe asks",
    );
    expect(await save({ ...base, id: "subscribe-asks", expected_version: 1, body: "Long videos only." })).toBe(
      "Updated _global/subscribe-asks: version 1 → 2 (changed: body).",
    );
    expect(await save({ ...base, id: "subscribe-asks", expected_version: 2, body: "Long videos only." })).toBe(
      "No change: _global/subscribe-asks already says this (version 2).",
    );
    // Saving the same text again wrote nothing: still version 2, one history row, one update in the change log.
    expect(await env.DB.prepare("SELECT version FROM notes WHERE id = 'subscribe-asks'").first()).toEqual({ version: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM note_versions WHERE id = 'subscribe-asks'").first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE note_id = 'subscribe-asks' AND action = 'update'").first()).toEqual({ n: 1 });
    // A stale version is still a conflict, even when the text is the same.
    expect(await save({ ...base, id: "subscribe-asks", expected_version: 1, body: "Long videos only." })).toMatch(/^CONFLICT: _global\/subscribe-asks is now at version 2/);
  });

  it("memory_read takes `id` like every other memory tool, or `ids` for several", async () => {
    await addDevice("codex-pc", GOOD);
    for (const name of ["One", "Two"]) {
      await rpc(GOOD, "tools/call", { name: "memory_save", arguments: { project: "_global", name, description: "d", type: "user", body: `${name} body.` } });
    }
    const read = async (args: Record<string, unknown>) => (await rpc(GOOD, "tools/call", { name: "memory_read", arguments: args })).json.result;
    expect((await read({ id: "_global/one" })).content[0].text).toContain("One body.");
    const both = (await read({ ids: ["_global/one", "_global/two"] })).content[0].text;
    expect(both).toContain("One body.");
    expect(both).toContain("Two body.");
    const none = await read({});
    expect(none.isError).toBe(true);
    expect(none.content[0].text).toContain("Pass id");
  });

  it("publishes protected resource metadata pointing at this server", async () => {
    const response = await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(response.status).toBe(200);
    const meta = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe(`${BASE}/mcp`);
    expect(meta.authorization_servers).toEqual([BASE]);
  });
});

describe("/context for the session hook", () => {
  it("needs a device token and returns the plain-text index", async () => {
    expect((await exports.default.fetch(`${BASE}/context`)).status).toBe(401);
    await addDevice("hook-pc", GOOD);
    const response = await exports.default.fetch(`${BASE}/context?cwd=C:/somewhere`, { headers: { Authorization: `Bearer ${GOOD}` } });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("# Agent memory — global");
    expect(text).toContain("No backup of this memory has completed yet");
  });
});

describe("health", () => {
  it("answers without auth and reveals nothing", async () => {
    const response = await exports.default.fetch(`${BASE}/health`);
    expect(await response.text()).toBe("ok");
  });
});

describe("temporary memory pause", () => {
  it("pauses /context and /mcp without revoking device tokens when memory_paused = 1", async () => {
    await addDevice("pause-pc", GOOD);
    await env.DB.prepare("INSERT INTO meta (key, value) VALUES ('memory_paused', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();

    expect((await exports.default.fetch(`${BASE}/health`)).status).toBe(200);

    const ctx = await exports.default.fetch(`${BASE}/context`, { headers: { Authorization: `Bearer ${GOOD}` } });
    expect(ctx.status).toBe(200);
    expect(await ctx.text()).toContain("temporarily paused");

    const mcp = await rpc(GOOD, "tools/list");
    expect(mcp.status).toBe(503);

    await env.DB.prepare("DELETE FROM meta WHERE key = 'memory_paused'").run();
    expect((await rpc(GOOD, "tools/list")).status).toBe(200);
  });
});
