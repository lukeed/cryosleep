import { describe, expect, test } from "bun:test";

import { network } from "./auth";

describe("network", () => {
	test("keys IPv4 by address and IPv6 by its /64", () => {
		expect(network("203.0.113.9")).toBe("203.0.113.9");
		expect(network("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
		expect(network("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
		expect(network("2001:0db8:0001:0002:ffff::1")).toBe("2001:db8:1:2::/64");
		expect(network("2001:db8::1")).toBe("2001:db8:0:0::/64");
	});
});
