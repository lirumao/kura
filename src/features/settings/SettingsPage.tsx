import React, { useState } from 'react';
import { FolderOpen, Plus, Trash2 } from 'lucide-react';
import { Button, StatusTag, formatTokens } from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';
import type { ThemeMode } from '../../types/kura';

export function SettingsPage({ store }: { store: KuraStore }) {
  const { snap, targets, saveSettings, api, showToast } = store;
  const settings = snap?.state.settings;
  const [customWin, setCustomWin] = useState(String(settings?.windowPreset ?? 200_000));

  if (!settings) return null;

  const addCustomTarget = async () => {
    const dir = await api.pickFolder().catch(() => null);
    if (!dir) return;
    const label = dir.split(/[\\/]/).filter(Boolean).pop() || '自定义目录';
    const nextCustom = [
      ...settings.customTargets,
      {
        id: `custom-${Date.now()}`,
        label,
        path: dir,
        agents: ['自定义'],
        kind: 'custom',
      },
    ];
    await saveSettings({ customTargets: nextCustom });
    showToast(`已添加目标目录：${label}`, { tone: 'ok' });
  };

  const removeCustomTarget = async (id: string) => {
    await saveSettings({
      customTargets: settings.customTargets.filter((t) => t.id !== id),
    });
    showToast('已移除自定义目标目录', { tone: 'ok' });
  };

  return (
    <div className="h-full flex flex-col min-h-0 kura-view-enter">
      <div className="h-[61px] px-6 border-b border-[var(--divider)] flex items-center shrink-0">
        <span className="text-[13px] text-[var(--text-secondary)]">
          仓库位置、目标目录、外观与上下文窗口预算设置。
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-6 min-h-0">
        <div className="max-w-[780px] space-y-7">
        {/* Vault Location */}
        <section className="space-y-2.5">
          <h3 className="text-[13.5px] font-medium text-[var(--text-primary)]">中央仓库位置</h3>
          <p className="text-[12px] text-[var(--text-secondary)]">
            所有被接管的 Skill 本体保存在此目录中，不暴露在任何 Agent 的自动扫描路径内。
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={settings.vaultPath}
              className="flex-1 h-8 px-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] font-mono text-[12px] text-[var(--text-secondary)]"
            />
            <Button
              variant="secondary"
              onClick={() =>
                api
                  .openFolder(settings.vaultPath)
                  .catch((e) => showToast(String(e), { tone: 'error' }))
              }
            >
              <FolderOpen size={13} />
              打开文件夹
            </Button>
          </div>
        </section>

        <div className="h-px bg-[var(--divider)]" />

        {/* Appearance */}
        <section className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-[13.5px] font-medium text-[var(--text-primary)]">外观主题</h3>
            <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
              深色模式采用低疲劳石墨灰色阶，默认支持跟随系统切换。
            </p>
          </div>
          <div className="inline-flex p-0.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] shrink-0">
            {(
              [
                ['light', '浅色'],
                ['dark', '深色'],
                ['system', '跟随系统'],
              ] as [ThemeMode, string][]
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                onClick={() => saveSettings({ theme: m })}
                className={`h-7 px-3 rounded-[4px] text-[12px] cursor-pointer ${
                  settings.theme === m
                    ? 'bg-[var(--background)] text-[var(--text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </section>

        <div className="h-px bg-[var(--divider)]" />

        {/* Model Window Budget */}
        <section className="space-y-2.5">
          <h3 className="text-[13.5px] font-medium text-[var(--text-primary)]">
            默认上下文窗口预算
          </h3>
          <p className="text-[12px] text-[var(--text-secondary)]">
            用于工作台比例条与 Claude Code Skill 列表预算占比计算（当前：{formatTokens(settings.windowPreset)} tokens）。
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            {[128_000, 200_000, 1_000_000].map((val) => (
              <Button
                key={val}
                size="sm"
                variant={settings.windowPreset === val ? 'primary' : 'secondary'}
                onClick={() => {
                  setCustomWin(String(val));
                  saveSettings({ windowPreset: val });
                }}
              >
                {formatTokens(val)}
              </Button>
            ))}
            <div className="flex items-center gap-1.5 ml-2">
              <input
                value={customWin}
                onChange={(e) => setCustomWin(e.target.value)}
                className="w-28 h-7 px-2 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[12px] tabular text-[var(--text-primary)]"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const n = Number(customWin.replace(/[,\s]/g, ''));
                  if (!Number.isFinite(n) || n < 8_000 || n > 10_000_000) {
                    showToast('请输入 8,000 ~ 10,000,000 之间的数值', { tone: 'error' });
                    return;
                  }
                  saveSettings({ windowPreset: Math.round(n) });
                  showToast('已更新窗口预算', { tone: 'ok' });
                }}
              >
                应用自定义
              </Button>
            </div>
          </div>
        </section>

        <div className="h-px bg-[var(--divider)]" />

        {/* Target directories */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[13.5px] font-medium text-[var(--text-primary)]">
                Agent 目标目录
              </h3>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                只读残留目录仅用于防假停用检测，不会自动写入。
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={addCustomTarget}>
              <Plus size={12} />
              添加自定义目录
            </Button>
          </div>

          <div className="divide-y divide-[var(--divider)] border-y border-[var(--divider)]">
            {targets.map((t) => (
              <div key={t.id} className="py-2.5 flex items-center gap-3 text-[12.5px]">
                <span className="w-36 font-medium text-[var(--text-primary)] shrink-0 truncate">
                  {t.label}
                </span>
                <span className="flex-1 font-mono text-[11.5px] text-[var(--text-tertiary)] truncate selectable">
                  {t.path}
                </span>
                {t.kind === 'shared' && <StatusTag tone="accent">共享</StatusTag>}
                {t.linkPolicy === 'copy' && <StatusTag tone="neutral">追踪拷贝</StatusTag>}
                {t.readonly && <StatusTag tone="neutral">只读残留</StatusTag>}
                {t.kind === 'custom' && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="删除自定义目录"
                    onClick={() => removeCustomTarget(t.id)}
                  >
                    <Trash2 size={13} />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Data & Migration Status */}
        <section className="rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] p-4 text-[12px] text-[var(--text-secondary)] space-y-1">
          <div className="font-medium text-[var(--text-primary)]">数据安全与版本信息</div>
          <div>Kura 2.0.0 · Tauri 2 + Rust 原生后端 · Schema v{snap?.state.schemaVersion ?? 2}</div>
          {snap?.migratedFrom && (
            <div className="text-[var(--success)]">
              已无损迁移旧版数据来源：{snap.migratedFrom}（原始文件已保留备份）
            </div>
          )}
          {snap?.recoveredFromBackup && (
            <div className="text-[var(--warning)]">
              本次启动已从 state.json.bak 自动恢复状态。
            </div>
          )}
        </section>
        </div>
      </div>
    </div>
  );
}
