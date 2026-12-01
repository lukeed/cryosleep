import { parseArgs } from "node:util";

import * as blackbox from "@cryosleep/blackbox";
import * as shuttle from "@cryosleep/shuttle";
import { createKernel, directBackend, fetchDistro } from "unkernel";

import pkg from "../package.json" with { type: "json" };
import * as auth from "./auth";
import * as term from "./term";

import type { KernelInstance } from "unkernel";

const HELP = `
  Usage
    cryosleep run [options]       Boot a machine here and attach to it
    cryosleep open <link>         Restore a shared machine here and attach to it
    cryosleep login               Sign in with GitHub
    cryosleep logout              Forget the sign-in

  Options
    -d, --distro     alpine or debian  (default alpine)
    -m, --memory     Guest memory in MiB  (default 1024)
    -s, --share      run: freeze the machine into a link when you detach
    -x, --exec       open: run one command instead of attaching, then exit
        --offline    run: boot without network
        --net        open: give the restored machine network (off by default: a stranger's pod could reach your LAN)
        --api        API origin  (default https://api.cryosleep.dev)
    -v, --version    Displays current version
    -h, --help       Displays this message

  Ctrl-] detaches from the machine.
`;

function fail(message: string): never {
	process.stderr.write(`ERROR ${message}\n`);
	process.exit(2);
}

try {
	var { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			distro: { type: "string", short: "d", default: "alpine" },
			memory: { type: "string", short: "m", default: "1024" },
			share: { type: "boolean", short: "s", default: false },
			exec: { type: "string", short: "x" },
			offline: { type: "boolean", default: false },
			net: { type: "boolean", default: false },
			api: {
				type: "string",
				default: process.env.CRYOSLEEP_API ?? "https://api.cryosleep.dev",
			},
			version: { type: "boolean", short: "v" },
			help: { type: "boolean", short: "h" },
		},
	});
} catch (err) {
	fail(err instanceof Error ? err.message : String(err));
}

if (values.version) {
	process.stdout.write(`${pkg.name}, v${pkg.version}\n`);
	process.exit(0);
}

let [command, arg] = positionals;
if (values.help || !command) {
	process.stdout.write(HELP + "\n");
	process.exit(values.help ? 0 : 2);
}

let api = values.api;
let say = (line: string) => process.stderr.write(`~> ${line}\n`);
let DISTROS = ["alpine", "debian"];

async function shell(
	vm: KernelInstance,
	session?: string,
): Promise<"ended" | "detached"> {
	let size = {
		cols: process.stdout.columns || 80,
		rows: process.stdout.rows || 24,
	};
	let pty = session
		? await vm.attach(session, { ...size, replay: true })
		: await vm.spawn(undefined, [], { ...size, detachable: true });
	return term.attach(pty);
}

try {
	if (command === "login") {
		say(`signed in; saved to ${await auth.login(api, say)}`);
	} else if (command === "logout") {
		await auth.logout();
		say("signed out");
	} else if (command === "run") {
		let distro =
			values.distro === "debian"
				? "debian"
				: values.distro === "alpine"
					? "alpine"
					: fail(`Unknown distro "${values.distro}"`);
		let memory = Number(values.memory);
		if (!Number.isInteger(memory) || memory < 64)
			fail(`Invalid --memory "${values.memory}"`);
		say(`booting ${distro}`);
		let vm = await createKernel({
			distro: await fetchDistro(distro),
			memoryMiB: memory,
			net: values.offline ? undefined : directBackend(),
		});
		let how = await shell(vm);
		if (values.share && how === "detached") {
			let token = await auth.token(api);
			if (!token) fail("Sign in first to share: cryosleep login");
			say("freezing");
			let shared = await shuttle.send(vm, { api, token });
			process.stdout.write(`${shared.url}\n`);
		}
		vm.stop();
	} else if (command === "open") {
		if (!arg || !blackbox.parse(arg))
			fail("open needs a cryosleep link, with the part after #");
		say("thawing");
		let token = await auth.token(api);
		let pod = await blackbox.open(arg, { api, token });
		let name = pod.manifest.distro?.name;
		if (name !== undefined && !DISTROS.includes(name))
			fail(`This machine runs ${name}, which cryosleep cannot thaw`);
		let image = name ? await fetchDistro(name) : undefined;
		let vm = await shuttle.resume(pod, {
			distro: image,
			net: values.net ? directBackend() : undefined,
		});
		if (values.exec !== undefined) {
			let r = await vm.exec("sh", ["-lc", values.exec]);
			process.stdout.write(r.stdout);
			process.stderr.write(r.stderr);
			vm.stop();
			process.exit(r.exitCode ?? 1);
		}
		await shell(vm, pod.manifest.sessions.at(-1));
		vm.stop();
	} else fail(`Unknown command "${command}"; see --help`);
	process.exit(0);
} catch (err) {
	fail(err instanceof Error ? err.message : String(err));
}
