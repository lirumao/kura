import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, RefreshCw } from 'lucide-react';
import { AgentGlyph, KuraLogo } from '../../components/AgentGlyph';
import { Button, StatusTag, formatExact } from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';
import type { DiscoveredGroup } from '../../types/kura';

export function OnboardingView({ store }: { store: KuraStore }) {
  const {
    agents,
    contextSources,
    runDiscover,
    takeoverSkill,
    indexOnlySkill,
    saveSettings,
    seedDemo,
    setActiveAgent,
  } = store;

  const [step, setStep] = useState<1 | 2>(1);
  const [scanning, setScanning] = useState(true);
  const [found, setFound] = useState<DiscoveredGroup[]>([]);
  const [handled, setHandled] = useState<Record<string, 'takeover' | 'index' | 'skip'>>({});

  useEffect(() => {
    let alive = true;
    setScanning(true);
    runDiscover(false)
      .then((list) => {
        if (alive) setFound(list);
      })
      .finally(() => {
        if (alive) setScanning(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const detectedAgents = agents.filter((a) => a.detected);
  const detectedMcps = contextSources.filter((c) => c.kind === 'mcp' && c.agent !== '配置损坏');
  const totalSkillTokens = found.reduce((acc, g) => acc + g.tokens, 0);
  const totalMcpTokens = detectedMcps
    .filter((m) => m.enabled)
    .reduce((acc, m) => acc + m.residentTokens, 0);

  const finishOnboarding = async () => {
    const primary = detectedAgents[0]?.name || 'Claude Code';
    setActiveAgent(primary);
    await saveSettings({ onboardingDone: true, lastAgent: primary });
  };

  return (
    <div className="h-full overflow-y-auto flex items-center justify-center px-6 py-10 bg-[var(--background)] kura-view-enter">
      <div className="w-full max-w-[680px] space-y-7">
        {/* Header */}
        <div className="flex items-center gap-3">
          <KuraLogo size={32} />
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--text-primary)] tracking-tight">
              Kura 上下文体检
            </h1>
            <p className="text-[12.5px] text-[var(--text-secondary)]">
              只读扫描本机已安装的 AI Agent 与上下文资源，未经确认不会改动任何文件。
            </p>
          </div>
        </div>

        {/* Step Indicator */}
        <div className="flex items-center gap-4 text-[12px] border-b border-[var(--divider)] pb-3">
          <span
            className={
              step === 1
                ? 'font-medium text-[var(--accent)]'
                : 'text-[var(--text-secondary)]'
            }
          >
            1. 自动发现本机资源
          </span>
          <span className="text-[var(--border)]">/</span>
          <span
            className={
              step === 2
                ? 'font-medium text-[var(--accent)]'
                : 'text-[var(--text-tertiary)]'
            }
          >
            2. 安全收纳到仓库
          </span>
          <span className="text-[var(--border)]">/</span>
          <span className="text-[var(--text-tertiary)]">3. 进入工作台</span>
        </div>

        {step === 1 && (
          <div className="space-y-6">
            {scanning ? (
              <div className="space-y-3 py-4">
                <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                  <RefreshCw size={14} className="animate-spin text-[var(--accent)]" />
                  <span>正在只读扫描 12 类 Agent 配置与 Skills 目录…</span>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="h-16 kura-skeleton" />
                  <div className="h-16 kura-skeleton" />
                  <div className="h-16 kura-skeleton" />
                </div>
              </div>
            ) : (
              <>
                {/* Honest real scan summary */}
                <div className="grid grid-cols-3 gap-4 border-y border-[var(--divider)] py-4">
                  <div>
                    <div className="text-[28px] font-normal tabular text-[var(--text-primary)] leading-tight">
                      {detectedAgents.length}
                    </div>
                    <div className="text-[12px] text-[var(--text-secondary)] mt-1">
                      检测到已安装 Agent
                    </div>
                  </div>
                  <div className="border-l border-[var(--divider)] pl-4">
                    <div className="text-[28px] font-normal tabular text-[var(--text-primary)] leading-tight">
                      {found.length}
                    </div>
                    <div className="text-[12px] text-[var(--text-secondary)] mt-1">
                      发现 Skills · ≈{formatExact(totalSkillTokens)} tokens
                    </div>
                  </div>
                  <div className="border-l border-[var(--divider)] pl-4">
                    <div className="text-[28px] font-normal tabular text-[var(--text-primary)] leading-tight">
                      {detectedMcps.length}
                    </div>
                    <div className="text-[12px] text-[var(--text-secondary)] mt-1">
                      发现 MCP · ≈{formatExact(totalMcpTokens)} tokens
                    </div>
                  </div>
                </div>

                {/* Detected Agents list */}
                <div className="space-y-2">
                  <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                    已检测到的 Agent
                  </div>
                  {detectedAgents.length === 0 ? (
                    <p className="text-[12.5px] text-[var(--text-tertiary)]">
                      暂未检测到本地 Agent 配置目录，仍可先体验工作台或载入示例 Skill。
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {detectedAgents.map((a) => (
                        <span
                          key={a.name}
                          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[12.5px] text-[var(--text-primary)]"
                        >
                          <AgentGlyph agent={a.name} size={13} />
                          {a.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2">
                  <div className="flex items-center gap-2">
                    <Button variant="ghost" onClick={finishOnboarding}>
                      暂时跳过，直接进入工作台
                    </Button>
                    {found.length === 0 && (
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          await seedDemo();
                          await finishOnboarding();
                        }}
                      >
                        载入示例并进入
                      </Button>
                    )}
                  </div>
                  {found.length > 0 && (
                    <Button variant="primary" onClick={() => setStep(2)}>
                      下一步：选择导入方式
                      <ArrowRight size={13} />
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <div className="rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] px-4 py-3 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              <strong className="text-[var(--text-primary)]">收纳到 Kura 后，资源本体集中保存，原有 Agent 通过链接或追踪拷贝继续访问。</strong>
              <br />
              接管前会校验 SHA-256 哈希并保留原目录备份，不会擅自停用你正在使用的任何资源。
            </div>

            <div className="max-h-[300px] overflow-y-auto divide-y divide-[var(--divider)] border-y border-[var(--divider)]">
              {found.map((g) => {
                const action = handled[g.name];
                return (
                  <div key={g.name} className="py-3 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                          {g.name}
                        </span>
                        <span className="text-[11.5px] text-[var(--text-tertiary)] tabular">
                          ≈{g.tokens} tokens
                        </span>
                        {g.hasContentConflict && (
                          <StatusTag tone="danger">多处内容不一致</StatusTag>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-tertiary)] truncate mt-0.5">
                        {g.locations.map((l) => l.path).join(' · ')}
                      </div>
                    </div>

                    {action ? (
                      <StatusTag tone="success">
                        <Check size={11} className="mr-1" />
                        {action === 'takeover'
                          ? '已收纳'
                          : action === 'index'
                            ? '仅索引'
                            : '已跳过'}
                      </StatusTag>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={g.hasContentConflict}
                          onClick={async () => {
                            await takeoverSkill(g.name);
                            setHandled((p) => ({ ...p, [g.name]: 'takeover' }));
                          }}
                        >
                          收纳并管理
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await indexOnlySkill(g.name);
                            setHandled((p) => ({ ...p, [g.name]: 'index' }));
                          }}
                        >
                          仅索引查看
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setHandled((p) => ({ ...p, [g.name]: 'skip' }))
                          }
                        >
                          跳过
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-1">
              <Button variant="ghost" onClick={() => setStep(1)}>
                返回体检结果
              </Button>
              <Button variant="primary" onClick={finishOnboarding}>
                进入工作台
                <ArrowRight size={13} />
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
