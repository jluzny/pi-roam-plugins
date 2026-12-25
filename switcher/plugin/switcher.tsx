// The switcher itself, over what `web.tsx` gives it. Held open by Ctrl: letting go takes the selected row.
import { Modal } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, useEffect, useRef } from "react";
import { messages } from "./messages.ts";
import type { Entry } from "./order.ts";
import styles from "./switcher.module.css";

export type Row = Entry & {
	readonly session: import("@earendil-works/pi-roam/v1").WorkspaceId;
	/** A subagent's conversation; none for the session itself. */
	readonly conversation?: string | undefined;
	readonly spaceId: string;
};

/** Herdr's space colours. */
const COLOURS = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a"];

const colourOf = (id: string) => COLOURS[[...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % COLOURS.length];

const STATUS_NAMES = {
	"needs-you": "needsYou",
	failed: "failed",
	working: "working",
	unread: "unread",
	idle: "idle",
} as const;

export function Switcher({
	rows,
	index,
	onMove,
	onSelect,
	onFinish,
}: {
	readonly rows: readonly Row[];
	readonly index: number;
	readonly onMove: (delta: number) => void;
	readonly onSelect: (index: number) => void;
	readonly onFinish: (key: string | undefined) => void;
}) {
	const { t } = useMessages(messages);
	const list = useRef<HTMLDivElement>(null);
	const selected = rows[index];
	// Taking a row leaves the focus to the page it opens; closing gives it back where it was.
	const took = useRef(false);
	const take = (key: string | undefined) => {
		took.current = key !== undefined;
		onFinish(key);
	};

	// Listened for on the window, ahead of the page's own keys: the modal's focus handling takes Tab for itself.
	const live = useRef({ selected, onMove, onFinish: take });
	live.current = { selected, onMove, onFinish: take };
	useEffect(() => {
		const down = (event: KeyboardEvent) => {
			const { selected, onMove, onFinish } = live.current;
			if (event.key === "Tab" || event.code === "Backquote") onMove(event.shiftKey ? -1 : 1);
			else if (event.key === "ArrowDown") onMove(1);
			else if (event.key === "ArrowUp") onMove(-1);
			else if (event.key === "Enter") onFinish(selected?.key);
			else if (event.key === "Escape") onFinish(undefined);
			else return;
			event.preventDefault();
			event.stopImmediatePropagation();
		};
		const up = (event: KeyboardEvent) => {
			if (event.key === "Control") live.current.onFinish(live.current.selected?.key);
		};
		const away = () => live.current.onFinish(undefined);
		window.addEventListener("keydown", down, true);
		window.addEventListener("keyup", up, true);
		window.addEventListener("blur", away);
		return () => {
			window.removeEventListener("keydown", down, true);
			window.removeEventListener("keyup", up, true);
			window.removeEventListener("blur", away);
		};
	}, []);

	useEffect(() => {
		list.current?.children[index]?.scrollIntoView({ block: "nearest" });
	}, [index]);

	return (
		<Modal.Root onOpenChange={(next) => (next ? undefined : take(undefined))} open>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup
						className={styles.popup}
						data-switcher=""
						finalFocus={() => !took.current}
						initialFocus={list}
					>
						<Modal.Title className={styles.title}>{t("title")}</Modal.Title>
						{rows.length === 0 ? (
							<p className={styles.empty}>{t("empty")}</p>
						) : (
							<div
								aria-activedescendant={selected === undefined ? undefined : `switcher-${selected.key}`}
								aria-label={t("title")}
								className={styles.list}
								ref={list}
								role="listbox"
								tabIndex={0}
							>
								{rows.map((row, at) => (
									// biome-ignore lint/a11y/useKeyWithClickEvents: the keys are the window's, above.
									<div
										aria-selected={at === index}
										className={row.conversation === undefined ? styles.row : `${styles.row} ${styles.sub}`}
										data-switcher-row={row.key}
										id={`switcher-${row.key}`}
										key={row.key}
										onClick={() => take(row.key)}
										// Movement only: a list opening under a resting pointer keeps the keyboard's row.
										onMouseMove={at === index ? undefined : () => onSelect(at)}
										role="option"
										tabIndex={-1}
									>
										<span className={styles.status}>
											<span className={styles.title}>{t(STATUS_NAMES[row.status])}</span>
											{row.status === "working" ? (
												<WorkingMark working />
											) : (
												<span aria-hidden className={styles.dot} data-status={row.status} />
											)}
										</span>
										<span className={styles.label} data-status={row.status} title={row.label}>
											{row.label}
										</span>
										{row.status === "needs-you" || row.status === "failed" ? (
											<span aria-hidden className={styles.word} data-status={row.status}>
												{t(STATUS_NAMES[row.status])}
											</span>
										) : null}
										{row.space === "" ? null : (
											<>
												<span
													aria-hidden
													className={styles.badge}
													style={{ "--badge": colourOf(row.spaceId) } as CSSProperties}
												>
													{[...row.space][0]?.toUpperCase()}
												</span>
												<span className={styles.project} title={row.space}>
													{row.space}
												</span>
											</>
										)}
									</div>
								))}
							</div>
						)}
						<p className={styles.hint}>{t("hint")}</p>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}
