/** Vite asset URLs, for tests that import web modules outside of Vite. */
declare module "*?url" {
	const url: string;
	export default url;
}
