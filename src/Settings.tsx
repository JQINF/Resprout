import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { kimiCodeCredentialIssue } from '../sidecar/provider-compatibility.ts';
import { discoverProviderModels, getProviderModelCatalog } from './api.ts';
import Select from './Select.tsx';
import type { ProviderModelCatalog, ProviderModelDiscovery } from './api.ts';
import { formatModelContext, modelReasoningLabels } from './model-config.ts';
import type { ModelReasoning, ModelReasoningLevel } from './model-config.ts';
import type { ModelInput, ModelSelection } from './session.ts';
import { useStore } from './store.ts';
import type { ProviderInfo, ProviderKind } from './store.ts';

interface ProviderPreset {
  id: string;
  label: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  modelIds: string[];
}

interface ProviderFormState {
  id?: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
}

interface ProviderFormProps {
  provider?: ProviderInfo;
  onBack: () => void;
}

interface ProviderSettingsProps {
  onClose: () => void;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

const deepseekPreset: ProviderPreset = {
  id: 'deepseek',
  label: 'DeepSeek',
  name: 'DeepSeek',
  kind: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  modelIds: ['deepseek-flash', 'deepseek-v4-pro'],
};

const presets: ProviderPreset[] = [
  deepseekPreset,
  {
    id: 'openai',
    label: 'OpenAI',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    modelIds: [],
  },
  {
    id: 'kimi-code',
    label: 'Kimi Code',
    name: 'Kimi Code',
    kind: 'openai',
    baseUrl: 'https://api.kimi.com/coding/v1',
    modelIds: ['kimi-for-coding'],
  },
  {
    id: 'moonshot',
    label: 'Moonshot 开放平台',
    name: 'Moonshot 开放平台',
    kind: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    modelIds: [],
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    name: '智谱 GLM',
    kind: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelIds: [],
  },
  {
    id: 'qwen',
    label: '通义千问',
    name: '通义千问',
    kind: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelIds: [],
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    name: 'MiniMax',
    kind: 'openai',
    baseUrl: 'https://api.minimax.io/v1',
    modelIds: [],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelIds: [],
  },
  {
    id: 'xai',
    label: 'xAI',
    name: 'xAI',
    kind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    modelIds: [],
  },
  {
    id: 'groq',
    label: 'Groq',
    name: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelIds: [],
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    name: '自定义供应商',
    kind: 'openai',
    baseUrl: '',
    modelIds: [],
  },
];

function modelIdsFromText(value: string): string[] {
  return [...new Set(String(value).split(/[,\n]/).map(id => id.trim()).filter(Boolean))];
}

function definedModelContexts(value: Partial<Record<string, number>> | undefined): Record<string, number> {
  const entries: Array<[string, number]> = [];
  for (const [id, context] of Object.entries(value ?? {})) {
    if (context !== undefined) entries.push([id, context]);
  }
  return Object.fromEntries(entries);
}

function definedModelInputs(value: Partial<Record<string, ModelInput[]>> | undefined): Record<string, ModelInput[]> {
  const entries: Array<[string, ModelInput[]]> = [];
  for (const [id, inputs] of Object.entries(value ?? {})) {
    if (inputs) entries.push([id, inputs]);
  }
  return Object.fromEntries(entries);
}

function ProviderForm({ provider, onBack }: ProviderFormProps) {
  const initialModelIds = provider?.modelIds ?? deepseekPreset.modelIds;
  const saveProvider = useStore(state => state.saveProvider);
  const deleteProvider = useStore(state => state.deleteProvider);
  const [form, setForm] = useState<ProviderFormState>(() => provider ? {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    baseUrl: provider.baseUrl,
    apiKey: '',
  } : {
    name: deepseekPreset.name,
    kind: deepseekPreset.kind,
    baseUrl: deepseekPreset.baseUrl,
    apiKey: '',
  });
  const [modelIds, setModelIds] = useState<string[]>(initialModelIds);
  const [listedModelIds, setListedModelIds] = useState<string[]>(initialModelIds);
  const [manualModelId, setManualModelId] = useState('');
  const [modelContexts, setModelContexts] = useState<Record<string, number>>(() => ({ ...(provider?.modelContexts ?? {}) }));
  const [modelInputs, setModelInputs] = useState<Record<string, ModelInput[]>>(() => ({ ...(provider?.modelInputs ?? {}) }));
  const [modelReasoning, setModelReasoning] = useState<ModelReasoning>(() => ({ ...(provider?.modelReasoning ?? {}) }));
  const [modelCatalog, setModelCatalog] = useState<ProviderModelCatalog>(provider?.modelMetadata ?? {});
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const shownModelIds = [...new Set([...listedModelIds, ...availableModels])];
  const [discovering, setDiscovering] = useState(false);
  const [discoveryNotice, setDiscoveryNotice] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const keyInputRef = useRef<HTMLInputElement>(null);
  const hasStoredKey = Boolean(provider?.hasApiKey && !form.apiKey);
  const kimiCredentialIssue = kimiCodeCredentialIssue(form);
  const kimiCodePreset = presets.find(preset => preset.id === 'kimi-code');

  useEffect(() => {
    let current = true;
    const fallback = form.kind === provider?.kind ? provider.modelMetadata ?? {} : {};
    setModelCatalog(fallback);
    getProviderModelCatalog(form.kind).then(catalog => {
      if (current) setModelCatalog(catalog);
    }).catch(() => {
      if (current) setModelCatalog(fallback);
    });
    return () => { current = false; };
  }, [form.kind, provider]);

  function update(field: 'name' | 'baseUrl' | 'apiKey', value: string) {
    setForm(current => {
      if (field === 'name') return { ...current, name: value };
      if (field === 'baseUrl') return { ...current, baseUrl: value };
      return { ...current, apiKey: value };
    });
    if (field === 'baseUrl' || field === 'apiKey') {
      setAvailableModels([]);
      setListedModelIds(modelIds);
      if (field === 'baseUrl') setModelContexts({});
      if (field === 'baseUrl') setModelInputs({});
      setDiscoveryNotice('');
    }
  }

  function choosePreset(preset: ProviderPreset) {
    setForm(current => ({
      ...current,
      name: preset.name,
      kind: preset.kind,
      baseUrl: preset.baseUrl,
      apiKey: current.apiKey,
    }));
    setModelIds(preset.modelIds);
    setListedModelIds(preset.modelIds);
    setManualModelId('');
    setModelContexts({});
    setModelInputs({});
    setModelReasoning({});
    setAvailableModels([]);
    setDiscoveryNotice('');
    setError('');
  }

  function toggleModel(id: string) {
    setListedModelIds(current => current.includes(id) ? current : [...current, id]);
    setModelIds(current => current.includes(id) ? current.filter(modelId => modelId !== id) : [...current, id]);
    setError('');
  }

  function addModel() {
    const added = modelIdsFromText(manualModelId);
    if (!added.length) return;
    setListedModelIds(current => [...new Set([...current, ...added])]);
    setModelIds(current => [...new Set([...current, ...added])]);
    setManualModelId('');
    setError('');
  }

  function changeModelReasoning(id: string, value: string) {
    setModelReasoning(current => {
      const next = { ...current };
      if (value === 'off') delete next[id];
      else next[id] = value as ModelReasoningLevel;
      return next;
    });
  }

  async function discover() {
    setDiscovering(true);
    setError('');
    setDiscoveryNotice('');
    try {
      const result: ProviderModelDiscovery = await discoverProviderModels({
        providerId: form.id,
        kind: form.kind,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
      });
      const contexts = definedModelContexts(result.contexts);
      const inputs = definedModelInputs(result.inputs);
      setAvailableModels(result.models);
      setModelContexts(contexts);
      setModelInputs(inputs);
      if (!result.models.length) {
        setDiscoveryNotice(`API 已响应，但没有返回当前支持的对话模型。${result.notice ? ` ${result.notice}。` : ' 可继续手动输入模型 ID。'}`);
        return;
      }
      setModelIds(current => current.length ? current : result.models.slice(0, 1));
      const contextCount = Object.keys(contexts).length;
      setDiscoveryNotice(`已获取 ${result.models.length} 个可用模型，请选择需要使用的模型。${contextCount ? ` 已读取 ${contextCount} 个模型的上下文窗口。` : ''}${result.notice ? ` ${result.notice}。` : ''}`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDiscovering(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modelIds.length) {
      setError('请至少启用或添加一个模型 ID');
      return;
    }
    setSaving(true);
    setError('');
    const enabled = new Set(modelIds);
    try {
      await saveProvider({
        id: form.id,
        name: form.name,
        kind: form.kind,
        baseUrl: form.baseUrl,
        modelIds,
        modelContexts: Object.fromEntries(Object.entries(modelContexts).filter(([id]) => enabled.has(id))),
        modelInputs: Object.fromEntries(Object.entries(modelInputs).filter(([id]) => enabled.has(id))),
        modelReasoning: Object.fromEntries(Object.entries(modelReasoning).filter(([id]) => enabled.has(id))),
        apiKey: form.apiKey,
        activate: true,
      });
      onBack();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!provider) return;
    if (!window.confirm(`确定删除供应商“${provider.name}”？`)) return;
    try {
      await deleteProvider(provider.id);
      onBack();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <form className="provider-form" onSubmit={submit} autoComplete="off">
      <div className="settings-titlebar">
        <button type="button" className="icon-button" aria-label="返回供应商列表" onClick={onBack}>←</button>
        <h2>{provider ? '编辑供应商' : '添加供应商'}</h2>
      </div>
      <div className="preset-list">
        {presets.map(preset => (
          <button
            type="button"
            key={preset.id}
            className={form.name === preset.name && form.kind === preset.kind ? 'preset active' : 'preset'}
            onClick={() => choosePreset(preset)}
          >{preset.label}</button>
        ))}
      </div>
      <label>名称<input required value={form.name} onChange={event => update('name', event.target.value)} /></label>
      <label>API 协议<input value="OpenAI Completions" readOnly /></label>
      <label>
        API Key
        <span className="key-input">
          <input
            ref={keyInputRef}
            name="provider-api-key"
            type={showKey ? 'text' : 'password'}
            required={!provider}
            placeholder={hasStoredKey ? '••••••••••••••••••••' : provider ? '留空则保留现有 Key' : 'sk-...'}
            value={form.apiKey}
            onChange={event => update('apiKey', event.target.value)}
            autoComplete="new-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
          />
          <button
            type="button"
            className="icon-button"
            aria-label={hasStoredKey ? '更换 API Key' : showKey ? '隐藏 API Key' : '显示 API Key'}
            onClick={() => hasStoredKey ? keyInputRef.current?.focus() : setShowKey(value => !value)}
          >{hasStoredKey ? '更换' : showKey ? '隐藏' : '显示'}</button>
        </span>
        {provider?.hasApiKey && <small className="key-status">已保存 Key，原值不会回传页面；留空保存会继续使用。</small>}
      </label>
      <label>Base URL<input required type="url" value={form.baseUrl} onChange={event => update('baseUrl', event.target.value)} placeholder="https://api.example.com/v1" /></label>
      {kimiCredentialIssue && kimiCodePreset && (
        <div className="provider-compatibility-warning" role="alert">
          <span>{kimiCredentialIssue.message}</span>
          <button type="button" onClick={() => choosePreset({ ...kimiCodePreset, baseUrl: kimiCredentialIssue.baseUrl })}>改用 Kimi Code 配置</button>
        </div>
      )}
      <div className="model-discovery">
        <div className="model-discovery-heading">
          <div><strong>可用模型</strong><small>检查 API 后，选择要使用的模型</small></div>
          <button
            type="button"
            className="discover-models-button"
            disabled={discovering || !form.baseUrl.trim() || (!provider && !form.apiKey.trim())}
            onClick={discover}
          >{discovering ? '正在检查…' : '检查并获取模型'}</button>
        </div>
        {discoveryNotice && <p className="field-help" role="status">{discoveryNotice}</p>}
      </div>
      <div className="model-id-field">
        <div className="field-label-row">
          <span className="model-list-title">模型 ID</span>
          <small>已启用 {modelIds.length} / {shownModelIds.length}</small>
        </div>
        <div className="model-selection-toolbar">
          <span>只保存已启用的模型</span>
          <div>
            <button type="button" disabled={!shownModelIds.length} onClick={() => { setModelIds(shownModelIds); setError(''); }}>全部启用</button>
            <button type="button" disabled={!modelIds.length} onClick={() => setModelIds([])}>全部停用</button>
          </div>
        </div>
        {shownModelIds.length > 0 && <div className="model-options-header" aria-hidden="true"><span>模型名称 / ID</span><span>思考强度</span><span>上下文长度</span><span>启用</span></div>}
        <div className="model-options" role="group" aria-label="模型 ID 列表">
          {shownModelIds.map(id => {
            const enabled = modelIds.includes(id);
            const info = modelCatalog[id];
            const contextWindow = modelContexts[id] ?? info?.contextWindow;
            const thinkingLevels = info?.thinkingLevels;
            const configuredLevel = modelReasoning[id];
            const selectedLevel = configuredLevel && thinkingLevels?.includes(configuredLevel) ? configuredLevel : 'off';
            return (
              <div className={enabled ? 'model-option selected' : 'model-option'} data-model-id={id} key={id}>
                <div className="model-option-name">
                  <strong>{info?.name ?? id}</strong>
                  {info?.name && <small>{id}</small>}
                </div>
                <div className="model-option-thinking">
                  <span className="model-property-label">思考强度</span>
                  {thinkingLevels?.length ? (
                    <select
                      className="model-reasoning-select"
                      aria-label={`${id} 思考强度`}
                      name={`model-reasoning-${id}`}
                      value={selectedLevel}
                      onChange={event => changeModelReasoning(id, event.target.value)}
                    >
                      <option value="off">关闭</option>
                      {thinkingLevels.map(level => <option value={level} key={level}>{modelReasoningLabels[level]}</option>)}
                    </select>
                  ) : <span className="model-unavailable">未知</span>}
                </div>
                <div className="model-option-context" title={contextWindow === undefined ? '供应商未提供上下文长度' : `${contextWindow} tokens`}>
                  <span className="model-property-label">上下文长度</span>
                  <span>{formatModelContext(contextWindow)}</span>
                </div>
                <label className="model-toggle">
                  <input
                    type="checkbox"
                    role="switch"
                    name={`model-enabled-${id}`}
                    checked={enabled}
                    aria-label={`启用 ${id}`}
                    onChange={() => toggleModel(id)}
                  />
                  <span className="model-switch-track" aria-hidden="true"><span /></span>
                </label>
              </div>
            );
          })}
          {!shownModelIds.length && <div className="model-list-empty">尚未添加模型，请从 API 获取或在下方手动添加。</div>}
        </div>
        <div className="manual-model-field">
          <label htmlFor="manual-model-id">手动添加模型 ID</label>
          <div className="manual-model-input">
            <input
              id="manual-model-id"
              name="manual-model-id"
              type="text"
              value={manualModelId}
              onChange={event => setManualModelId(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                addModel();
              }}
              placeholder="例如 deepseek-flash，多个用逗号分隔"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              data-1p-ignore
              data-lpignore="true"
            />
            <button type="button" disabled={!manualModelId.trim()} onClick={addModel}>添加</button>
          </div>
        </div>
      </div>
      <p className="field-help">保存后会自动切换到该供应商的第一个启用模型。思考强度仅提供当前已支持的档位，默认关闭。</p>
      {error && <div className="settings-error" role="alert">{error}</div>}
      <div className="settings-actions">
        {provider && !provider.environment && <button type="button" className="danger-button" onClick={remove}>删除</button>}
        <span />
        <button type="button" onClick={onBack}>取消</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? '保存中…' : '保存并使用'}</button>
      </div>
    </form>
  );
}

export default function ProviderSettings({ onClose }: ProviderSettingsProps) {
  const providers: ProviderInfo[] = useStore(state => state.providers);
  const active: ModelSelection | null = useStore(state => state.activeProvider);
  const loadProviders = useStore(state => state.loadProviders);
  const activateProvider = useStore(state => state.activateProvider);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const onCloseRef = useRef(onClose);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
  }, []);

  const requestClose = useCallback(() => {
    if (closeTimer.current !== null) return;
    setClosing(true);
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150;
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      onCloseRef.current();
    }, duration);
  }, []);

  useEffect(() => {
    loadProviders().catch(cause => setError(errorMessage(cause)));
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [loadProviders, requestClose]);

  async function changeActive(value: string) {
    const separator = value.indexOf('::');
    if (separator < 0) return;
    try {
      await activateProvider({ providerId: value.slice(0, separator), modelId: value.slice(separator + 2) });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  const editingProvider = providers.find(provider => provider.id === editing);
  return (
    <div className={`settings-overlay${closing ? ' is-closing' : ''}`} onMouseDown={event => {
      if (event.target === event.currentTarget) requestClose();
    }}>
      <section className="settings-panel surface" role="dialog" aria-modal="true" aria-label="模型供应商设置">
        <div className="settings-panel-content">
          <div key={editing ?? 'list'} className="settings-view">
          {editing === 'new' || editingProvider ? (
            <ProviderForm provider={editingProvider} onBack={() => setEditing(null)} />
          ) : (
            <>
              <div className="settings-titlebar">
                <h2>模型供应商</h2>
                <button className="icon-button" aria-label="关闭模型设置" onClick={requestClose}>×</button>
              </div>
              <label className="active-model-select">
                当前模型
                <Select
                  ariaLabel="当前模型"
                  placeholder="未配置"
                  value={active ? `${active.providerId}::${active.modelId}` : ''}
                  onChange={value => void changeActive(value)}
                  disabled={!providers.length}
                  options={providers.flatMap(provider => provider.modelIds.map(modelId => ({
                    value: `${provider.id}::${modelId}`,
                    label: `${provider.name} / ${modelId}`,
                  })))}
                />
              </label>
              <div className="provider-list-heading">
                <span>已配置供应商</span>
                <button className="primary-button" onClick={() => setEditing('new')}>＋ 添加供应商</button>
              </div>
              <div className="provider-list">
                {providers.map(provider => (
                  <div className="provider-row" key={provider.id}>
                    <button className="provider-summary" disabled={provider.environment} onClick={() => setEditing(provider.id)}>
                      <span className="provider-logo">{provider.name.slice(0, 1).toUpperCase()}</span>
                      <span className="provider-info"><strong>{provider.name}</strong><small>{provider.baseUrl}</small></span>
                      <span className="protocol-badge">{provider.kind === 'deepseek' ? 'deepseek' : 'openai'}</span>
                      {active?.providerId === provider.id && <span className="using-badge">使用中</span>}
                      <span className="model-count">{provider.modelIds.length} 个模型</span>
                    </button>
                  </div>
                ))}
                {!providers.length && <div className="providers-empty">尚未配置供应商，请点击“添加供应商”。</div>}
              </div>
              <p className="settings-note">API Key 仅由本机 sidecar 保存，不会回传到页面或随 Session 导出。</p>
            </>
          )}
          </div>
          {error && <div className="settings-error">{error}</div>}
        </div>
      </section>
    </div>
  );
}
