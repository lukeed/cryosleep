/** What `settled` reads of an unkernel machine. */
type Machine = { stats(): { vsock?: { open: number } } };

/**
 * Waits until every vsock connection has finished closing, for a machine whose
 * only connections were `exec`s. An `exec` resolves on the exit status, while
 * its connection can still be closing: the host's last SHUTDOWN stays queued
 * until the guest reads it. unkernel refuses a snapshot while packets for the
 * guest are queued ("vsock packets in flight"), and on a busy machine the guest
 * reads them late.
 *
 * @example
 * 	await vm.exec("true");
 * 	await settled(vm);
 * 	let s = await vm.snapshot({ stop: true });
 */
export async function settled(vm: Machine, ms = 10_000): Promise<void> {
	let end = Date.now() + ms;
	while ((vm.stats().vsock?.open ?? 0) > 0) {
		if (Date.now() > end)
			throw new Error(
				`${vm.stats().vsock?.open} vsock connections still open after ${ms} ms`,
			);
		await Bun.sleep(5);
	}
}
