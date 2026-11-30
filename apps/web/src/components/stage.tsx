import {
	Progress,
	ProgressIndicator,
	ProgressLabel,
	ProgressTrack,
} from "@ui-sdk/solid/progress";

/**
 * What a machine is waiting on, in words, with a bar that fills when the bytes
 * are known.
 */
export type Stage = { label: string; progress: number | null };

/**
 * A stage of joining or restoring: its label, and a bar (moving when the amount
 * is unknown).
 */
export function StageBar(props: { stage: Stage }) {
	return (
		<Progress class="progress stage" value={props.stage.progress}>
			<ProgressLabel class="label">
				{props.stage.progress === null
					? props.stage.label
					: `${props.stage.label} ${props.stage.progress}%`}
			</ProgressLabel>
			<ProgressTrack class="progress-track">
				<ProgressIndicator class="progress-fill" />
			</ProgressTrack>
		</Progress>
	);
}
