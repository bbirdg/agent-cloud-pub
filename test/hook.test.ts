import { describe, expect, it } from "vitest";
import { hookOutput } from "../src/hook.ts";

describe("session hook output", () => {
  it("answers each agent in the form it adds to the session", () => {
    const claude = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "memory" } };
    expect(JSON.parse(hookOutput(undefined, "memory"))).toEqual(claude);
    expect(JSON.parse(hookOutput("codex", "memory"))).toEqual(claude);
    expect(JSON.parse(hookOutput("cursor", "memory"))).toEqual({ additional_context: "memory" });
    expect(JSON.parse(hookOutput("antigravity", "memory"))).toEqual({ injectSteps: [{ systemMessage: { systemMessage: "memory" } }] });
  });
});
