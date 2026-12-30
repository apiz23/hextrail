import { describe, expect, it } from "vitest";

import { stackByProvider } from "./provider-stack";

describe("stackByProvider", () => {
  it("adds raw ids of one provider together and fills gaps with zero", () => {
    const rows: { label: string; byProvider: Record<string, number> }[] = [
      { label: "a", byProvider: { "claude-code": 2, claude: 1 } },
      { label: "b", byProvider: { codex: 4, "my-sdk": 1 } },
    ];
    const { keys, data } = stackByProvider(rows);
    expect(keys).toEqual(expect.arrayContaining(["claude", "codex", "other"]));
    expect(keys).toHaveLength(3);
    expect(data[0]).toMatchObject({ label: "a", claude: 3, codex: 0, other: 0 });
    expect(data[1]).toMatchObject({ label: "b", claude: 0, codex: 4, other: 1 });
  });

  it("returns no series for empty rows", () => {
    expect(stackByProvider([{ byProvider: {} }]).keys).toEqual([]);
  });
});
