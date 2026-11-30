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
