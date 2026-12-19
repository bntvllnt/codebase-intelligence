import { afterEach, describe, it, expect, vi } from "vitest";
import {
  buildPromptItems,
  toggleItem,
  toggleAll,
  collectSelection,
  renderMenu,
  promptSelection,
} from "./prompt.js";
import { AGENT_TARGETS } from "./index.js";

describe("buildPromptItems", () => {
  it("has one row per agent plus a skill row", () => {
    const items = buildPromptItems(["agents", "claude"], false);
    expect(items).toHaveLength(AGENT_TARGETS.length + 1);
    expect(items[items.length - 1].id).toBe("skill");
  });

  it("preselects the given agents and skill", () => {
    const items = buildPromptItems(["agents", "claude"], true);
    const checked = new Set(items.filter((i) => i.checked).map((i) => i.id));
    expect(checked.has("agents")).toBe(true);
    expect(checked.has("claude")).toBe(true);
    expect(checked.has("gemini")).toBe(false);
    expect(checked.has("skill")).toBe(true);
  });
});

describe("collectSelection", () => {
  it("reduces checked rows to agents + skill", () => {
    const items = buildPromptItems(["claude"], false);
    toggleItem(items, items.findIndex((i) => i.id === "gemini"));
    toggleItem(items, items.findIndex((i) => i.id === "skill"));
    const sel = collectSelection(items);
    expect(sel.agents.sort()).toEqual(["claude", "gemini"]);
    expect(sel.skill).toBe(true);
  });

  it("empty when nothing is checked", () => {
    const items = buildPromptItems([], false);
    const sel = collectSelection(items);
    expect(sel.agents).toEqual([]);
    expect(sel.skill).toBe(false);
  });
});

describe("toggleItem / toggleAll", () => {
  it("toggleItem flips a single row", () => {
    const items = buildPromptItems([], false);
    expect(items[0].checked).toBe(false);
    toggleItem(items, 0);
    expect(items[0].checked).toBe(true);
  });

  it("toggleAll checks all when some are unchecked, then clears", () => {
    const items = buildPromptItems(["agents"], false);
    toggleAll(items);
    expect(items.every((i) => i.checked)).toBe(true);
    toggleAll(items);
    expect(items.every((i) => !i.checked)).toBe(true);
  });
});

describe("renderMenu", () => {
  it("marks the cursor row and renders checkboxes", () => {
    const items = buildPromptItems(["agents"], false);
    const out = renderMenu(items, 0);
    const lines = out.split("\n");
    expect(lines).toHaveLength(items.length);
    expect(lines[0].startsWith(">")).toBe(true);
    expect(lines[1].startsWith(" ")).toBe(true);
    expect(out).toContain("[x]");
    expect(out).toContain("[ ]");
  });
});

describe("promptSelection (non-TTY fallback)", () => {
  it("returns the preselection unchanged when stdin is not a TTY", async () => {
    // Under vitest stdin is not a TTY, so promptSelection cannot read
    // keystrokes and must fall back to the seeded preselection.
    expect(process.stdin.isTTY).toBeFalsy();
    const sel = await promptSelection(["agents", "claude"], true);
    expect(sel).toEqual({ agents: ["agents", "claude"], skill: true });
  });

  it("falls back to an empty selection when nothing is preselected", async () => {
    const sel = await promptSelection([], false);
    expect(sel).toEqual({ agents: [], skill: false });
  });
});

interface Key {
  name?: string;
  ctrl?: boolean;
}

describe("promptSelection (interactive TTY)", () => {
  const stdin = process.stdin;
  const rawModeCalls: boolean[] = [];
  let screen = "";

  function attachTerminal(): void {
    rawModeCalls.length = 0;
    screen = "";
    Object.defineProperty(stdin, "isTTY", { value: true, configurable: true });
    Object.defineProperty(stdin, "setRawMode", {
      value: (mode: boolean): typeof stdin => {
        rawModeCalls.push(mode);
        return stdin;
      },
      configurable: true,
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      screen += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    });
  }

  function press(str: string | undefined, key: Key = {}): void {
    stdin.emit("keypress", str, key);
  }

  afterEach(() => {
    stdin.removeAllListeners("keypress");
    stdin.removeAllListeners("data");
    Reflect.deleteProperty(stdin, "isTTY");
    Reflect.deleteProperty(stdin, "setRawMode");
    vi.restoreAllMocks();
  });

  it("moves with j, toggles with space and confirms with enter", async () => {
    attachTerminal();
    const pending = promptSelection([], false);

    press("j", { name: "j" });
    press(" ", { name: "space" });
    press("\r", { name: "return" });

    expect(await pending).toEqual({ agents: [AGENT_TARGETS[1].id], skill: false });
    expect(rawModeCalls).toEqual([true, false]);
    expect(screen).toContain("Select what to set up");
    expect(screen).toContain("[x]");
  });

  it("wraps the cursor from the first row up to the skill row", async () => {
    attachTerminal();
    const pending = promptSelection(["agents"], false);

    press(undefined, { name: "up" });
    press(" ", { name: "space" });
    press(undefined, { name: "enter" });

    expect(await pending).toEqual({ agents: ["agents"], skill: true });
  });

  it("wraps the cursor from the last row back to the first", async () => {
    attachTerminal();
    const pending = promptSelection([], false);

    for (let step = 0; step < AGENT_TARGETS.length; step += 1) press(undefined, { name: "down" });
    press(" ", { name: "space" });
    press(undefined, { name: "down" });
    press(" ", { name: "space" });
    press(undefined, { name: "return" });

    expect(await pending).toEqual({ agents: [AGENT_TARGETS[0].id], skill: true });
  });

  it("selects everything with a, clears with a again, and ignores unrelated keys", async () => {
    attachTerminal();
    const everything = promptSelection(["agents"], false);
    press("a", { name: "a" });
    press("x", { name: "x" });
    press(undefined, { name: "return" });
    expect(await everything).toEqual({ agents: AGENT_TARGETS.map((target) => target.id), skill: true });

    attachTerminal();
    const nothing = promptSelection(["agents"], true);
    press("a", { name: "a" });
    press("a", { name: "a" });
    press(undefined, { name: "return" });
    expect(await nothing).toEqual({ agents: [], skill: false });
  });

  it("redraws the menu in place after every keypress", async () => {
    attachTerminal();
    const pending = promptSelection([], false);

    press("j", { name: "j" });
    press(undefined, { name: "return" });
    await pending;

    expect(screen).toContain(`\x1b[${String(AGENT_TARGETS.length + 1)}A\x1b[0J`);
  });

  it("returns null and restores the terminal on escape or ctrl-c", async () => {
    attachTerminal();
    const escaped = promptSelection(["agents"], true);
    press(undefined, { name: "escape" });
    expect(await escaped).toBeNull();
    expect(rawModeCalls).toEqual([true, false]);
    expect(stdin.listenerCount("keypress")).toBe(0);

    attachTerminal();
    const interrupted = promptSelection(["agents"], true);
    press("\u0003", { name: "c", ctrl: true });
    expect(await interrupted).toBeNull();
    expect(rawModeCalls).toEqual([true, false]);
  });
});
