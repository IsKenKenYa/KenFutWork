import { History } from "lucide-react";
import { useCanvasEngine } from "../engine/context.js";
import type { NodeHistoryEntry } from "../schema/index.js";

export interface HistoryStripProps {
  nodeId: string;
  history?: NodeHistoryEntry[];
  activeHistoryId?: string;
}

export function HistoryStrip(props: HistoryStripProps) {
  const { nodeId, history = [], activeHistoryId } = props;
  const { store } = useCanvasEngine();

  if (history.length === 0) return null;

  return (
    <div className="kfc-history-strip" data-testid={`history-strip-${nodeId}`}>
      <div className="kfc-history-strip__label">
        <History size={11} />
        <span>历史版本</span>
      </div>
      <div className="kfc-history-strip__list">
        {history.map((entry, idx) => {
          const isActive = entry.id === activeHistoryId;
          const firstImg = Object.values(entry.outputs).find(
            (item) => item.kind === "image" && item.url,
          );
          return (
            <button
              key={entry.id}
              type="button"
              className={
                isActive
                  ? "kfc-history-chip kfc-history-chip--active"
                  : "kfc-history-chip"
              }
              data-testid={`history-item-${entry.id}`}
              onClick={() => {
                store.getState().dispatch({
                  type: "selectNodeHistory",
                  nodeId,
                  historyId: entry.id,
                });
              }}
            >
              {firstImg?.url ? (
                <img
                  src={firstImg.url}
                  alt={entry.label ?? `版本 ${idx + 1}`}
                  className="kfc-history-chip__thumb"
                />
              ) : null}
              <span>{entry.label ?? `v${idx + 1}`}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
