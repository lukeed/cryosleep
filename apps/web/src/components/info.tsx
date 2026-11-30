import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTrigger,
} from "@ui-sdk/solid/popover";

/**
 * An info button that explains `term`; it opens on click or tap, so it works on
 * touch screens too.
 */
export function Info(props: { term: string; text: string }) {
	return (
		<Popover>
			<PopoverTrigger class="info" aria-label={`What ${props.term} means`}>
				<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
					<circle
						cx="7"
						cy="7"
						r="6"
						fill="none"
						stroke="currentColor"
						stroke-width="1.2"
					/>
					<path d="M7 6v4M7 3.6v.8" stroke="currentColor" stroke-width="1.4" />
				</svg>
			</PopoverTrigger>
			<PopoverContent class="info-tip panel" side="top" collisionPadding={16}>
				<PopoverDescription>{props.text}</PopoverDescription>
			</PopoverContent>
		</Popover>
	);
}
