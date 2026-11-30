/**
 * A program running in the guest: its command line, how many run, and the TCP
 * ports they listen on.
 */
export type Program = { command: string; count: number; ports: number[] };

/** What `list` needs from a machine: unkernel's KernelInstance fits. */
export type Exec = {
	exec(
		file: string,
		args: readonly string[],
		options: { user: string },
	): Promise<{ stdout: string }>;
};

const SCRIPT = "ps -o pid,args; echo ---; netstat -tlnp 2>/dev/null";
/** Login shells: the terminal tabs already show them. */
const SHELL = /^-?(ash|sh|bash|zsh)$/;

/**
 * The programs in `ps` output, without kernel threads, init, login shells,
 * unkernel's own helpers and the listing itself, with the ports `netstat -tlnp`
 * says they listen on. Identical command lines count together.
 *
 * @example
 * 	programs.parse(ps, netstat);
 */
export function parse(ps: string, netstat: string): Program[] {
	let ports = new Map<number, number[]>();
	for (let line of netstat.split("\n")) {
		let m = /^tcp6?\s+\d+\s+\d+\s+\S+:(\d+)\s+\S+\s+LISTEN\s+(\d+)\//.exec(
			line.trim(),
		);
		if (!m) continue;
		let pid = Number(m[2]);
		ports.set(pid, [...(ports.get(pid) ?? []), Number(m[1])]);
	}
	let out = new Map<string, Program>();
	for (let line of ps.split("\n").slice(1)) {
		let m = /^\s*(\d+)\s+(.+)$/.exec(line);
		if (!m) continue;
		let command = m[2]!.trim();
		if (
			command.startsWith("[") ||
			command === "/sbin/init" ||
			command.includes("kwbox") ||
			command.includes("ps -o pid,args") ||
			SHELL.test(command)
		)
			continue;
		let p = out.get(command) ?? { command, count: 0, ports: [] };
		p.count++;
		p.ports = [
			...new Set([...p.ports, ...(ports.get(Number(m[1])) ?? [])]),
		].sort((a, b) => a - b);
		out.set(command, p);
	}
	return [...out.values()].sort(
		(a, b) =>
			b.ports.length - a.ports.length || a.command.localeCompare(b.command),
	);
}

/**
 * The programs running in `vm` now, read as root so `netstat` can name each
 * listener.
 *
 * @example
 * 	let running = await programs.list(vm);
 */
export async function list(vm: Exec): Promise<Program[]> {
	let r = await vm.exec("sh", ["-c", SCRIPT], { user: "root" });
	let [ps = "", netstat = ""] = r.stdout.split("\n---\n");
	return parse(ps, netstat);
}
