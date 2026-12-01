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
		label: "Real Linux · in a tab · no install",
		title: "Freeze it here.<br><em>Wake it there.</em>",
		sub: 'A running Linux machine, frozen into a link. Whoever opens it gets the machine, <span style="white-space:nowrap">mid-command.</span>',
		icon: "frozen",
	},
	{
		name: "pod",
		label: "a shared machine",
		title: "Someone sent you <em>a machine.</em>",
		sub: "Restore it in your browser, mid-command.",
		icon: "thaw",
		frame: 140,
	},
	{
		name: "room",
		label: "invite",
		title: "You are invited<br>to <em>a machine.</em>",
		sub: "Use its terminals with everyone on it, live, peer to peer.",
	},
];

const FONTS = "/node_modules/@fontsource";

/** The verbs of the front page's hero, with the pod each one shows. */
const BEATS = [
	{ icon: "frozen", verb: "Freeze", rest: "Linux mid-command." },
	{ icon: "transit", verb: "Export", rest: "it as a link." },
	{ icon: "running", verb: "Resume", rest: "it on another device." },
];

/**
 * The README's header, drawn at 2x: the lockup, the tagline and the hero's
 * verbs, beside the pod.
 */
const HEADER = { width: 1280, height: 560 };

function header(): string {
	let beats = BEATS.map(
		(b) =>
			`<li><img class="px ${b.icon}" src="/public/brand/${b.icon}.svg" alt=""><b>${b.verb}</b><span>${b.rest}</span></li>`,
	).join("");
	return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Chakra Petch";font-weight:600;src:url(${FONTS}/chakra-petch/files/chakra-petch-latin-600-normal.woff2)}
@font-face{font-family:"IBM Plex Mono";font-weight:500;src:url(${FONTS}/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2)}
*{box-sizing:border-box}html,body{margin:0}
.card{position:relative;width:${HEADER.width}px;height:${HEADER.height}px;overflow:hidden;color:#e6fbff;border-radius:16px;
background:radial-gradient(700px 420px at 82% 30%,rgba(143,227,240,.12),transparent 60%),radial-gradient(600px 400px at -5% 120%,rgba(255,181,71,.06),transparent 60%),
repeating-linear-gradient(0deg,transparent 0 39px,rgba(143,227,240,.03) 39px 40px),repeating-linear-gradient(90deg,transparent 0 39px,rgba(143,227,240,.03) 39px 40px),#071216}
.px{image-rendering:pixelated}
.stars{position:absolute;inset:0;background:url(/public/brand/stars.svg) center/1280px auto;opacity:.5;-webkit-mask-image:linear-gradient(90deg,transparent 0 56%,#000 74%);mask-image:linear-gradient(90deg,transparent 0 56%,#000 74%);inset:24px}
.text{position:absolute;left:72px;top:60px}
.lockup{display:block;height:48px}
h1{margin:36px 0 32px;font:600 84px/1 "Chakra Petch",sans-serif;letter-spacing:-.01em}
h1 em{font-style:normal;color:#8fe3f0}
ul{display:grid;grid-template-columns:44px max-content max-content;row-gap:14px;margin:0;padding:0;list-style:none}
li{display:grid;grid-column:1/-1;grid-template-columns:subgrid;align-items:baseline;font:600 32px/44px "Chakra Petch",sans-serif}
li img{width:44px;height:44px;object-fit:contain;object-position:right;align-self:center}
li img.transit{width:59px;margin-left:-15px}
li b{padding:0 16px 0 20px;font:500 22px/44px "IBM Plex Mono",monospace;letter-spacing:.12em;text-transform:uppercase;color:#8fe3f0}
.pod{position:absolute;right:80px;top:120px;width:320px;height:320px}.pod svg{width:100%;height:100%}
</style></head><body><div class="card"><div class="stars"></div>
<div class="text"><img class="lockup px" src="/public/brand/lockup.svg" alt=""><h1>Freeze it here.<br><em>Wake it there.</em></h1><ul>${beats}</ul></div>
<div class="pod px">${POD}</div>
</div></body></html>`;
}

let POD = "";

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
		if (path === "/header.html")
			return new Response(header(), {
				headers: { "content-type": "text/html" },
			});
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

POD = await Bun.file(join(ROOT, "public/brand/frozen.svg")).text();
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
let wide = await browser.newPage({
	viewport: HEADER,
	deviceScaleFactor: 2,
});
await wide.goto(`http://127.0.0.1:${server.port}/header.html`);
await wide.evaluate(() => document.fonts.ready);
await wide.screenshot({
	path: join(ROOT, "../../brand/readme-header.png"),
	omitBackground: true,
});
console.log("~> brand/readme-header.png");
await browser.close();
void server.stop(true);
