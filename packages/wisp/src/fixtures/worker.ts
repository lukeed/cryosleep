import * as workers from "../workers";

export default {
	fetch: (request: Request) =>
		workers.handle(request, {
			motd: "from workers",
			allow: (t) =>
				new URL(request.url).searchParams.get("port") === String(t.port),
		}),
};
