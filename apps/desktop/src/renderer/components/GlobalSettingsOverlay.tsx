import type { ApiModel } from "../lib/api-types";
import type { ModelSelection } from "../lib/model-selection";
import { Dialog } from "./Dialog";
import { ModelSelect, RUNTIME_DEFAULT_OPTION } from "./ModelSelect";

interface GlobalSettingsOverlayProps {
  readonly open: boolean;
  readonly defaultModelSelection: ModelSelection;
  readonly onSelectDefaultModel: (selection: ModelSelection) => void;
  readonly modelGroups: ReadonlyArray<[string, readonly ApiModel[]]>;
  readonly onSave: () => void;
  readonly onClose: () => void;
}

/** Global settings modal: the app-wide default model for bots with no override. */
export function GlobalSettingsOverlay({
  open,
  defaultModelSelection,
  onSelectDefaultModel,
  modelGroups,
  onSave,
  onClose,
}: GlobalSettingsOverlayProps) {
  return (
    <Dialog open={open} title="Global settings" size="md" showClose onClose={onClose}>
      <label className="settings-field">
        <span>Default model (bots without an override)</span>
        <ModelSelect
          selection={defaultModelSelection}
          onSelect={onSelectDefaultModel}
          modelGroups={modelGroups}
          defaultOption={RUNTIME_DEFAULT_OPTION()}
        />
      </label>
      <div className="actions">
        <button type="button" className="pill-button" onClick={onSave}>
          Save settings
        </button>
      </div>
    </Dialog>
  );
}
