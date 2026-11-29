import { useState } from 'react';

const UPDATE_COMMAND = 'npm install -g resprout@latest';
const DISMISSED_KEY = 'resprout.update-dismissed.v1';

interface LaunchUpdate {
  current: string;
  latest: string;
}

function readLaunchUpdate(): LaunchUpdate | null {
  const latest = document.querySelector<HTMLMetaElement>('meta[name="resprout-update-version"]')?.content ?? '';
  const current = document.querySelector<HTMLMetaElement>('meta[name="resprout-current-version"]')?.content ?? '';
  if (!latest || !current) return null;
  try {
    if (localStorage.getItem(DISMISSED_KEY) === latest) return null;
  } catch {}
  return { current, latest };
}

export default function UpdateNotice() {
  const [update, setUpdate] = useState<LaunchUpdate | null>(readLaunchUpdate);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!update) return null;

  function dismiss(): void {
    try { localStorage.setItem(DISMISSED_KEY, update!.latest); } catch {}
    setUpdate(null);
  }

  async function copyCommand(): Promise<void> {
    try {
      await navigator.clipboard.writeText(UPDATE_COMMAND);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <aside className="update-notice" aria-label="版本更新" aria-live="polite">
      <div className="update-notice-copy">
        <strong>发现新版本 v{update.latest}</strong>
        <span>当前 v{update.current}，可运行以下命令更新：</span>
        <code>{UPDATE_COMMAND}</code>
        {copyFailed && <span className="update-notice-error">复制失败，请手动选择命令复制。</span>}
      </div>
      <div className="update-notice-actions">
        <button type="button" onClick={() => void copyCommand()}>{copied ? '已复制' : '复制更新命令'}</button>
        <button type="button" className="update-notice-dismiss" onClick={dismiss}>关闭</button>
      </div>
    </aside>
  );
}
