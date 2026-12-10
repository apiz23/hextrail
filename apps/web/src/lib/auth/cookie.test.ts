import { describe, expect, it } from "vitest";

import { isLoopbackHost } from "./cookie";

/**
 * `isLoopbackHost` gates the fail-closed exposure guard: a non-loopback bind
 * with authentication disabled must be treated as unsafe. These cases pin the
 * boundary so a refactor cannot silently widen "loopback" to "anything".
 */
describe("isLoopbackHost", () => {
  it.each([
    [undefined],
    [null],
    [""],
    ["localhost"],
    ["LOCALHOST"],
    ["127.0.0.1"],
    ["127.0.0.2"],
    ["127.255.255.254"],
    ["::1"],
    ["[::1]"],
    ["0:0:0:0:0:0:0:1"],
    [" 127.0.0.1 "],
  ])("treats %j as loopback", (host) => {
    expect(isLoopbackHost(host as string | null | undefined)).toBe(true);
  });

  it.each([
    ["0.0.0.0"],
    ["::"],
    ["192.168.1.10"],
    ["10.0.0.5"],
    ["hextrail.local"],
    ["example.com"],
    // An address in the loopback range but not a real loopback host shape.
    ["127.0.0"],
    ["128.0.0.1"],
  ])("treats %j as non-loopback", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
