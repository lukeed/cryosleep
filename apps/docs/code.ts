import { language as bash } from "@twinkleplop/bash";
import { language as json } from "@twinkleplop/json";
import { language as typescript } from "@twinkleplop/typescript";
import { language as yaml } from "@twinkleplop/yaml";

import type { Fence } from "@bongo/markdown";

const NAMES: Record<string, string> = {
	sh: "Shell",
	bash: "Shell",
	ts: "TypeScript",
	typescript: "TypeScript",
	js: "JavaScript",
	json: "JSON",
	yaml: "YAML",
	yml: "YAML",
};

const ESCAPE: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};

function escape(text: string): string {
	return text.replace(/[&<>"]/g, (c) => ESCAPE[c] ?? c);
}

/** The twinkleplop highlighters for each fence language the docs use. */
export const languages = {
	bash: bash(),
	sh: "bash",
	typescript: typescript(),
	ts: "typescript",
	js: "typescript",
	json: json(),
	yaml: yaml(),
	yml: "yaml",
};

/** A code block with its file name or language, and a copy button. */
export const fence: Fence = (html, block) => {
	if (!block.lang)
		return `<figure class="code"><pre class="twinkleplop"><code>${escape(block.code)}</code></pre></figure>`;
	let label = block.filename
		? escape(block.filename)
		: (NAMES[block.lang] ?? escape(block.lang));
	return `<figure class="code"><div class="bar"><span>${label}</span><button class="copy" type="button" data-copy>Copy</button></div>${html}</figure>`;
};
