import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { chromium } from "playwright";

const ROOT = import.meta.dir;
const OUT = join(ROOT, "public/og");

type Card = {
	name: string;
	label: string;
	title: string;
	sub: string;
	/** A pixel pod from public/brand beside the words, or none. */
	icon?: string;
	/** For an animated pod, the moment of its animation to draw, in ms. */
	frame?: number;
};

const CARDS: Card[] = [
	{
		name: "site",
		label: "Linux kernel · WebAssembly · no install",
		title: "A real VM<br><em>in a tab.</em>",
		sub: "Freeze it mid-command. Export it as a link. Resume it on another device.",
		icon: "frozen",
	},
	{
		name: "pod",
		label: "a frozen machine",
		title: "Someone sent you <em>a machine.</em>",
		sub: "It thaws in your browser, exactly as it was frozen.",
		icon: "thaw",
		frame: 140,
	},
	{
		name: "room",
		label: "crew invite",
		title: "You are invited <em>aboard.</em>",
		sub: "Share a running machine's terminals, live, peer to peer.",
	},
];

const FONTS = "/node_modules/@fontsource";

/**
 * The square app icon: the pod mark on the hull, for GitHub and other
 * directories.
 */
const ICON = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0}
body{width:512px;height:512px;display:grid;place-items:center;
background:radial-gradient(closest-side,rgba(255,181,71,.14),transparent 70%),radial-gradient(420px 420px at 50% 40%,rgba(143,227,240,.12),transparent 70%),#071216}
img{width:360px;height:360px;image-rendering:pixelated}
</style></head><body><img src="/public/brand/running.svg" alt=""></body></html>`;

async function html(c: Card): Promise<string> {
	let wide = c.icon === undefined;
	return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Chakra Petch";font-weight:600;src:url(${FONTS}/chakra-petch/files/chakra-petch-latin-600-normal.woff2)}
@font-face{font-family:"IBM Plex Mono";font-weight:500;src:url(${FONTS}/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2)}
@font-face{font-family:"IBM Plex Sans";font-weight:400;src:url(${FONTS}/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2)}
*{box-sizing:border-box}html,body{margin:0}
body{position:relative;width:1200px;height:630px;overflow:hidden;color:#d5e7ea;
background:radial-gradient(900px 520px at 80% 0%,rgba(143,227,240,.10),transparent 60%),radial-gradient(700px 500px at -10% 110%,rgba(255,181,71,.06),transparent 60%),
repeating-linear-gradient(0deg,transparent 0 39px,rgba(143,227,240,.03) 39px 40px),repeating-linear-gradient(90deg,transparent 0 39px,rgba(143,227,240,.03) 39px 40px),#071216}
.px{image-rendering:pixelated}
.stars{position:absolute;inset:0;background:url(/public/brand/stars.svg) center/1200px auto;opacity:.55}
.glow{position:absolute;right:20px;top:60px;width:500px;height:500px;background:radial-gradient(closest-side,rgba(143,227,240,.18),transparent)}
.text{position:absolute;left:80px;top:72px;bottom:72px;width:${wide ? 1040 : 640}px;display:flex;flex-direction:column}
.lockup{align-self:flex-start;height:44px}
h1{margin:auto 0 0;font:600 ${wide ? 88 : 80}px/.98 "Chakra Petch",sans-serif;color:#e6fbff;letter-spacing:-.01em}
h1 em{font-style:normal;color:#8fe3f0}
.sub{margin-top:26px;max-width:${wide ? 900 : 600}px;font:400 30px/1.35 "IBM Plex Sans",sans-serif}
.label{margin-top:30px;font:500 18px/1 "IBM Plex Mono",monospace;letter-spacing:.16em;text-transform:uppercase;color:#7d9aa0}
.pod{position:absolute;right:70px;top:115px;width:400px;height:400px}.pod svg{width:100%;height:100%}
</style></head><body><div class="stars"></div>${wide ? "" : '<div class="glow"></div>'}
<div class="text"><img class="lockup px" src="/public/brand/lockup.svg" alt=""><h1>${c.title}</h1><div class="sub">${c.sub}</div><div class="label">${c.label}</div></div>
${c.icon ? `<div class="pod px">${await Bun.file(join(ROOT, `public/brand/${c.icon}.svg`)).text()}</div>` : ""}
</body></html>`;
}

let server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(req) {
		let path = decodeURIComponent(new URL(req.url).pathname);
		if (path === "/icon.html")
			return new Response(ICON, { headers: { "content-type": "text/html" } });
		let card = CARDS.find((c) => path === `/${c.name}.html`);
		if (card)
			return new Response(await html(card), {
				headers: { "content-type": "text/html" },
			});
		if (
			(!path.startsWith("/public/brand/") && !path.startsWith(`${FONTS}/`)) ||
			path.includes("..")
		)
			return new Response("not found", { status: 404 });
		return new Response(Bun.file(join(ROOT, path)));
	},
});

await mkdir(OUT, { recursive: true });
let browser = await chromium.launch();
let page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (let c of CARDS) {
	await page.goto(`http://127.0.0.1:${server.port}/${c.name}.html`);
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate((at) => {
		for (let a of document.getAnimations()) {
			a.pause();
			a.currentTime = at;
		}
	}, c.frame ?? Number.MAX_SAFE_INTEGER);
	await page.screenshot({ path: join(OUT, `${c.name}.png`) });
	console.log(`~> public/og/${c.name}.png`);
}
let square = await browser.newPage({ viewport: { width: 512, height: 512 } });
await square.goto(`http://127.0.0.1:${server.port}/icon.html`);
await square.screenshot({ path: join(ROOT, "public/brand/app-icon.png") });
console.log("~> public/brand/app-icon.png");
await browser.close();
void server.stop(true);
