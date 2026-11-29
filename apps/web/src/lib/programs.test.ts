import { describe, expect, setDefaultTimeout, test } from "bun:test";

import { createKernel } from "unkernel";

import * as programs from "./programs";

setDefaultTimeout(60_000);

const PS = `PID   USER     COMMAND
    1 /sbin/init
    2 [kthreadd]
   23 [khvcd]
   84 -sh
   85 {kwtty} /usr/bin/kwbox tty serve
   89 -sh
   90 nc -lk -p 8080 -e cat
   91 -sh
   92 wget -qO- https://dl-cdn.alpinelinux.org/alpine/
   94 sh -c ps -o pid,args; echo ---; netstat -tlnp 2>/dev/null
   95 ps -o pid,args`;

const NETSTAT = `Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name
tcp        0      0 0.0.0.0:8080            0.0.0.0:*               LISTEN      90/nc`;

describe("programs", () => {
	test("lists what runs, without kernel threads or helpers, with listening ports", () => {
		expect(programs.parse(PS, NETSTAT)).toEqual([
			{ command: "nc -lk -p 8080 -e cat", count: 1, ports: [8080] },
			{ command: "-sh", count: 3, ports: [] },
			{
				command: "wget -qO- https://dl-cdn.alpinelinux.org/alpine/",
				count: 1,
				ports: [],
			},
		]);
	});

	test("reads a running machine", async () => {
		let vm = await createKernel({ memoryMiB: 256 });
		try {
			let pty = await vm.spawn(undefined, undefined, { cols: 80, rows: 24 });
			let reader = pty.output.getReader();
			void (async () => {
				while (!(await reader.read()).done);
			})();
			await pty.write("nc -lk -p 7070 -e cat &\n");
			let found: programs.Program | undefined;
			for (let i = 0; i < 50 && !found; i++) {
				await Bun.sleep(100);
				found = (await programs.list(vm)).find((p) =>
					p.command.startsWith("nc "),
				);
			}
			expect(found).toEqual({
				command: "nc -lk -p 7070 -e cat",
				count: 1,
				ports: [7070],
			});
		} finally {
			vm.stop();
		}
	});
});
