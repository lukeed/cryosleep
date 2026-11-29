import { renderSVG } from "uqr";

/** `text` as a QR code, dark on light so any phone camera reads it. */
export function Qr(props: { text: string; label: string }) {
	return (
		<div
			class="qr"
			role="img"
			aria-label={props.label}
			innerHTML={renderSVG(props.text, {
				border: 2,
				whiteColor: "#e6fbff",
				blackColor: "#071216",
			})}
		/>
	);
}
