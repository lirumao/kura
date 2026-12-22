import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Moon, Search, Sun } from 'lucide-react';
import { KuraLogo } from '../components/AgentGlyph';
import { CommandPalette } from '../components/CommandPalette';
import { InspectorPanel } from '../components/InspectorPanel';
import { ScanImportModal } from '../components/ScanImportModal';
import { Button } from '../design-system/primitives';
import { HistoryPage } from '../features/history/HistoryPage';
import { OnboardingView } from '../features/onboarding/OnboardingView';
import { ProfilesPage } from '../features/profiles/ProfilesPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { VaultPage } from '../features/vault/VaultPage';
import { WorkspacePage } from '../features/workspace/WorkspacePage';
import { useKuraStore } from '../stores/useKuraStore';
import { Sidebar } from './Sidebar';

export function App() {
  const store = useKuraStore();
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Global Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (store.loading && !store.snap) {
    return (
      <div className="h-screen flex items-center justify-center bg-[var(--background)]">
        <div className="flex flex-col items-center gap-3">
          <KuraLogo size={40} />
          <p className="text-[13px] text-[var(--text-secondary)]">正在对账本地上下文目录…</p>
        </div>
      </div>
    );
  }

  if (!store.snap) {
    return (
      <div className="h-screen flex items-center justify-center bg-[var(--background)] px-6">
        <div className="max-w-md text-center space-y-3">
          <div className="flex justify-center">
            <KuraLogo size={40} />
          </div>
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">
            无法读取本地状态
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)]">
            {store.loadError || '请检查后端运行状态后重试。'}
          </p>
          <Button variant="primary" onClick={() => store.refresh().catch(() => {})}>
            重试
          </Button>
        </div>
      </div>
    );
  }

  const showOnboarding =
    store.skills.length === 0 && !store.snap.state.settings.onboardingDone;

  const currentTheme = store.snap.state.settings.theme;
  const isDarkUi =
    currentTheme === 'dark' ||
    (currentTheme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const cycleTheme = () => {
    store.saveSettings({ theme: isDarkUi ? 'light' : 'dark' });
  };

  return (
    <div className="h-screen flex flex-col bg-[var(--background)] text-[var(--text-primary)] overflow-hidden">
      {/* 43px Calm Top App Bar (native OS window frame handles min/max/close & Windows Snap) */}
      <header className="h-[43px] shrink-0 px-3.5 bg-[var(--titlebar)] border-b border-[var(--border)] flex items-center gap-3">
        <div className="flex items-center gap-2">
          <KuraLogo size={20} />
          <span className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
            Kura
          </span>
        </div>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="ml-auto h-7 w-[240px] max-w-[40vw] px-2.5 rounded-[var(--radius-md)] bg-[var(--background)] border border-[var(--border)] text-[12px] text-[var(--text-tertiary)] hover:border-[var(--text-tertiary)] flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Search size={12} />
          <span className="truncate">命令面板或搜索…</span>
          <kbd className="ml-auto text-[10.5px] font-mono text-[var(--text-tertiary)]">
            Ctrl+K
          </kbd>
        </button>

        <Button
          variant="ghost"
          size="icon"
          title={isDarkUi ? '切换浅色外观' : '切换深色外观'}
          aria-label="切换主题"
          onClick={cycleTheme}
        >
          {isDarkUi ? <Sun size={14} /> : <Moon size={14} />}
        </Button>
      </header>

      {/* Corrupt state or recovery alert banner — NEVER silently hidden */}
      {store.snap.corruptWarning && (
        <div className="px-4 py-2 bg-[color-mix(in_srgb,var(--danger)_12%,var(--background))] border-b border-[var(--border)] text-[12px] text-[var(--danger)] flex items-center gap-2 shrink-0">
          <AlertTriangle size={14} className="shrink-0" />
          <span>{store.snap.corruptWarning}</span>
        </div>
      )}

      {/* Main Content Body */}
      {showOnboarding ? (
        <div className="flex-1 min-h-0">
          <OnboardingView store={store} />
        </div>
      ) : (
        <div className="flex-1 flex min-h-0">
          <Sidebar store={store} />

          <main className="flex-1 min-w-0 h-full overflow-hidden">
            {store.space === 'workspace' && <WorkspacePage store={store} />}
            {store.space === 'vault' && <VaultPage store={store} />}
            {store.space === 'profiles' && <ProfilesPage store={store} />}
            {store.space === 'history' && <HistoryPage store={store} />}
            {store.space === 'settings' && <SettingsPage store={store} />}
          </main>

          {/* Split-pane Inspector (never floating over main list!) */}
          {(store.space === 'workspace' || store.space === 'vault') && (
            <InspectorPanel store={store} />
          )}
        </div>
      )}

      {/* Modals & Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        store={store}
      />
      <ScanImportModal store={store} />

      {/* Restrained Toast Notice (no heavy glassmorphism) */}
      {store.toast && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 max-w-[460px] px-3.5 py-2.5 rounded-[var(--radius-lg)] bg-[var(--background)] border border-[var(--border)] shadow-[0_6px_20px_rgba(0,0,0,0.12)] flex items-center gap-2.5 text-[12.5px] kura-view-enter"
        >
          {store.toast.tone === 'error' ? (
            <AlertTriangle size={14} className="text-[var(--danger)] shrink-0" />
          ) : (
            <Check size={14} className="text-[var(--success)] shrink-0" />
          )}
          <span className="text-[var(--text-primary)] truncate">{store.toast.msg}</span>
          {store.toast.logId && store.toast.tone !== 'error' && (
            <button
              type="button"
              onClick={() => {
                const id = store.toast!.logId!;
                store.setToast(null);
                store.undoOperation(id);
              }}
              className="text-[var(--accent)] hover:underline shrink-0 cursor-pointer"
            >
              撤销
            </button>
          )}
          <button
            type="button"
            onClick={() => store.setToast(null)}
            className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
