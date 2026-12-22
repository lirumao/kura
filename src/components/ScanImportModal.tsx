import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button, Modal, StatusTag } from '../design-system/primitives';
import type { KuraStore } from '../stores/useKuraStore';

export function ScanImportModal({ store }: { store: KuraStore }) {
  const {
    scanOpen,
    setScanOpen,
    discovered,
    discovering,
    runDiscover,
    takeoverSkill,
    indexOnlySkill,
  } = store;

  return (
    <Modal
      open={scanOpen}
      onClose={() => setScanOpen(false)}
      title="扫描并导入本机 Skills"
      subtitle="收纳到 Kura 后，资源本体集中保存，原有 Agent 通过链接或追踪拷贝继续访问；原目录保留备份。"
      width="max-w-[640px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => runDiscover(true)} disabled={discovering}>
            <RefreshCw size={13} className={discovering ? 'animate-spin' : ''} />
            重新扫描
          </Button>
          <Button variant="secondary" onClick={() => setScanOpen(false)}>
            完成
          </Button>
        </>
      }
    >
      {discovering && !discovered ? (
        <div className="space-y-2.5 py-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-14 kura-skeleton rounded-[var(--radius-md)]" />
          ))}
        </div>
      ) : discovered && discovered.length === 0 ? (
        <div className="py-10 text-center text-[13px] text-[var(--text-secondary)]">
          未在已知 Agent 目录中发现待导入的 Skill。
        </div>
      ) : (
        <div className="divide-y divide-[var(--divider)] border-y border-[var(--divider)]">
          {(discovered ?? []).map((g) => (
            <div key={g.name} className="py-3 flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    {g.name}
                  </span>
                  <span className="text-[11.5px] text-[var(--text-tertiary)] tabular">
                    ≈{g.tokens} tokens
                  </span>
                  {g.known && <StatusTag tone="success">已在仓库</StatusTag>}
                  {g.hasContentConflict && (
                    <StatusTag tone="danger">
                      <AlertTriangle size={11} className="mr-1" />
                      多处内容不一致
                    </StatusTag>
                  )}
                </div>
                {g.description && (
                  <p className="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                    {g.description}
                  </p>
                )}
                <div className="text-[11px] font-mono text-[var(--text-tertiary)] truncate mt-1">
                  {g.locations.map((l) => `${l.targetId} (${l.kind})`).join(' · ')}
                </div>
              </div>

              {!g.known && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={g.hasContentConflict}
                    title={
                      g.hasContentConflict
                        ? '多处同名目录内容不同，请先手动确认保留哪份'
                        : '复制到中央仓库并回链，原目录保留备份'
                    }
                    onClick={() => takeoverSkill(g.name)}
                  >
                    收纳并管理
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => indexOnlySkill(g.name)}>
                    仅索引
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
