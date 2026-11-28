import { describe, expect, test } from "bun:test";

import * as address from "./address";

describe("address", () => {
	test("tells public addresses from local and reserved ones", () => {
		let cases: [string, boolean | undefined][] = [
			["1.1.1.1", true],
			["8.8.8.8", true],
			["2606:4700:4700::1111", true],
			["[2606:4700:4700::1111]", true],
			["127.0.0.1", false],
			["10.1.2.3", false],
			["172.16.0.1", false],
			["172.32.0.1", true],
			["192.168.1.1", false],
			["169.254.169.254", false],
			["100.64.0.1", false],
			["0.0.0.0", false],
			["224.0.0.1", false],
			["255.255.255.255", false],
			["198.18.0.1", false],
			["::1", false],
			["::", false],
			["fe80::1", false],
			["fd00::1", false],
			["ff02::1", false],
			["::ffff:127.0.0.1", false],
			["::ffff:7f00:1", false],
			["::ffff:1.1.1.1", true],
			["64:ff9b::a00:1", false],
			["2001:db8::1", false],
			["::127.0.0.1", false],
			["example.com", undefined],
			["1.2.3", undefined],
			["01.2.3.4", undefined],
			["256.1.1.1", undefined],
			["1:2:3:4:5:6:7:8:9", undefined],
			["1::2::3", undefined],
		];
		for (let [ip, want] of cases)
			expect([ip, address.isPublic(ip)]).toEqual([ip, want]);
	});

	test("treats localhost names as local", () => {
		expect(address.isLocal("localhost")).toBe(true);
		expect(address.isLocal("api.LOCALHOST.")).toBe(true);
		expect(address.isLocal("10.0.0.1")).toBe(true);
		expect(address.isLocal("example.com")).toBe(false);
		expect(address.isLocal("1.1.1.1")).toBe(false);
	});
});
