// The settings page's Review model section: the model reviews run on, `ModelPicker` with "the
// conversation's model" as the default, and a line saying the model reads the conversation.

import { Stack } from "@earendil-works/elanor-react";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { ErrorLine, RowList, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { messages } from "../messages.ts";

/** What the Review model section shows and does. */
export type ReviewModelProps = {
	/** The models offered here, `undefined` while they load. */
	readonly models: readonly ProviderRows[] | undefined;
	/** The stored review model; `null`: the conversation's own model. */
	readonly value: ModelChoice | null;
	/** Why the models could not be listed, if they could not. */
	readonly modelsError: string | undefined;
	readonly error: string | undefined;
	/** Given only to an editor; `undefined` shows the choice without a control. */
	readonly onChange?: (choice: ModelChoice) => void;
	readonly onNone?: () => void;
};

/** The review model picker, the default line and the line about what the model reads. */
export function ReviewModelSection({ models, value, modelsError, error, onChange, onNone }: ReviewModelProps) {
	const { t } = useMessages(messages);
	return (
		<Stack data-web-review-model="" gap="xxSmall">
			<RowList data={{ "data-web-review-model-picker": "" }}>
				<ModelPicker models={models} onChange={onChange} onNone={onNone} value={value} variant="rows" />
			</RowList>
			{value === null ? (
				<RowNote data={{ "data-web-review-model-default": "" }}>{t("reviewModelDefault")}</RowNote>
			) : null}
			<RowNote data={{ "data-web-review-model-line": "" }}>{t("reviewModelLine")}</RowNote>
			<ErrorLine text={modelsError} />
			<ErrorLine text={error} />
		</Stack>
	);
}
