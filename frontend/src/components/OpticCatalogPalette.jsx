import React, { useMemo, useState } from 'react';
import { useUiText } from '../LanguageContext';
import CustomSourceForm from './CustomSourceForm';
import CustomOpticForm from './CustomOpticForm';
import { opticFields } from './opticPrescription.js';
import {
  PALETTE_CATEGORIES,
  PALETTE_ITEMS,
  SYSTEM_TEMPLATES,
  deleteCustomGroup,
  filterPaletteItems,
  loadSavedGroups,
  saveCustomGroup,
} from './benchPresets';
import './OpticCatalogPalette.css';

function OpticIcon({ type }) {
  const common = { viewBox: '0 0 28 22', width: 24, height: 19, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  switch (type) {
    case 'source':
      return <svg {...common}><rect x="2" y="6" width="10" height="10" rx="2"/><path d="M12 11h14M22 7l4 4-4 4"/></svg>;
    case 'pump':
      return <svg {...common}><rect x="1.5" y="7" width="8" height="8" rx="1.5"/><path d="M9.5 11h16M16 4c1.6 3.5 1.6 10.5 0 14"/></svg>;
    case 'detector':
      return <svg {...common}><path d="M4 11h11M18 4v14M18 4h5v14h-5"/></svg>;
    case 'aperture':
      return <svg {...common}><path d="M14 2v5M14 15v5M10 7h8M10 15h8"/></svg>;
    case 'mirror_flat':
      return <svg {...common}><path d="M16 3v16M16 5l4-2M16 10l4-2M16 15l4-2M16 19l4-2"/></svg>;
    case 'mirror_concave':
      return <svg {...common}><path d="M18 3c-4 5-4 11 0 16M18 5l4-1M17 11h4M18 17l4 1"/></svg>;
    case 'mirror_convex':
      return <svg {...common}><path d="M12 3c4 5 4 11 0 16M12 5l-4-1M13 11H9M12 17l-4 1"/></svg>;
    case 'mirror_oc':
      return <svg {...common}><path d="M18 3c-3.5 5-3.5 11 0 16"/><path d="M6 11h19" strokeDasharray="3 2"/></svg>;
    case 'lens':
      return <svg {...common}><path d="M14 3v16M10 6l4-3 4 3M10 16l4 3 4-3"/></svg>;
    case 'thermal':
      return <svg {...common}><path d="M14 3v16M10 6l4-3 4 3M10 16l4 3 4-3"/><circle cx="14" cy="11" r="4" strokeDasharray="2 2"/></svg>;
    case 'cylinder':
      return <svg {...common}><path d="M11 3v16h5c2.8-4.5 2.8-11.5 0-16z"/></svg>;
    case 'thick_lens':
      return <svg {...common}><path d="M11 3c-2.5 5-2.5 11 0 16h6c2.5-5 2.5-11 0-16z"/></svg>;
    case 'grin':
      return <svg {...common}><rect x="5" y="5" width="18" height="12" rx="1.5"/><path d="M5 11h18" strokeDasharray="2 2"/></svg>;
    case 'crystal':
    case 'nonlinear':
      return <svg {...common}><rect x="5" y="4" width="18" height="14" rx="1.5"/><path d="M5 15L19 4M9 18L23 7" strokeOpacity=".55"/></svg>;
    case 'plate':
      return <svg {...common}><rect x="10" y="3" width="8" height="16" rx="1"/></svg>;
    case 'brewster':
      return <svg {...common}><path d="M13 3h5l-3 16h-5z"/></svg>;
    case 'gap':
      return <svg {...common}><path d="M4 11h20M7 8l-3 3 3 3M21 8l3 3-3 3"/></svg>;
    case 'qswitch':
    case 'saturable':
      return <svg {...common}><rect x="6" y="4" width="16" height="14" rx="2"/><path d="M14 7l-3 4h4l-2 4"/></svg>;
    case 'waveplate':
      return <svg {...common}><rect x="10" y="3" width="8" height="16" rx="1"/><path d="M4 11h20M14 7v8"/></svg>;
    case 'isolator':
      return <svg {...common}><rect x="5" y="4" width="18" height="14" rx="2"/><path d="M9 11h10M15 8l4 3-4 3"/></svg>;
    case 'combo':
      return <svg {...common}><rect x="2" y="5" width="7" height="12" rx="1.5"/><rect x="19" y="5" width="7" height="12" rx="1.5"/><path d="M9 11h10"/></svg>;
    case 'matrix':
      return <svg {...common}><path d="M7 4H4v14h3M21 4h3v14h-3M10 8h2M16 8h2M10 14h2M16 14h2"/></svg>;
    default:
      return <svg {...common}><rect x="5" y="4" width="18" height="14" rx="2"/><circle cx="14" cy="11" r="2.5"/></svg>;
  }
}

export default function OpticCatalogPalette({
  mode = 'bench', // 'bench' | 'chain'
  disabled = false,
  selectedId = '',
  currentElements = [],
  sourceTarget,
  allowPrimary = false,
  wavelengthNm,
  presets, models,
  pathLimit = false,
  onSelectItem,
  onApplyTemplate,
  onInsertCustomGroup,
  compact = false,
}) {
  const ui = useUiText();
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('optics'); // 'optics' | 'templates' | 'saved'
  const [groups, setSavedGroups] = useState(() => loadSavedGroups());
  const savedGroups = groups ?? [];
  const [writeFailed, setWriteFailed] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [sourceItem, setSourceItem] = useState(null);
  const [opticItem, setOpticItem] = useState(null);

  const items = useMemo(
    () => filterPaletteItems(PALETTE_ITEMS, { category, query, mode }),
    [category, query, mode]
  );

  function handleSaveCurrent() {
    if (!groupName.trim() || !currentElements.length) return;
    try {
      setSavedGroups(saveCustomGroup(groupName, currentElements));
      setWriteFailed(false);
      setGroupName('');
    } catch { setWriteFailed(true); }
  }

  function handleDelete(id) {
    try {
      setSavedGroups(deleteCustomGroup(id));
      setWriteFailed(false);
    } catch { setWriteFailed(true); }
  }

  if (opticItem) return <CustomOpticForm item={opticItem} mode={mode} disabled={disabled} wavelengthNm={wavelengthNm}
    presets={presets} models={models} onCancel={()=>setOpticItem(null)} onApply={card=>{
      onSelectItem?.(card);
      setOpticItem(null);
    }}/>;
  if (sourceItem) return <CustomSourceForm disabled={disabled} elements={currentElements} selected={sourceTarget}
    allowPrimary={allowPrimary} pathLimit={pathLimit} defaultWave={wavelengthNm} pumpArm={sourceItem.action==='attach_pump'}
    onCancel={()=>setSourceItem(null)} onAdd={settings=>{
      onSelectItem?.({...sourceItem, settings});
      setSourceItem(null);
    }}/>;
  return (
    <div className={`optic-palette${compact ? ' is-compact' : ''}`}>
      {mode === 'bench' && (
        <div className="optic-palette-tabs" role="tablist" aria-label={ui('元件库视图', 'Catalog view')}>
          <button type="button" role="tab" aria-selected={tab === 'optics'} className={tab === 'optics' ? 'is-active' : undefined} onClick={() => setTab('optics')}>
            {ui('光学器件', 'Optics')}
          </button>
          {onApplyTemplate && (
            <button type="button" role="tab" aria-selected={tab === 'templates'} className={tab === 'templates' ? 'is-active' : undefined} onClick={() => setTab('templates')}>
              {ui('整机模板', 'Templates')} <span className="palette-count">{SYSTEM_TEMPLATES.length}</span>
            </button>
          )}
          {onInsertCustomGroup && (
            <button type="button" role="tab" aria-selected={tab === 'saved'} className={tab === 'saved' ? 'is-active' : undefined} onClick={() => setTab('saved')}>
              {ui('我的组合', 'My Modules')} <span className="palette-count">{savedGroups.length}</span>
            </button>
          )}
        </div>
      )}

      {tab === 'optics' && (
        <>
          <div className="optic-palette-search">
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={ui('搜索光源、凹面镜、热透镜、LBO、调 Q、隔离器…', 'Search source, mirror, thermal lens, LBO, Q-switch…')}
              aria-label={ui('搜索光学器件', 'Search optical elements')}
            />
          </div>
          <div className="optic-palette-cats" role="group" aria-label={ui('器件分类', 'Categories')}>
            {PALETTE_CATEGORIES.map(cat => (
              <button
                key={cat.id}
                type="button"
                aria-pressed={category === cat.id}
                onClick={() => setCategory(cat.id)}
              >
                {ui(cat.zh, cat.en)}
              </button>
            ))}
          </div>
          <div className="optic-palette-grid" role="listbox" aria-label={ui('光学器件列表', 'Optical elements')}>
            {items.map(item => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={selectedId === item.id}
                disabled={disabled || (item.action === 'custom_source' && pathLimit && !allowPrimary)
                  || (item.action === 'attach_pump' && (pathLimit || !currentElements.length))}
                className={`optic-card${selectedId === item.id ? ' is-selected' : ''}`}
                title={ui(item.descZh, item.descEn)}
                onClick={() => {
                  if (item.action === 'custom_source' || item.action === 'attach_pump') setSourceItem(item);
                  else if (opticFields(item,models,presets)) setOpticItem(item);
                  else onSelectItem?.(item);
                }}
              >
                <span className="optic-card-icon"><OpticIcon type={item.icon} /></span>
                <span className="optic-card-copy">
                  <strong>{ui(item.zh, item.en)}</strong>
                  <small>{ui(item.descZh, item.descEn)}</small>
                </span>
              </button>
            ))}
            {items.length === 0 && (
              <p className="optic-palette-empty">{ui('未找到匹配的器件，试试清空搜索词。', 'No matching optics.')}</p>
            )}
          </div>
        </>
      )}

      {tab === 'templates' && onApplyTemplate && (
        <div className="optic-template-grid">
          {SYSTEM_TEMPLATES.map(tpl => (
            <button
              key={tpl.id}
              type="button"
              disabled={disabled}
              className="optic-template-card"
              onClick={() => onApplyTemplate(tpl)}
            >
              <span className="optic-template-badge">{tpl.badge}</span>
              <strong>{ui(tpl.zh, tpl.en)}</strong>
              <small>{ui(tpl.descZh, tpl.descEn)}</small>
            </button>
          ))}
        </div>
      )}

      {tab === 'saved' && onInsertCustomGroup && (
        <div className="optic-saved-groups">
          {groups === null && <p role="alert">{ui('无法读取组合库，请检查浏览器存储。','Cannot read the module library. Check browser storage.')}</p>}
          {writeFailed && <p role="alert">{ui('组合修改未保存，请检查浏览器存储空间及权限后重试。','Module changes were not saved. Check browser storage space and permissions, then retry.')}</p>}
          {currentElements.length > 0 && (
            <div className="optic-save-group-bar">
              <input
                type="text"
                value={groupName}
                maxLength={60}
                onChange={e => setGroupName(e.target.value)}
                placeholder={ui('给当前光路起个模块名（如：我的折叠腔）', 'Name current elements as reusable module')}
              />
              <button
                type="button"
                className="btn btn-primary btn-compact"
                disabled={disabled || !groupName.trim()}
                onClick={handleSaveCurrent}
              >
                {ui('保存为组合', 'Save module')}
              </button>
            </div>
          )}
          {groups === null ? null : savedGroups.length === 0 ? (
            <p className="optic-palette-empty">
              {ui('还没有保存的自定义组合。搭好一组耦合镜组或谐振腔后，在上方命名保存即可反复拖入复用。', 'No saved modules yet. Build any lens group or cavity and save it above to reuse anytime.')}
            </p>
          ) : (
            <div className="optic-template-grid">
              {savedGroups.map(group => (
                <div key={group.id} className="optic-saved-card">
                  <button type="button" disabled={disabled} onClick={() => onInsertCustomGroup(group)}>
                    <strong>{group.name}</strong>
                    <small>{group.count} {ui('个元件 · 点击一键插入', 'elements · click to insert')}</small>
                  </button>
                  <button
                    type="button"
                    className="optic-saved-del"
                    aria-label={ui('删除组合', 'Delete module')}
                    onClick={() => handleDelete(group.id)}
                  >×</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
