import React from 'react';
import { Undo2 } from 'lucide-react';
import { Button, StatusTag, formatDateShort } from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';

export function HistoryPage({ store }: { store: KuraStore }) {
  const { snap, undoOperation } = store;
  const logs = snap?.state.log ?? [];

  return (
    <div className="h-full flex flex-col min-h-0 kura-view-enter">
      <div className="h-[61px] px-6 border-b border-[var(--divider)] flex items-center justify-between shrink-0">
        <span className="text-[13px] text-[var(--text-secondary)]">
          所有文件与配置变更均先写入 WAL 日志再执行，已完成的操作支持安全撤销。
        </span>
        <span className="text-[12px] text-[var(--text-tertiary)] tabular">
          共 {logs.length} 条记录
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-3 min-h-0">
        {logs.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-[var(--text-secondary)]">
            暂无操作记录。
          </div>
        ) : (
          <div className="divide-y divide-[var(--divider)] border-b border-[var(--divider)]">
            {logs.map((l) => {
              const statusTone =
                l.status === 'done'
                  ? 'success'
                  : l.status === 'failed'
                    ? 'danger'
                    : l.status === 'undone'
                      ? 'neutral'
                      : 'warning';
              const statusLabel =
                l.status === 'done'
                  ? '已完成'
                  : l.status === 'failed'
                    ? '失败'
                    : l.status === 'undone'
                      ? '已撤销'
                      : '执行中';

              return (
                <div
                  key={l.id}
                  className="py-3 px-2 -mx-2 flex items-center gap-3 hover:bg-[var(--hover)] rounded-[var(--radius-md)]"
                >
                  <StatusTag tone={statusTone}>{statusLabel}</StatusTag>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] text-[var(--text-primary)] truncate">
                      {l.summary}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-tertiary)] tabular mt-0.5">
                      {formatDateShort(l.at)}
                      {l.error ? ` · ${l.error}` : ''}
                    </div>
                  </div>
                  {l.status === 'done' && l.inverse && l.inverse.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => undoOperation(l.id)}
                    >
                      <Undo2 size={13} />
                      撤销
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
