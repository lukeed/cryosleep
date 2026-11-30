import { markdown } from "@bongo/markdown";
import { twinkleplop } from "@bongo/markdown/twinkleplop";

import * as code from "./code";
import * as utils from "./utils";

import type { Config } from "@bongo/bongo";

export default {
	$site: {
		lang: "en",
		title: "cryosleep docs",
		url: "https://cryosleep.dev/docs/",
		description:
			"Running Linux machines that freeze into encrypted pods, move, and share: the cryosleep packages and how to use them.",
	},
	$utils: { ...utils },
	plugins: [
		markdown({
			headingIds: true,
			highlighter: twinkleplop({ languages: code.languages }),
			fence: code.fence,
		}),
	],
} satisfies Config;
