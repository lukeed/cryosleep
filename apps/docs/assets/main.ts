for (let button of document.querySelectorAll<HTMLButtonElement>(
	"[data-copy]",
)) {
	button.addEventListener("click", async () => {
		let code =
			button.closest("figure")?.querySelector("code")?.textContent ?? "";
		await navigator.clipboard.writeText(code);
		button.textContent = "Copied";
		setTimeout(() => (button.textContent = "Copy"), 1500);
	});
}

if (matchMedia("(max-width: 860px)").matches)
	document.querySelector("details.side")?.removeAttribute("open");

for (let table of document.querySelectorAll<HTMLTableElement>(".prose table")) {
	let labels = [...table.querySelectorAll("thead th")].map(
		(th) => th.textContent?.trim() ?? "",
	);
	for (let row of table.tBodies[0]?.rows ?? []) {
		for (let [i, cell] of [...row.cells].entries()) {
			if (i > 0 && labels[i]) {
				cell.dataset.label = labels[i];
			}
		}
	}
}
